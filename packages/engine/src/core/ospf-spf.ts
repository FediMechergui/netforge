/**
 * core/ospf-spf.ts — the OSPFv2 shortest-path computation, one pure function used three times (ARCHITECTURE-P3 D10,
 * §3.1, §3.2, §4.5; RFC 2328 §16.1, §16.1.1, §16.4; §7 W1 core): by the ospf daemon (routes and the StateView's
 * trees), by the grader (`route` checks, `fact ospf.lsdbSynced`) and by the [S3] SPF stepper, whose last frame
 * equals the daemon's tree.
 *
 *   buildSpfGraph(rows, area[, now])      the area's router and network LSAs (and the AS-external LSAs), MaxAge
 *                                         copies left out;
 *   runSpf(graph, rootRid[, rootIfaces])  Dijkstra from the root router → {tree, nextHops};
 *   spfSteps(graph, rootRid[, rootIfaces]) the same run as frames: the vertex settled, the tentative list after its
 *                                         links were relaxed, and each relaxed link with its outcome;
 *   ospfRoutes(graph, result[, opts])     the intra-area routes, the inter-area routes (@since P3c [S4]) and the type-2
 *                                         external routes, in key order;
 *   ospfAreaRoutes(graph, result[, opts]) the same routes with the area's border routers and summary candidates
 *                                         (@since P3c [S4]: what an ABR summarises and `show ip ospf border-routers`).
 *
 * Vertices are keyed `R:<router id>` and `N:<DR interface address>` (`SpfVertex`, contracts/tables.ts). An edge
 * V → W is used only when W's LSA exists, is not at MaxAge and links back to V (the bidirectional check of §16.1
 * step 2(b)): a router lists V's router id in a point-to-point link or V's DR address in a transit link, a network
 * lists V in its attached routers. Candidates are settled by (cost, network before router — §16.1 step (3), so every
 * parent of a router behind a transit network is known first — vertex id as u32), never by insertion order.
 *
 * Next hops (§16.1.1): from the root, a transit network is reached directly on the root interface whose address is
 * the link's data (no next-hop address), a router over a point-to-point link through the neighbour's address on that
 * link (its link back to the root; with parallel links, the one inside the subnet of the root's stub for the link); a
 * router on a network the root reaches directly gets its own address on that network as next hop; every other
 * vertex inherits its parents' next hops. Equal-cost paths are merged (ECMP) and ordered by (the egress port's
 * position in `rootIfaces`, the canonical port order the caller gives; next-hop address as u32). A root interface
 * address missing from `rootIfaces` (or with none given) is reported as the address text itself.
 *
 * Integer costs; no module state, no randomness. Also exported from `@netforge/engine/pure`.
 */
import { inSubnet, ipv4ToU32, maskToPrefixLen, u32ToIpv4, type Ipv4Address } from '../contracts/addr.js';
import type { PortId } from '../contracts/ids.js';
import type { OspfAreaId, OspfLsaRow, SpfTree, SpfVertex } from '../contracts/tables.js';
import type { SimTime } from '../contracts/time.js';
import { lsaAgeAt, LSA_MAX_AGE_S, OSPF_NP_BIT } from './ospf-lsa.js';
import { runSpfTopology, type SpfNode, type SpfEdge, type SpfTopology } from './spf.js';

/** @since P3 The LSAs one SPF run reads. */
export interface SpfGraph {
  readonly area: OspfAreaId;
  /** Router LSAs of the area, by router id. */
  readonly routers: ReadonlyMap<Ipv4Address, OspfLsaRow>;
  /** Network LSAs of the area, by link-state id (the DR's interface address); of two with one id, the higher advertising router id as u32. */
  readonly networks: ReadonlyMap<Ipv4Address, OspfLsaRow>;
  /** AS and NSSA external LSAs, by (link-state id, advertising router) as u32. */
  readonly externals: readonly OspfLsaRow[];
  /** @since P3c [S4] The area's summary (type 3) and ASBR-summary (type 4) LSAs, by (type, link-state id, advertising router) as u32. */
  readonly summaries: readonly OspfLsaRow[];
}

/** @since P3 One interface of the root router: its port and its address (the data of the root's router-LSA links). */
export interface SpfRootIface {
  readonly port: PortId;
  readonly address: Ipv4Address;
}

