/**
 * protocols/ospf/originate.ts — the LSAs a router originates and when (ARCHITECTURE-P3 D7, D9, §3.1 steps 1 and 6,
 * §3.2, §4.2, §4.5; RFC 2328 §12.4; §7 W2 ospf). Pure; no module state.
 *
 * Router-LSA of an area (RFC 2328 §12.4.1), one link list over the area's interfaces in canonical port order:
 *   Down                         nothing;
 *   loopback (network type)      a host stub: id = the address, data = 255.255.255.255, metric = the cost (D7: a /32);
 *   point-to-point               a p2p link per Full neighbour (id = its router id, data = the own address), then a
 *                                stub for the subnet (id = network, data = mask) — a point-to-point loopback or a
 *                                passive interface has no neighbour and keeps only the stub;
 *   broadcast                    Waiting → a stub for the subnet (no DR yet, §3.1 step 1); else a transit link (id = the
 *                                DR's address, data = the own address) when this router is DR with a Full neighbour or
 *                                is Full with the DR; otherwise a stub (§3.1 step 6).
 *   Flags: B when the router is an area border router by the ARCHITECTURE-P3C D7 rule (`isAreaBorder`, @since P3c [S4]:
 *   an up, addressed area-0 interface and an up, addressed interface in another area; P3a set B over every configured
 *   interface of more than one area, up or not), E while it originates an AS-external LSA (`default-information
 *   originate`), V never.
 * Summary LSAs (@since P3c [S4], `summaryLsasOf`; RFC 2328 §12.4.3, ARCHITECTURE-P3C §3.1 "the summary rules"): an
 *   ABR originates, from its routing table after every SPF, one type 3 per intra-area route into every other attached
 *   area, metric = the route's cost; an inter-area route is summarised only from the backbone into non-backbone areas;
 *   one type 4 per reachable ASBR into every attached area other than the one it is reached in (an ASBR reached
 *   inter-area: into non-backbone areas only); no summary of a route whose next hop lies in the target area; the
 *   link-state id is the network address, and when two prefixes to one area share it the RFC Appendix E host-bit rule
 *   gives the longer prefix the address with its host bits set. The daemon diffs the wanted set against its
 *   self-originated type 3/4 rows by body (`lsaBodyEqual`): changed rows go through `lsa-gen`, vanished rows are
 *   flushed, an unchanged one is never re-originated.
 * Network-LSA (§12.4.2): by the DR of a broadcast segment with at least one Full neighbour; id = the DR's interface
 *   address, mask = the interface's, attached = the DR's router id, then its Full neighbours in router-id order (§3.1
 *   step 6: {2.2.2.2, 1.1.1.1}).
 * AS-external default (`default-information originate`, D8): 0.0.0.0/0, type 2 (E2), metric 1, forwarding address
 *   0.0.0.0, tag 0 — while the routing table holds a default route from another source, or always with `always`.
 *
 * Timing (D9, §4.2): `lsaGenAt` — an LSA's first origination is immediate, later ones wait until MinLSInterval (5 s)
 * after the previous one; the daemon arms `lsa-gen:<key>` for the deferred ones, and its `spf` runs every due
 * `lsa-gen` first.
 */
import { ipv4ToU32, networkOf, prefixLenToMask, u32ToIpv4, type Ipv4Address } from '../../contracts/addr.js';
import type { PortId } from '../../contracts/ids.js';
import type { OspfAreaId, OspfIsmState, OspfNetworkType, OspfRouterLink } from '../../contracts/tables.js';
import type { SimTime } from '../../contracts/time.js';
import { LSA_MIN_INTERVAL_NS } from '../../core/ospf-lsa.js';
import { OSPF_BACKBONE_AREA, OSPF_LS_INFINITY } from '../../core/ospf-spf.js';
import { lsaKeyOf, OSPF_OPTIONS, type OspfLsaBody } from './lsdb.js';
import type { StubArea } from './area-policy.js';
import { OSPF_OPTION_E } from './hello-check.js';

/** @since P3 One OSPF interface as the router-LSA sees it. */
export interface OriginIface {
  readonly port: PortId;
  readonly area: OspfAreaId;
  readonly networkType: OspfNetworkType;
  readonly state: OspfIsmState;
  readonly address?: Ipv4Address;
  readonly prefixLen?: number;
  readonly cost: number;
  /** The DR's interface address (0.0.0.0 for none). */
  readonly dr: Ipv4Address;
  /** Neighbours in state Full, router-id order. */
  readonly fullNeighbors: readonly { readonly routerId: Ipv4Address; readonly address: Ipv4Address }[];
}

