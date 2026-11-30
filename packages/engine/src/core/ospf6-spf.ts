/** OSPFv3 topology, SPF and prefix attachment (RFC 5340 §4.8). Uses the same Dijkstra traversal as OSPFv2. */
import { ipv4ToU32 } from '../contracts/addr.js';
import type { PortId } from '../contracts/ids.js';
import type { SpfTree } from '../contracts/tables.js';
import type { SimTime } from '../contracts/time.js';
import { inSubnet6, ipv6NetworkOf, ipv6ToBytes, normalizeIpv6 } from './addr6.js';
import { lsaAgeAt, LSA_MAX_AGE_S } from './ospf-lsa.js';
import type { SpfNextHop, SpfStep } from './ospf-spf.js';
import type { Ospf6DbRow, Ospf6LsaBody } from './ospf6-lsa.js';
import { runSpfTopology, type SpfEdge, type SpfNode, type SpfTopology } from './spf.js';

const ROUTER = 0x2001, NETWORK = 0x2002, PREFIX = 0x2009, LINK = 8, SUMMARY = 0x2003, ASBR = 0x2004, EXTERNAL = 0x4005;
const INFINITY = 0xffffff;
export const ospf6RouterKey = (rid: string): string => `R:${rid}`;
export const ospf6NetworkKey = (rid: string, ifaceId: number): string => `N:${rid}.${ifaceId}`;

export interface Ospf6RootIface {
  readonly port: PortId;
  readonly ifaceId: number;
  readonly linkLocal: string;
  readonly prefixes: readonly { readonly prefix: string; readonly prefixLen: number; readonly metric: number }[];
  readonly neighbors: readonly { readonly routerId: string; readonly ifaceId: number; readonly linkLocal: string }[];
}

export interface SpfGraph6 {
  readonly area: string;
  readonly routers: ReadonlyMap<string, Ospf6DbRow>;
  readonly networks: ReadonlyMap<string, Ospf6DbRow>;
  readonly prefixes: readonly Ospf6DbRow[];
  readonly summaries: readonly Ospf6DbRow[];
  readonly externals: readonly Ospf6DbRow[];
  readonly links: readonly Ospf6DbRow[];
  /** Router LSA fragments which prefix references may name, before merging their links for SPF. */
  readonly routerFragments: ReadonlySet<string>;
}

export interface SpfResult6 {
  readonly tree: SpfTree;
  readonly rootIfaces: readonly Ospf6RootIface[];
}

/** Compare canonical IPv6 address values, without converting a 128-bit value to a lossy number. */
export function compareOspf6Addresses(a: string, b: string): number {
  const x = ipv6ToBytes(a), y = ipv6ToBytes(b);
  for (let i = 0; i < 16; i++) if (x[i] !== y[i]) return x[i]! - y[i]!;
  return 0;
}

const rowOrder = (a: Ospf6DbRow, b: Ospf6DbRow): number => a.type - b.type || ipv4ToU32(a.advRouter) - ipv4ToU32(b.advRouter) || ipv4ToU32(a.lsid) - ipv4ToU32(b.lsid);
const refKey = (rid: string, id: number): string => `${rid}|${id}`;

export function buildSpfGraph6(rows: Iterable<Ospf6DbRow>, area: string, now?: SimTime): SpfGraph6 {
  const routers = new Map<string, Ospf6DbRow>();
  const networks = new Map<string, Ospf6DbRow>();
  const prefixes: Ospf6DbRow[] = [], summaries: Ospf6DbRow[] = [], externals: Ospf6DbRow[] = [], links: Ospf6DbRow[] = [];
  const routerFragments = new Set<string>();
  for (const r of [...rows].sort(rowOrder)) {
    if (r.maxAge === true || r.ageAtInstall >= LSA_MAX_AGE_S || (now !== undefined && lsaAgeAt(r, now) >= LSA_MAX_AGE_S)) continue;
    if (r.type === EXTERNAL && r.scope === 'as') { externals.push(r); continue; }
    if (r.type === LINK && r.scope.startsWith('link:')) { links.push(r); continue; }
    if (r.scope !== area) continue;
    if (r.type === ROUTER) {
      if ((r.options & 0x11) !== 0x11) continue;
      routerFragments.add(refKey(r.advRouter, ipv4ToU32(r.lsid)));
      const old = routers.get(r.advRouter);
      routers.set(r.advRouter, old === undefined ? r : { ...old, links: [...(old.links ?? []), ...(r.links ?? [])] });
    } else if (r.type === NETWORK && (r.options & 0x11) === 0x11) networks.set(ospf6NetworkKey(r.advRouter, ipv4ToU32(r.lsid)), r);
    else if (r.type === PREFIX) prefixes.push(r);
    else if (r.type === SUMMARY || r.type === ASBR) summaries.push(r);
  }
  return { area, routers, networks, prefixes, summaries, externals, links, routerFragments };
}