/** @since P3 One next hop of a vertex or route: the root's egress interface and, beyond a direct network, the neighbour's address. */
export type SpfNextHop = SpfVertex['nextHops'][number];

/** @since P3 The outcome of one SPF run. */
export interface SpfResult {
  readonly tree: SpfTree;
  /** Next hops by vertex key (the same values as the tree's vertices). */
  readonly nextHops: ReadonlyMap<string, readonly SpfNextHop[]>;
  /** The egress ports in the order next hops are sorted (from `rootIfaces`). */
  readonly ifaceOrder: readonly PortId[];
  /** The root interfaces the run was given (`ospfRoutes` reaches a forwarding address on a connected network through them). */
  readonly rootIfaces: readonly SpfRootIface[];
}

/** @since P3 What happened to one link examined while a vertex was settled. */
export type SpfRelaxOutcome = 'new' | 'better' | 'equal' | 'worse' | 'settled' | 'one-way' | 'missing';

/** @since P3 A tentative vertex as a stepper frame lists it. */
export interface SpfCandidate {
  readonly key: string;
  readonly kind: 'router' | 'network';
  readonly id: Ipv4Address;
  readonly cost: number;
  readonly parent?: string;
}

/** @since P3 One frame of the [S3] stepper. */
export interface SpfStep {
  readonly settled: SpfVertex;
  /** The tentative list after the settled vertex's links were relaxed, in settle order. */
  readonly candidates: readonly SpfCandidate[];
  readonly relaxed: readonly { readonly from: string; readonly to: string; readonly cost: number; readonly outcome: SpfRelaxOutcome }[];
}

/** @since P3 One route of `ospfRoutes`. */
export interface OspfRouteEntry {
  readonly network: Ipv4Address;
  readonly prefixLen: number;
  /** Internal or type 1 external path cost, or the type 2 external metric. */
  readonly cost: number;
  /** Absent for intra-area routes. N1/N2 are external paths local to one NSSA. */
  readonly routeType?: 'E1' | 'E2' | 'N1' | 'N2' | 'IA';
  /** E2/N2: the cost to the ASBR or forwarding address (the tie-break between equal external metrics). */
  readonly forwardCost?: number;
  /** Ordered as the SPF orders next hops, at most `maximumPaths`. */
  readonly nextHops: readonly SpfNextHop[];
}

/** @since P3c [S4] LSInfinity (RFC 2328 §12.4.3, the 24-bit metric): a summary with this metric names an unreachable destination. */
export const OSPF_LS_INFINITY = 0xffffff;

/** @since P3c [S4] The backbone area id. */
export const OSPF_BACKBONE_AREA: OspfAreaId = '0.0.0.0';

/**
 * @since P3c [S4] A border router of one area's SPF (RFC 2328 §16.1 step (5), §16.2 type 4): an ABR (B) or ASBR (E) in
 * the tree at its cost (`inter` false), or an ASBR found through an ASBR-summary LSA at the advertising ABR's cost + the
 * summary metric (`inter` true, `asbr` true).
 */
export interface OspfBorderRouter {
  readonly routerId: Ipv4Address;
  readonly cost: number;
  readonly abr: boolean;
  readonly asbr: boolean;
  readonly inter: boolean;
  readonly nextHops: readonly SpfNextHop[];
}

/** @since P3c [S4] One prefix of an area an ABR may summarise: an intra-area prefix (the root's own included) or an inter-area one. */
export interface OspfSummaryCandidate {
  readonly network: Ipv4Address;
  readonly prefixLen: number;
  readonly cost: number;
  readonly inter: boolean;
  /** Empty on a prefix the root is on. */
  readonly nextHops: readonly SpfNextHop[];
}

/** @since P3c [S4] The outcome of `ospfAreaRoutes`. */
export interface OspfAreaRoutes {
  readonly routes: OspfRouteEntry[];
  /** Border routers reachable in the area, in (router id u32) order. */
  readonly borderRouters: OspfBorderRouter[];
  /** Every prefix of the area at its best cost (RFC 2328 §12.4.3 reads the routing table), in key order. */
  readonly summaryCandidates: OspfSummaryCandidate[];
  /** Selected type 7 advertisements only, keyed by destination. */
  readonly nssaWinners?: ReadonlyMap<string, OspfLsaRow>;
}