/** @since P3 The metric of the AS-external default route (`O*E2 0.0.0.0/0 [110/1]`). */
export const OSPF_DEFAULT_EXTERNAL_METRIC = 1;

function stubOf(i: OriginIface): OspfRouterLink | undefined {
  if (i.address === undefined || i.prefixLen === undefined) return undefined;
  return { kind: 'stub', id: networkOf(i.address, i.prefixLen), data: prefixLenToMask(i.prefixLen), metric: i.cost };
}

/** @since P3 The links one interface adds to its area's router-LSA (the module header). */
export function routerLinksOf(i: OriginIface): OspfRouterLink[] {
  if (i.state === 'down' || i.address === undefined) return [];
  if (i.networkType === 'loopback') return [{ kind: 'stub', id: i.address, data: '255.255.255.255', metric: i.cost }];
  if (i.networkType === 'point-to-point') {
    const out: OspfRouterLink[] = i.fullNeighbors.map((n) => ({ kind: 'p2p', id: n.routerId, data: i.address!, metric: i.cost }));
    const stub = stubOf(i);
    if (stub !== undefined) out.push(stub);
    return out;
  }
  if (i.state !== 'waiting') {
    const isDr = i.dr === i.address;
    const transit = isDr ? i.fullNeighbors.length > 0 : i.fullNeighbors.some((n) => n.address === i.dr);
    if (transit) return [{ kind: 'transit', id: i.dr, data: i.address, metric: i.cost }];
  }
  const stub = stubOf(i);
  return stub === undefined ? [] : [stub];
}

/**
 * @since P3c [S4] The ARCHITECTURE-P3C D7 area-border rule (the Cisco rule, RFC 3509 alternative): an interface in area
 * 0 that is up (ISM not Down) and addressed, and such an interface in another area. The router-LSA's B bit and the
 * summaries follow it; a router with two non-backbone areas and no area 0, or whose area-0 interface is down, is not
 * an ABR.
 */
export function isAreaBorder(ifaces: readonly Pick<OriginIface, 'area' | 'state' | 'address'>[]): boolean {
  let backbone = false;
  let other = false;
  for (const i of ifaces) {
    if (i.state === 'down' || i.address === undefined) continue;
    if (i.area === OSPF_BACKBONE_AREA) backbone = true;
    else other = true;
  }
  return backbone && other;
}

/** @since P3c [S4] One route of an ABR's routing table as `summaryLsasOf` reads it. */
export interface SummaryRoute {
  readonly network: Ipv4Address;
  readonly prefixLen: number;
  readonly cost: number;
  /** The area the route was learned in (the root's own prefix: the area of the interface). */
  readonly area: OspfAreaId;
  /** An inter-area route (summarised only from the backbone into non-backbone areas). */
  readonly inter: boolean;
  /** The areas of the next-hop interfaces (none on a prefix the router is on). */
  readonly hopAreas: readonly OspfAreaId[];
}

/** @since P3c [S4] One reachable ASBR as `summaryLsasOf` reads it. */
export interface SummaryAsbr {
  readonly routerId: Ipv4Address;
  readonly cost: number;
  readonly area: OspfAreaId;
  readonly inter: boolean;
  readonly hopAreas: readonly OspfAreaId[];
}

function summaryBody(type: 3 | 4, lsid: Ipv4Address, routerId: Ipv4Address, mask: Ipv4Address, metric: number): OspfLsaBody {
  return { type, lsid, advRouter: routerId, options: OSPF_OPTIONS, mask, metric };
}

/**
 * @since P3c [S4] The summary LSAs an ABR wants, by LSDB key (the module header; RFC 2328 §12.4.3, Appendix E): type 3s
 * in (target area u32, network u32, prefix length) order, then type 4s in (target area u32, router id u32) order. A
 * router that is not an ABR by `isAreaBorder` (`abr` false), or whose `areas` lack the backbone, wants none.
 */