interface Node6 extends SpfNode { readonly lsa: Ospf6DbRow }
interface Edge6 extends SpfEdge { readonly link?: NonNullable<Ospf6LsaBody['links']>[number] }

function hopOrder(ifaces: readonly Ospf6RootIface[]): (a: SpfNextHop, b: SpfNextHop) => number {
  const rank = new Map(ifaces.map((i, n) => [i.port, n]));
  return (a, b) => (rank.get(a.iface) ?? ifaces.length) - (rank.get(b.iface) ?? ifaces.length)
    || (a.iface < b.iface ? -1 : a.iface > b.iface ? 1 : 0)
    || (a.nextHop === b.nextHop ? 0 : a.nextHop === undefined ? -1 : b.nextHop === undefined ? 1 : compareOspf6Addresses(a.nextHop, b.nextHop));
}

function mergeHops(a: readonly SpfNextHop[], b: readonly SpfNextHop[], order: ReturnType<typeof hopOrder>): SpfNextHop[] {
  const out = a.slice();
  for (const h of b) if (!out.some((x) => x.iface === h.iface && x.nextHop === h.nextHop)) out.push(h);
  return out.sort(order);
}

function topology6(graph: SpfGraph6, root: string, ifaces: readonly Ospf6RootIface[]): SpfTopology<Node6, Edge6> {
  const rootKey = ospf6RouterKey(root);
  const confirmed = (port: string, rid: string, ifaceId: number): string | undefined => {
    const n = ifaces.find((i) => i.port === port)?.neighbors.find((n) => n.routerId === rid && n.ifaceId === ifaceId);
    const link = graph.links.find((l) => l.scope === `link:${port}` && l.advRouter === rid && ipv4ToU32(l.lsid) === ifaceId);
    return n !== undefined && link?.linkLocal !== undefined && normalizeIpv6(n.linkLocal) === normalizeIpv6(link.linkLocal) ? link.linkLocal : undefined;
  };
  return {
    node(key) {
      const kind = key.startsWith('R:') ? 'router' : 'network';
      const lsa = kind === 'router' ? graph.routers.get(key.slice(2)) : graph.networks.get(key);
      return lsa === undefined ? undefined : { key, kind, id: key.slice(2), lsa };
    },
    edges(v) {
      if (v.kind === 'network') return (v.lsa.attached ?? []).map((r) => ({ to: ospf6RouterKey(r), metric: 0 }));
      return (v.lsa.links ?? []).flatMap((l): Edge6[] => l.type === 1 ? [{ to: ospf6RouterKey(l.nbrRouterId), metric: l.metric, link: l }]
        : l.type === 2 ? [{ to: ospf6NetworkKey(l.nbrRouterId, l.nbrIfaceId), metric: l.metric, link: l }] : []);
    },
    reciprocal(v, w, edge) {
      if (w.kind === 'network') return (w.lsa.attached ?? []).includes(v.lsa.advRouter);
      return (w.lsa.links ?? []).some((l) => v.kind === 'network'
        ? l.type === 2 && l.nbrRouterId === v.lsa.advRouter && l.nbrIfaceId === ipv4ToU32(v.lsa.lsid)
        : l.type === 1 && l.nbrRouterId === v.lsa.advRouter && l.ifaceId === edge.link?.nbrIfaceId && l.nbrIfaceId === edge.link.ifaceId);
    },
    nextHops(v, w, edge, inherited) {
      if (v.key === rootKey) {
        const i = ifaces.find((i) => i.ifaceId === edge.link?.ifaceId);
        if (i === undefined) return [];
        if (w.kind === 'network') return [{ iface: i.port }];
        const address = confirmed(i.port, w.lsa.advRouter, edge.link!.nbrIfaceId);
        return address === undefined ? [] : [{ iface: i.port, nextHop: address }];
      }
      if (v.kind === 'network' && w.kind === 'router') {
        return inherited.flatMap((h): SpfNextHop[] => {
          if (h.nextHop !== undefined) return [h];
          const back = (w.lsa.links ?? []).find((l) => l.type === 2 && l.nbrRouterId === v.lsa.advRouter && l.nbrIfaceId === ipv4ToU32(v.lsa.lsid));
          const address = back === undefined ? undefined : confirmed(h.iface, w.lsa.advRouter, back.ifaceId);
          return address === undefined ? [] : [{ iface: h.iface, nextHop: address }];
        });
      }
      return inherited;
    },
    compareNodes: (a, b) => ipv4ToU32(a.lsa.advRouter) - ipv4ToU32(b.lsa.advRouter) || ipv4ToU32(a.lsa.lsid) - ipv4ToU32(b.lsa.lsid),
    compareHops: hopOrder(ifaces),
  };
}