/** @since P3 The vertex key of a router. */
export function spfRouterKey(routerId: Ipv4Address): string {
  return `R:${routerId}`;
}
/** @since P3 The vertex key of a transit network (its DR's interface address). */
export function spfNetworkKey(drAddress: Ipv4Address): string {
  return `N:${drAddress}`;
}

function u32(a: Ipv4Address): number {
  return ipv4ToU32(a);
}

/**
 * @since P3 The LSAs of `area` an SPF run reads: router (type 1) and network (type 2) LSAs whose scope is the area,
 * the area's summary (types 3 and 4, @since P3c [S4]) LSAs, and every AS-external (type 5) LSA. Copies being flushed
 * (`maxAge`), and with `now` those whose live age reached MaxAge, are left out.
 */
export function buildSpfGraph(rows: Iterable<OspfLsaRow>, area: OspfAreaId, now?: SimTime): SpfGraph {
  const routers = new Map<Ipv4Address, OspfLsaRow>();
  const networks = new Map<Ipv4Address, OspfLsaRow>();
  const externals: OspfLsaRow[] = [];
  const summaries: OspfLsaRow[] = [];
  for (const row of rows) {
    if (row.maxAge === true) continue;
    if (now !== undefined && lsaAgeAt(row, now) >= LSA_MAX_AGE_S) continue;
    if (row.type === 5) {
      if (row.scope === 'as') externals.push(row);
      continue;
    }
    if (row.scope !== area) continue;
    if (row.type === 7) externals.push(row);
    else if (row.type === 1) {
      if (row.lsid === row.advRouter) routers.set(row.advRouter, row);
    } else if (row.type === 2) {
      const prev = networks.get(row.lsid);
      if (prev === undefined || u32(row.advRouter) > u32(prev.advRouter)) networks.set(row.lsid, row);
    } else if (row.type === 3 || row.type === 4) {
      summaries.push(row);
    }
  }
  externals.sort((a, b) => u32(a.lsid) - u32(b.lsid) || u32(a.advRouter) - u32(b.advRouter));
  summaries.sort((a, b) => a.type - b.type || u32(a.lsid) - u32(b.lsid) || u32(a.advRouter) - u32(b.advRouter));
  return { area, routers, networks, externals, summaries };
}

interface V4Node extends SpfNode {
  readonly lsa: OspfLsaRow;
}
interface V4Edge extends SpfEdge {
  readonly data?: Ipv4Address;
}

function makeHopOrder(rootIfaces: readonly SpfRootIface[]): (a: SpfNextHop, b: SpfNextHop) => number {
  const rank = new Map<PortId, number>();
  rootIfaces.forEach((r, i) => {
    if (!rank.has(r.port)) rank.set(r.port, i);
  });
  return (a, b) => {
    const ra = rank.get(a.iface);
    const rb = rank.get(b.iface);
    if (ra !== rb) {
      if (ra === undefined) return 1;
      if (rb === undefined) return -1;
      return ra - rb;
    }
    if (ra === undefined && a.iface !== b.iface) return a.iface < b.iface ? -1 : 1;
    if (a.nextHop === b.nextHop) return 0;
    if (a.nextHop === undefined) return -1;
    if (b.nextHop === undefined) return 1;
    return u32(a.nextHop) - u32(b.nextHop);
  };
}

function mergeHops(into: SpfNextHop[], add: readonly SpfNextHop[], order: (a: SpfNextHop, b: SpfNextHop) => number): SpfNextHop[] {
  const out = into.slice();
  for (const h of add) if (!out.some((x) => x.iface === h.iface && x.nextHop === h.nextHop)) out.push(h);
  return out.sort(order);
}

function linksBack(w: V4Node, v: V4Node): boolean {
  if (w.kind === 'network') return (w.lsa.attached ?? []).includes(v.id);
  const want = v.kind === 'router' ? 'p2p' : 'transit';
  return (w.lsa.links ?? []).some((l) => l.kind === want && l.id === v.id);
}