export function summaryLsasOf(
  routerId: Ipv4Address,
  abr: boolean,
  areas: readonly OspfAreaId[],
  routes: readonly SummaryRoute[],
  asbrs: readonly SummaryAsbr[],
  permitInto?: (target: OspfAreaId, route: SummaryRoute) => boolean,
  stubs?: readonly StubArea[],
): Map<string, OspfLsaBody> {
  const out = new Map<string, OspfLsaBody>();
  if (!abr || !areas.includes(OSPF_BACKBONE_AREA) || areas.length < 2) return out;
  const targets = [...areas].sort((a, b) => ipv4ToU32(a) - ipv4ToU32(b));
  const targetsOf = (area: OspfAreaId, inter: boolean, hopAreas: readonly OspfAreaId[]): OspfAreaId[] =>
    targets.filter((t) => t !== area && !hopAreas.includes(t) && (!inter || (area === OSPF_BACKBONE_AREA && t !== OSPF_BACKBONE_AREA)));
  for (const target of targets) {
    const stub = stubs?.find(entry => entry.area === target);
    let into = stub?.noSummary ? [] : routes.filter((r) => (!stub || r.prefixLen !== 0)
      && r.cost < OSPF_LS_INFINITY && targetsOf(r.area, r.inter, r.hopAreas).includes(target));
    if (permitInto) {
      // Several source areas can compress to one prefix. Never allocate a
      // second LSA ID for that same destination on the same ABR.
      const selected = new Map<string, SummaryRoute>();
      for (const route of into) {
        if (!permitInto(target, route)) continue;
        const key = route.network + '/' + route.prefixLen;
        const previous = selected.get(key);
        if (!previous || route.cost < previous.cost) selected.set(key, route);
      }
      into = [...selected.values()];
    }
    // A stub default belongs only to its target area. Use the same ID allocator
    // as all other summaries so e.g. 0.0.0.0/32 can coexist with it.
    if (stub && (!stub.nssa || stub.noSummary)) into.push({ area: OSPF_BACKBONE_AREA, network: '0.0.0.0', prefixLen: 0, cost: stub.defaultCost, inter: false, hopAreas: [] });
    into.sort((a, b) => ipv4ToU32(a.network) - ipv4ToU32(b.network) || a.prefixLen - b.prefixLen);
    const ids = allocateLinkStateIds(into);
    for (const r of into) {
      const id = ids.get(r);
      if (id === undefined) continue;
      const mask = prefixLenToMask(r.prefixLen);
      const lsid = u32ToIpv4(id);
      const body = summaryBody(3, lsid, routerId, mask, r.cost);
      out.set(lsaKeyOf(target, 3, lsid, routerId), stub ? { ...body, options: OSPF_OPTIONS & ~OSPF_OPTION_E } : body);
    }
  }
  for (const target of targets) {
    if (stubs?.some(stub => stub.area === target)) continue;
    const into = asbrs.filter((a) => a.routerId !== routerId && a.cost < OSPF_LS_INFINITY && targetsOf(a.area, a.inter, a.hopAreas).includes(target));
    into.sort((a, b) => ipv4ToU32(a.routerId) - ipv4ToU32(b.routerId));
    for (const a of into) out.set(lsaKeyOf(target, 4, a.routerId, routerId), summaryBody(4, a.routerId, routerId, '0.0.0.0', a.cost));
  }
  return out;
}

/** @since P3 The body of the router-LSA of `area` over `ifaces` (canonical port order; others' areas are skipped). */
export function routerLsaBody(
  routerId: Ipv4Address,
  area: OspfAreaId,
  ifaces: readonly OriginIface[],
  flags: { readonly areaBorder: boolean; readonly asbr: boolean },
): OspfLsaBody & { links: OspfRouterLink[] } {
  const links: OspfRouterLink[] = [];
  for (const i of ifaces) if (i.area === area) links.push(...routerLinksOf(i));
  return {
    type: 1,
    lsid: routerId,
    advRouter: routerId,
    options: OSPF_OPTIONS,
    flags: { b: flags.areaBorder, e: flags.asbr, v: false },
    links,
  };
}

/** @since P3 The network-LSA a DR originates for `iface`, or undefined when it originates none (the module header). */
export function networkLsaBody(routerId: Ipv4Address, iface: OriginIface): OspfLsaBody | undefined {
  if (iface.networkType !== 'broadcast' || iface.state !== 'dr' || iface.address === undefined || iface.prefixLen === undefined) return undefined;
  if (iface.dr !== iface.address || iface.fullNeighbors.length === 0) return undefined;
  return {
    type: 2,
    lsid: iface.address,
    advRouter: routerId,
    options: OSPF_OPTIONS,
    mask: prefixLenToMask(iface.prefixLen),
    attached: [routerId, ...iface.fullNeighbors.map((n) => n.routerId)],
  };
}