export function runSpf6(graph: SpfGraph6, root: string, rootIfaces: readonly Ospf6RootIface[] = []): SpfResult6 {
  return { tree: runSpfTopology(topology6(graph, root, rootIfaces), root), rootIfaces };
}

export function spfSteps6(graph: SpfGraph6, root: string, rootIfaces: readonly Ospf6RootIface[] = []): SpfStep[] {
  const steps: SpfStep[] = [];
  runSpfTopology(topology6(graph, root, rootIfaces), root, steps);
  return steps;
}

export interface Ospf6RouteEntry {
  readonly network: string;
  readonly prefixLen: number;
  readonly cost: number;
  readonly nextHops: readonly SpfNextHop[];
  readonly routeType?: 'OI' | 'OE2';
  readonly forwardCost?: number;
}

export interface Ospf6BorderRouter {
  readonly routerId: string;
  readonly cost: number;
  readonly abr: boolean;
  readonly asbr: boolean;
  readonly inter: boolean;
  readonly nextHops: readonly SpfNextHop[];
}

export interface Ospf6AreaRoutes {
  readonly routes: readonly Ospf6RouteEntry[];
  /** Includes directly connected prefixes, needed for ABR origination. */
  readonly summaryCandidates: readonly Ospf6RouteEntry[];
  readonly borderRouters: readonly Ospf6BorderRouter[];
}