function inMaskedSubnet(addr: Ipv4Address, network: Ipv4Address, mask: Ipv4Address): boolean {
  const m = u32(mask);
  return ((u32(addr) & m) >>> 0) === ((u32(network) & m) >>> 0);
}

/** The neighbour's address on the root's point-to-point link whose data (root address) is `rootData`. */
function p2pNeighbourAddress(root: OspfLsaRow, rootData: Ipv4Address, w: OspfLsaRow): Ipv4Address | undefined {
  const back = (w.links ?? []).filter((l) => l.kind === 'p2p' && l.id === root.advRouter);
  if (back.length <= 1) return back[0]?.data;
  const stub = (root.links ?? []).find((l) => l.kind === 'stub' && inMaskedSubnet(rootData, l.id, l.data));
  if (stub !== undefined) {
    const same = back.find((l) => inMaskedSubnet(l.data, stub.id, stub.data));
    if (same !== undefined) return same.data;
  }
  return back[0]!.data;
}

function run(graph: SpfGraph, rootRid: Ipv4Address, rootIfaces: readonly SpfRootIface[], steps: SpfStep[] | undefined): SpfResult {
  const ifaceOf = (address: Ipv4Address): PortId => rootIfaces.find((r) => r.address === address)?.port ?? address;
  const rootKey = spfRouterKey(rootRid);
  const topology: SpfTopology<V4Node, V4Edge> = {
    node(key) {
      const kind = key.startsWith('R:') ? 'router' : 'network';
      const id = key.slice(2);
      const lsa = kind === 'router' ? graph.routers.get(id) : graph.networks.get(id);
      return lsa === undefined ? undefined : { key, kind, id, lsa };
    },
    edges(v) {
      const edges: V4Edge[] = [];
      if (v.kind === 'router') {
        for (const l of v.lsa.links ?? []) {
          if (l.kind === 'p2p') edges.push({ to: spfRouterKey(l.id), metric: l.metric, data: l.data });
          else if (l.kind === 'transit') edges.push({ to: spfNetworkKey(l.id), metric: l.metric, data: l.data });
        }
      } else for (const r of v.lsa.attached ?? []) edges.push({ to: spfRouterKey(r), metric: 0 });
      return edges;
    },
    reciprocal: (from, to) => linksBack(to, from),
    nextHops(v, w, e, inherited) {
      if (v.key === rootKey) {
        const iface = ifaceOf(e.data!);
        if (w.kind === 'network') return [{ iface }];
        const nh = p2pNeighbourAddress(v.lsa, e.data!, w.lsa);
        return [nh === undefined ? { iface } : { iface, nextHop: nh }];
      }
      if (v.kind === 'network' && w.kind === 'router') {
        const own = (w.lsa.links ?? []).find((l) => l.kind === 'transit' && l.id === v.id)?.data;
        return inherited.map((h) => h.nextHop === undefined && own !== undefined ? { iface: h.iface, nextHop: own } : h);
      }
      return inherited;
    },
    compareNodes: (a, b) => u32(a.id) - u32(b.id),
    compareHops: makeHopOrder(rootIfaces),
  };
  const tree = runSpfTopology(topology, rootRid, steps);
  const ifaceOrder = rootIfaces.map((r) => r.port).filter((p, i, a) => a.indexOf(p) === i);
  return { tree, nextHops: new Map(tree.vertices.map((v) => [v.key, v.nextHops])), ifaceOrder, rootIfaces };
}

/**
 * @since P3 Dijkstra over `graph` from router `rootRid` (RFC 2328 §16.1): the tree in settle order, with each
 * vertex's cost, first parent and next hops. A root without a router-LSA yields a tree holding the root alone.
 */
export function runSpf(graph: SpfGraph, rootRid: Ipv4Address, rootIfaces: readonly SpfRootIface[] = []): SpfResult {
  return run(graph, rootRid, rootIfaces, undefined);
}

/** @since P3 The same run as `runSpf`, one frame per settled vertex (the [S3] stepper); the settled vertices, in order, are the tree. */
export function spfSteps(graph: SpfGraph, rootRid: Ipv4Address, rootIfaces: readonly SpfRootIface[] = []): SpfStep[] {
  const steps: SpfStep[] = [];
  run(graph, rootRid, rootIfaces, steps);
  return steps;
}