/** @since P3 The AS-external default LSA of `default-information originate` (the module header). */
export function defaultExternalBody(routerId: Ipv4Address): OspfLsaBody {
  return {
    type: 5,
    lsid: '0.0.0.0',
    advRouter: routerId,
    options: OSPF_OPTIONS,
    mask: '0.0.0.0',
    metric: OSPF_DEFAULT_EXTERNAL_METRIC,
    external: { e2: true, forward: '0.0.0.0', tag: 0 },
  };
}

/**
 * @since P3 When an LSA may next be originated (D9 MinLSInterval): now for a first origination, else not before 5 s
 * after the previous one.
 */
export function lsaGenAt(lastOriginatedAt: SimTime | undefined, now: SimTime): SimTime {
  if (lastOriginatedAt === undefined) return now;
  return Math.max(now, lastOriginatedAt + LSA_MIN_INTERVAL_NS);
}

/** Shared by summaries, redistributed routes and translated externals. Narrower prefixes can need the same ID. */
export function allocateLinkStateIds<T extends { network: Ipv4Address; prefixLen: number }>(into: readonly T[]): Map<T, number> {
  // Prefer the network ID, then host bits (Appendix E). An already allocated host-bit ID can also
  // be a later prefix's network ID, particularly a /32. Relocate the earlier advertisement instead
  // of silently overwriting it. Each search visits at most one candidate per existing allocation.
  const owners = new Map<number, T>();
  const ids = new Map<T, number>();
  const allocate = (r: T, visited: Set<T>, blocked: Set<number>): boolean => {
    if (visited.has(r)) return false;
    visited.add(r);
    const first = ipv4ToU32(r.network);
    const last = (first | ~ipv4ToU32(prefixLenToMask(r.prefixLen))) >>> 0;
    const candidates = [first];
    for (let id = last; id > first && candidates.length <= into.length; id--) candidates.push(id);
    const assign = (id: number): void => {
      const old = ids.get(r);
      if (old !== undefined && owners.get(old) === r) owners.delete(old);
      owners.set(id, r);
      ids.set(r, id);
    };
    for (const id of candidates) {
      if (!blocked.has(id) && !owners.has(id)) { assign(id); return true; }
    }
    for (const id of candidates) {
      if (blocked.has(id)) continue;
      const owner = owners.get(id);
      if (owner !== undefined && allocate(owner, visited, new Set([...blocked, id]))) { assign(id); return true; }
    }
    return false;
  };
  // The least-specific prefix keeps its network ID when possible. A fully covered prefix can be
  // redundant when more prefixes exist than usable IDs (e.g. /31 plus both /32s); keep specifics.
  for (const r of into) {
    if (allocate(r, new Set(), new Set())) continue;
    const net = ipv4ToU32(r.network);
    const covering = [...ids.keys()].filter((old) => old.prefixLen < r.prefixLen &&
      ((net & ipv4ToU32(prefixLenToMask(old.prefixLen))) >>> 0) === ipv4ToU32(old.network))
      .sort((a, b) => b.prefixLen - a.prefixLen);
    for (const old of covering) {
      const mask = ipv4ToU32(prefixLenToMask(old.prefixLen));
      const start = ipv4ToU32(old.network);
      const end = (start | ~mask) >>> 0;
      const specifics = [...ids.keys(), r].filter((s) => s.prefixLen > old.prefixLen &&
        ((ipv4ToU32(s.network) & mask) >>> 0) === start).sort((a, b) => ipv4ToU32(a.network) - ipv4ToU32(b.network));
      let next = start;
      for (const s of specifics) {
        if (ipv4ToU32(s.network) > next) break;
        next = Math.max(next, ((ipv4ToU32(s.network) | ~ipv4ToU32(prefixLenToMask(s.prefixLen))) >>> 0) + 1);
      }
      if (next <= end) continue;
      const oldId = ids.get(old)!;
      owners.delete(oldId);
      ids.delete(old);
      if (allocate(r, new Set(), new Set())) break;
      // A failed attempt must preserve every previous advertisement.
      owners.set(oldId, old);
      ids.set(old, oldId);
    }
  }
  return ids;
}