export function ospf6AreaRoutes(graph: SpfGraph6, result: SpfResult6, opts: { maximumPaths?: number; summaries?: boolean } = {}): Ospf6AreaRoutes {
  const root = result.tree.root;
  const vertices = new Map(result.tree.vertices.map((v) => [v.key, v]));
  const order = hopOrder(result.rootIfaces);
  const max = Math.max(1, opts.maximumPaths ?? 4);
  const key = (r: Pick<Ospf6RouteEntry, 'network' | 'prefixLen'>): string => `${r.network}/${r.prefixLen}`;
  const rank = (r: Ospf6RouteEntry): number => r.routeType === 'OE2' ? 2 : r.routeType === 'OI' ? 1 : 0;
  const connected = new Set(result.rootIfaces.flatMap((i) => i.prefixes.map((p) => `${ipv6NetworkOf(p.prefix, p.prefixLen)}/${p.prefixLen}`)));
  const best = new Map<string, Ospf6RouteEntry>();
  const offer = (r: Ospf6RouteEntry): void => {
    if (r.cost >= INFINITY || r.nextHops.length === 0 && !connected.has(key(r))) return;
    const k = key(r), prev = best.get(k);
    const preference = prev === undefined ? -1 : rank(r) - rank(prev) || r.cost - prev.cost || (r.forwardCost ?? 0) - (prev.forwardCost ?? 0);
    if (preference < 0) best.set(k, { ...r, nextHops: mergeHops([], r.nextHops, order) });
    else if (preference === 0) best.set(k, { ...prev!, nextHops: mergeHops(prev!.nextHops, r.nextHops, order) });
  };
  for (const lsa of graph.prefixes) {
    const ref = lsa.ref;
    if (ref === undefined || ref.advRouter !== lsa.advRouter) continue;
    if (ref.lsType === ROUTER && !graph.routerFragments.has(refKey(ref.advRouter, ref.lsId))) continue;
    const vertex = ref.lsType === ROUTER ? vertices.get(ospf6RouterKey(ref.advRouter)) : ref.lsType === NETWORK ? vertices.get(ospf6NetworkKey(ref.advRouter, ref.lsId)) : undefined;
    if (vertex === undefined) continue;
    for (const p of lsa.prefixes ?? []) if (((p.options ?? 0) & 1) === 0) offer({ network: ipv6NetworkOf(p.prefix, p.prefixLen), prefixLen: p.prefixLen, cost: vertex.cost + p.metric, nextHops: vertex.nextHops });
  }
  const borders = new Map<string, Ospf6BorderRouter>();
  for (const [rid, lsa] of graph.routers) {
    const v = vertices.get(ospf6RouterKey(rid));
    if (rid === root || v === undefined || v.nextHops.length === 0 || (!lsa.flags?.b && !lsa.flags?.e)) continue;
    borders.set(rid, { routerId: rid, cost: v.cost, abr: lsa.flags?.b === true, asbr: lsa.flags?.e === true, inter: false, nextHops: v.nextHops });
  }
  if (opts.summaries !== false) for (const s of graph.summaries) {
    const abr = borders.get(s.advRouter), metric = s.metric ?? INFINITY;
    if (s.advRouter === root || abr?.abr !== true || metric >= INFINITY) continue;
    if (s.type === SUMMARY) {
      for (const p of s.prefixes ?? []) if (((p.options ?? 0) & 1) === 0) offer({ network: ipv6NetworkOf(p.prefix, p.prefixLen), prefixLen: p.prefixLen, cost: abr.cost + metric, nextHops: abr.nextHops, routeType: 'OI' });
    } else if (s.destRouterId !== undefined && s.destRouterId !== root && (s.options & 0x11) === 0x11) {
      const old = borders.get(s.destRouterId), cost = abr.cost + metric;
      if (old === undefined || old.inter && cost < old.cost) borders.set(s.destRouterId, { routerId: s.destRouterId, cost, abr: false, asbr: true, inter: true, nextHops: abr.nextHops });
      else if (old.inter && cost === old.cost) borders.set(s.destRouterId, { ...old, nextHops: mergeHops(old.nextHops, abr.nextHops, order) });
    }
  }
  const candidates = [...best.values()];
  for (const e of graph.externals) {
    const asbr = borders.get(e.advRouter);
    if (e.advRouter === root || asbr?.asbr !== true || e.external?.e2 !== true || (e.metric ?? INFINITY) >= INFINITY) continue;
    let hops = asbr.nextHops, forwardCost = asbr.cost;
    const forward = e.external.forward;
    if (forward !== undefined && forward !== '::') {
      let route: Ospf6RouteEntry | undefined;
      for (const r of candidates) if (inSubnet6(forward, r.network, r.prefixLen) && (route === undefined || r.prefixLen > route.prefixLen)) route = r;
      if (route === undefined) continue;
      if (connected.has(key(route))) {
        const iface = result.rootIfaces.find((i) => i.prefixes.some((p) => p.prefixLen === route!.prefixLen && ipv6NetworkOf(p.prefix, p.prefixLen) === route!.network));
        if (iface === undefined) continue;
        hops = [{ iface: iface.port, nextHop: forward }];
      } else hops = route.nextHops.map((h) => h.nextHop === undefined ? { ...h, nextHop: forward } : h);
      forwardCost = route.cost;
    }
    for (const p of e.prefixes ?? []) if (((p.options ?? 0) & 1) === 0) offer({ network: ipv6NetworkOf(p.prefix, p.prefixLen), prefixLen: p.prefixLen, cost: e.metric!, forwardCost, nextHops: hops, routeType: 'OE2' });
  }
  const sort = (a: Ospf6RouteEntry, b: Ospf6RouteEntry): number => compareOspf6Addresses(a.network, b.network) || a.prefixLen - b.prefixLen;
  const limited = (r: Ospf6RouteEntry): Ospf6RouteEntry => ({ ...r, nextHops: r.nextHops.slice(0, max) });
  return {
    routes: [...best.values()].filter((r) => !connected.has(key(r)) && r.nextHops.length > 0).sort(sort).map(limited),
    summaryCandidates: candidates.sort(sort).map(limited),
    borderRouters: [...borders.values()].sort((a, b) => ipv4ToU32(a.routerId) - ipv4ToU32(b.routerId)).map((r) => ({ ...r, nextHops: r.nextHops.slice(0, max) })),
  };
}

export function ospf6Routes(graph: SpfGraph6, result: SpfResult6, opts: { maximumPaths?: number; summaries?: boolean } = {}): readonly Ospf6RouteEntry[] {
  return ospf6AreaRoutes(graph, result, opts).routes;
}