function prefixOf(address: Ipv4Address, mask: Ipv4Address): { network: Ipv4Address; prefixLen: number } | undefined {
  const len = maskToPrefixLen(mask);
  if (len === null) return undefined;
  return { network: u32ToIpv4((u32(address) & u32(mask)) >>> 0), prefixLen: len };
}

function routeKeyOf(network: Ipv4Address, prefixLen: number): string {
  return `${network}/${prefixLen}`;
}


interface RouteDraft {
  network: Ipv4Address;
  prefixLen: number;
  cost: number;
  hops: SpfNextHop[];
  routeType?: 'E1' | 'E2' | 'N1' | 'N2' | 'IA';
  forwardCost?: number;
  externalSource?: OspfLsaRow;
}

/**
 * Every intra-area prefix of one SPF result, the root's own included (RFC 2328 §16.1 stage 2): every transit network
 * in the tree (its LSA's id and mask) at the network's cost, and every stub link of a router in the tree at the
 * router's cost + the link's metric; per prefix the lowest cost, equal costs merged, in first-offered order.
 */
function intraDrafts(graph: SpfGraph, result: SpfResult, hopOrder: (a: SpfNextHop, b: SpfNextHop) => number): Map<string, RouteDraft> {
  const intra = new Map<string, RouteDraft>();
  const offer = (network: Ipv4Address, prefixLen: number, cost: number, hops: readonly SpfNextHop[]): void => {
    const key = routeKeyOf(network, prefixLen);
    const prev = intra.get(key);
    if (prev === undefined || cost < prev.cost) {
      intra.set(key, { network, prefixLen, cost, hops: mergeHops([], hops, hopOrder) });
    } else if (cost === prev.cost) {
      prev.hops = mergeHops(prev.hops, hops, hopOrder);
    }
  };
  for (const v of result.tree.vertices) {
    if (v.kind === 'network') {
      const lsa = graph.networks.get(v.id);
      const p = lsa?.mask === undefined ? undefined : prefixOf(v.id, lsa.mask);
      if (p !== undefined) offer(p.network, p.prefixLen, v.cost, v.nextHops);
    } else {
      const lsa = graph.routers.get(v.id);
      for (const l of lsa?.links ?? []) {
        if (l.kind !== 'stub') continue;
        const p = prefixOf(l.id, l.data);
        if (p !== undefined) offer(p.network, p.prefixLen, v.cost + l.metric, v.nextHops);
      }
    }
  }
  return intra;
}

/**
 * @since P3c [S4] The inter-area routes of one area (RFC 2328 §16.2) and the ASBRs reached through its ASBR-summary
 * LSAs: each summary from another router whose router-LSA in this area carries bit B (§16.1 step (5): the LSA's
 * originator entered the routing table as an area border router; without B the summary is ignored, §16.2 step (4)) and
 * that is in the tree with a next hop, with a metric below LSInfinity; the route cost is the ABR's cost + the metric.
 * A type 3 for a prefix the area holds intra-area (or the root is on) is skipped; a type 4 for an ASBR in the tree is
 * skipped (the intra-area path wins). Per destination the lowest cost, equal costs merged.
 */
function interAreaRoutes(
  graph: SpfGraph,
  result: SpfResult,
  skip: (key: string) => boolean,
  hopOrder: (a: SpfNextHop, b: SpfNextHop) => number,
): { routes: Map<string, RouteDraft>; asbrs: Map<Ipv4Address, { cost: number; hops: SpfNextHop[] }> } {
  const routes = new Map<string, RouteDraft>();
  const asbrs = new Map<Ipv4Address, { cost: number; hops: SpfNextHop[] }>();
  const vertexOf = new Map(result.tree.vertices.map((x) => [x.key, x]));
  for (const s of graph.summaries) {
    if (s.advRouter === result.tree.root) continue;
    const metric = s.metric ?? 0;
    if (metric >= OSPF_LS_INFINITY) continue;
    if (graph.routers.get(s.advRouter)?.flags?.b !== true) continue;
    const br = vertexOf.get(spfRouterKey(s.advRouter));
    if (br === undefined || br.nextHops.length === 0) continue;
    const cost = br.cost + metric;
    if (s.type === 3) {
      const p = s.mask === undefined ? undefined : prefixOf(s.lsid, s.mask);
      if (p === undefined) continue;
      const key = routeKeyOf(p.network, p.prefixLen);
      if (skip(key)) continue;
      const prev = routes.get(key);
      if (prev === undefined || cost < prev.cost) {
        routes.set(key, { network: p.network, prefixLen: p.prefixLen, cost, hops: mergeHops([], br.nextHops, hopOrder), routeType: 'IA' });
      } else if (cost === prev.cost) prev.hops = mergeHops(prev.hops, br.nextHops, hopOrder);
    } else {
      if (vertexOf.has(spfRouterKey(s.lsid))) continue;
      const prev = asbrs.get(s.lsid);
      if (prev === undefined || cost < prev.cost) asbrs.set(s.lsid, { cost, hops: mergeHops([], br.nextHops, hopOrder) });
      else if (cost === prev.cost) prev.hops = mergeHops(prev.hops, br.nextHops, hopOrder);
    }
  }
  return { routes, asbrs };
}

/**
 * @since P3 The routes of one SPF result (RFC 2328 §16.1 stage 2, §16.2, §16.4), sorted by (network as u32, prefix
 * length):
 *   • intra-area: every transit network in the tree (its LSA's id and mask) at the network's cost, and every stub link
 *     of a router in the tree at the router's cost + the link's metric; per prefix the lowest cost, equal costs merged.
 *     A prefix the root itself is on (one of its stub links, or a transit network its router-LSA links to) is left to
 *     the connected routes, as real routers never show it as an OSPF route;
 *   • inter-area (@since P3c [S4], `interAreaRoutes`; left out with `summaries: false`, the non-backbone areas of an
 *     ABR, RFC 2328 §16.2 first paragraph): each summary LSA (type 3) from an area border router in the tree (its
 *     router-LSA carries B) at the ABR's cost + the summary metric, for a prefix without an intra-area route;
 *   • external: a type 5 or 7 LSA from a router in the tree or, for type 5 only, an ASBR (@since
 *     P3c [S4]) reached through an ASBR-summary LSA (type 4) of such an ABR (forwarding address 0.0.0.0: the ASBR's
 *     next hops; otherwise the longest OSPF prefix that holds the forwarding address, as RFC 2328 §16.4 step (3) looks
 *     it up in the routing table: an intra-area or inter-area route (its next hops and cost) or a network the root is
 *     on (directly through the root's interface on it, the forwarding address as next hop, at that link's cost; a
 *     forwarding address that is one of the root's own addresses is not used), for a prefix with no intra- or
 *     inter-area route. A type 7 forwarding address must be reachable within its own area. Prefer type 1
 *     (total cost) to type 2 (external metric, then forwarding cost).
 * Next hops keep the SPF order and are cut at `maximumPaths` (default 4).
 */
export function ospfRoutes(graph: SpfGraph, result: SpfResult, opts: { readonly maximumPaths?: number; readonly summaries?: boolean; readonly nssaBorder?: boolean; readonly noSummary?: boolean } = {}): OspfRouteEntry[] {
  return ospfAreaRoutes(graph, result, opts).routes;
}

/**
 * @since P3c [S4] `ospfRoutes` with what else an area's SPF tells an ABR and `show ip ospf border-routers`: the border
 * routers (`OspfBorderRouter`: ABRs and ASBRs in the tree by their B and E bits, RFC 2328 §16.1 step (5), and the ASBRs
 * of the type 4s examined) and the summary candidates (every intra-area prefix at its cost, the root's own at the
 * link's cost with no next hop, and every inter-area route; RFC 2328 §12.4.3).
 */
export function ospfAreaRoutes(graph: SpfGraph, result: SpfResult, opts: { readonly maximumPaths?: number; readonly summaries?: boolean; readonly nssaBorder?: boolean; readonly noSummary?: boolean } = {}): OspfAreaRoutes {
  const maxPaths = Math.max(1, opts.maximumPaths ?? 4);
  const hopOrder = makeHopOrder(result.ifaceOrder.map((port) => ({ port, address: '0.0.0.0' })));
  // the prefixes the root is on: its stub links and the transit networks its router-LSA links to; each with the root's
  // egress port on it when known (its own address on a transit network, else a root interface inside the prefix, else
  // its point-to-point link inside it), for a forwarding address on a connected network (§16.4 step (3))
  const connected = new Set<string>();
  const connectedNets: { network: Ipv4Address; prefixLen: number; cost: number; iface: PortId }[] = [];
  const rootLsa = graph.routers.get(result.tree.root);
  const portOf = (address: Ipv4Address): PortId => result.rootIfaces.find((r) => r.address === address)?.port ?? address;
  for (const l of rootLsa?.links ?? []) {
    const mask = l.kind === 'stub' ? l.data : l.kind === 'transit' ? graph.networks.get(l.id)?.mask : undefined;
    const p = mask === undefined ? undefined : prefixOf(l.id, mask);
    if (p === undefined) continue;
    connected.add(routeKeyOf(p.network, p.prefixLen));
    const own =
      l.kind === 'transit'
        ? l.data
        : (result.rootIfaces.find((r) => inSubnet(r.address, p.network, p.prefixLen))?.address ??
          (rootLsa?.links ?? []).find((x) => x.kind === 'p2p' && inSubnet(x.data, p.network, p.prefixLen))?.data);
    if (own !== undefined) connectedNets.push({ network: p.network, prefixLen: p.prefixLen, cost: l.metric, iface: portOf(own) });
  }
  const ownAddress = (a: Ipv4Address): boolean =>
    result.rootIfaces.some((r) => r.address === a) || (rootLsa?.links ?? []).some((l) => l.kind !== 'stub' && l.data === a);
  const intra = intraDrafts(graph, result, hopOrder);
  const routes = [...intra.entries()].filter(([key, r]) => !connected.has(key) && r.hops.length > 0).map(([, r]) => r);
  const inter = opts.summaries === false ? undefined : interAreaRoutes(graph, result, (key) => intra.has(key) || connected.has(key), hopOrder);
  const interRoutes = [...(inter?.routes.values() ?? [])];
  const reachable = [...routes, ...interRoutes];
  const external = new Map<string, RouteDraft>();
  const vertexOf = new Map(result.tree.vertices.map((x) => [x.key, x]));
  for (const lsa of graph.externals) {
    if (lsa.advRouter === result.tree.root || lsa.mask === undefined || !lsa.external || (lsa.metric ?? 0) >= OSPF_LS_INFINITY) continue;
    const nssa = lsa.type === 7;
    if (nssa) {
      const propagate = (lsa.options & OSPF_NP_BIT) !== 0;
      if (propagate && lsa.external.forward === '0.0.0.0') continue;
      if (opts.nssaBorder && lsa.mask === '0.0.0.0' && (!propagate || opts.noSummary)) continue;
    }
    const inTree = vertexOf.get(spfRouterKey(lsa.advRouter));
    const viaSummary = !nssa && inTree === undefined ? inter?.asbrs.get(lsa.advRouter) : undefined;
    let hops: readonly SpfNextHop[] | undefined = inTree?.nextHops ?? viaSummary?.hops;
    let forwardCost = inTree?.cost ?? viaSummary?.cost;
    if (hops === undefined || forwardCost === undefined) continue;
    const forward = lsa.external.forward;
    if (forward !== '0.0.0.0') {
      if (ownAddress(forward)) continue;
      let best: RouteDraft | undefined;
      for (const r of nssa ? routes : reachable) {
        if (r.prefixLen === 0 || !inSubnet(forward, r.network, r.prefixLen)) continue;
        if (best === undefined || r.prefixLen > best.prefixLen) best = r;
      }
      let direct: (typeof connectedNets)[number] | undefined;
      for (const c of connectedNets) {
        if (!inSubnet(forward, c.network, c.prefixLen)) continue;
        if (direct === undefined || c.prefixLen > direct.prefixLen) direct = c;
      }
      if (direct !== undefined && (best === undefined || direct.prefixLen >= best.prefixLen)) {
        hops = [{ iface: direct.iface, nextHop: forward }];
        forwardCost = direct.cost;
      } else if (best !== undefined) {
        hops = best.hops;
        forwardCost = best.cost;
      } else continue;
    }
    if (hops.length === 0) continue;
    const p = prefixOf(lsa.lsid, lsa.mask);
    if (p === undefined) continue;
    const key = routeKeyOf(p.network, p.prefixLen);
    if (intra.has(key) || connected.has(key) || inter?.routes.has(key) === true) continue;
    const e2 = lsa.external.e2;
    const cost = (lsa.metric ?? 0) + (e2 ? 0 : forwardCost);
    const routeType = nssa ? (e2 ? 'N2' : 'N1') : (e2 ? 'E2' : 'E1');
    const prev = external.get(key);
    const source = prev?.externalSource;
    // A type 1 path includes the internal cost and beats any type 2 path. With type 2,
    // compare external metrics first and use the internal distance only to break a tie.
    const cmp = !prev ? -1 : Number(e2) - Number(source?.external?.e2)
      || cost - prev.cost || (e2 ? forwardCost - prev.forwardCost! : 0);
    const equivalent = source && forward !== '0.0.0.0' && source.external?.forward === forward;
    const prefer = (r: OspfLsaRow) => r.type === 7 ? ((r.options & OSPF_NP_BIT) ? 2 : 0) : 1;
    const tie = equivalent ? prefer(source) - prefer(lsa) || u32(source.advRouter) - u32(lsa.advRouter) : 0;
    if (!prev || cmp < 0 || (!cmp && tie < 0)) {
      external.set(key, { network: p.network, prefixLen: p.prefixLen, cost, hops: mergeHops([], hops, hopOrder),
        routeType, forwardCost, externalSource: lsa });
    } else if (!cmp && !tie && routeType === prev.routeType) {
      prev.hops = mergeHops(prev.hops, hops, hopOrder);
    }
  }
  const byKey = (a: { network: Ipv4Address; prefixLen: number }, b: { network: Ipv4Address; prefixLen: number }): number =>
    u32(a.network) - u32(b.network) || a.prefixLen - b.prefixLen;
  const out = [...routes, ...interRoutes, ...external.values()].sort(byKey).map((r) => {
    const e: { -readonly [K in keyof OspfRouteEntry]: OspfRouteEntry[K] } = {
      network: r.network,
      prefixLen: r.prefixLen,
      cost: r.cost,
      nextHops: r.hops.slice(0, maxPaths),
    };
    if (r.routeType !== undefined) e.routeType = r.routeType;
    if (r.routeType === 'E2' || r.routeType === 'N2') e.forwardCost = r.forwardCost!;
    return e;
  });
  // border routers: ABRs and ASBRs in the tree (not the root), then the ASBRs of the type 4s examined
  const borderRouters: OspfBorderRouter[] = [];
  for (const v of result.tree.vertices) {
    if (v.kind !== 'router' || v.id === result.tree.root) continue;
    const f = graph.routers.get(v.id)?.flags;
    if (f === undefined || (!f.b && !f.e)) continue;
    borderRouters.push({ routerId: v.id, cost: v.cost, abr: f.b, asbr: f.e, inter: false, nextHops: v.nextHops.slice(0, maxPaths) });
  }
  for (const [rid, a] of inter?.asbrs ?? []) borderRouters.push({ routerId: rid, cost: a.cost, abr: false, asbr: true, inter: true, nextHops: a.hops.slice(0, maxPaths) });
  borderRouters.sort((a, b) => u32(a.routerId) - u32(b.routerId));
  const summaryCandidates: OspfSummaryCandidate[] = [];
  for (const [key, r] of intra) {
    const own = connected.has(key);
    if (!own && r.hops.length === 0) continue;
    summaryCandidates.push({ network: r.network, prefixLen: r.prefixLen, cost: r.cost, inter: false, nextHops: own ? [] : r.hops.slice(0, maxPaths) });
  }
  for (const r of interRoutes) summaryCandidates.push({ network: r.network, prefixLen: r.prefixLen, cost: r.cost, inter: true, nextHops: r.hops.slice(0, maxPaths) });
  summaryCandidates.sort(byKey);
  const nssaWinners = new Map<string, OspfLsaRow>();
  for (const [key, draft] of external) {
    if (draft.externalSource?.type === 7) nssaWinners.set(key, draft.externalSource);
  }
  return { routes: out, borderRouters, summaryCandidates, ...(nssaWinners.size ? { nssaWinners } : {}) };
}
