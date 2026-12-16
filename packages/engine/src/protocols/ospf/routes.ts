/**
 * protocols/ospf/routes.ts — from the link-state database to one `ipv4.routes` batch (ARCHITECTURE-P3 D8, D10, D11,
 * §3.2, §4.5; §7 W2 ospf). Pure: it calls the one SPF of core/ospf-spf.ts (D10) per area and turns the routes into
 * `RouteRow`s. No module state.
 *
 *   • Per area: `buildSpfGraph(rows, area, now)` → `runSpf(graph, routerId, rootIfaces)` → `ospfAreaRoutes(graph,
 *     result, {maximumPaths, summaries})`; the root interfaces are the area's OSPF interfaces with an address, in
 *     canonical port order, so equal-cost next hops are ordered (egress port canonical order, next hop u32, §4.5).
 *     @since P3c [S4] an ABR (the D7 rule over the areas computed: the backbone and one more area with a running,
 *     addressed interface) examines summaries in the backbone only (RFC 2328 §16.2); every other router examines them
 *     in every area it computes.
 *   • Prefer intra-area, then inter-area, then type 1 and finally type 2 external paths. Type 1 adds the internal
 *     path cost. Type 2 uses the internal path cost to break ties. Merge equal paths up to `maximum-paths`.
 *   • @since P3c [S4] The computation also yields the border routers (per router id: an intra-area entry beats an
 *     inter-area one, then the lower cost) and the summaries an ABR wants (`summaryLsasOf` over the merged routes and
 *     ASBRs: every prefix at its best cost, the router's own at the link cost, with the area it was learned in and the
 *     areas of its next-hop interfaces).
 *   • Rows: one `RouteRow` per next hop, rows of one prefix adjacent and in path order (D8: they are equal-cost paths),
 *     prefixes in key order (network u32, prefix length): source 'O', AD 110, metric = the route cost (E2/N2: the external
 *     metric), E1/E2 or N1/N2 on external routes ('IA' on inter-area ones, @since P3c [S4]), `isDefault` on
 *     0.0.0.0/0, `iface` the egress port and `nextHop` the neighbour's address when the SPF gives one.
 */
import { ipv4ToU32, type Ipv4Address } from '../../contracts/addr.js';
// (SpfRootIface and SpfNextHop are core/ospf-spf.ts's types; the daemon imports them from there.)
import { AD_OSPF, routeKey, type OspfAreaId, type OspfLsaRow, type RouteRow, type SpfTree } from '../../contracts/tables.js';
import type { SimTime } from '../../contracts/time.js';
import { buildSpfGraph, OSPF_BACKBONE_AREA, ospfAreaRoutes, runSpf, type OspfBorderRouter, type OspfRouteEntry, type SpfNextHop, type SpfRootIface } from '../../core/ospf-spf.js';
import { translationPlan, type TranslationPlan } from './nssa.js';
import type { OspfLsaBody } from './lsdb.js';
import { applyAreaPolicy, stubOf, type ActiveRange, type AreaPolicy } from './area-policy.js';
import { lsdbForArea } from './lsdb.js';
import { summaryLsasOf, type SummaryAsbr, type SummaryRoute } from './originate.js';

/** @since P3 One area to compute: its id and the router's interfaces in it (canonical port order). */
export interface OspfAreaRoot {
  readonly area: OspfAreaId;
  readonly rootIfaces: readonly SpfRootIface[];
}

/** @since P3 The outcome of one computation: the batch rows, the routes behind them and the tree of each area. */
export interface OspfRouteComputation {
  readonly rows: RouteRow[];
  readonly routes: OspfRouteEntry[];
  readonly trees: { area: OspfAreaId; tree: SpfTree }[];
  /** @since P3c [S4] The router is an area border router over the areas computed (the D7 rule). */
  readonly abr: boolean;
  /** @since P3c [S4] The border routers reached, each with the area it is reached in, in router-id order. */
  readonly borderRouters: (OspfBorderRouter & { readonly area: OspfAreaId })[];
  /** @since P3c [S4] The summary LSAs this router wants to originate, by LSDB key (empty unless `abr`). */
  readonly summaries: Map<string, OspfLsaBody>;
  readonly ranges?: readonly ActiveRange[];
  readonly translation?: TranslationPlan;
}

/** Route preference (the module header): intra-area 0 < inter-area 1 < E1/N1 2 < E2/N2 3. */
function rankOf(r: Pick<OspfRouteEntry, 'routeType'>): number {
  if (!r.routeType) return 0;
  if (r.routeType === 'IA') return 1;
  return r.routeType === 'E1' || r.routeType === 'N1' ? 2 : 3;
}

function better(a: OspfRouteEntry, b: OspfRouteEntry): number {
  const ea = rankOf(a);
  const eb = rankOf(b);
  if (ea !== eb) return ea - eb;
  if (a.cost !== b.cost) return a.cost - b.cost;
  return (a.forwardCost ?? 0) - (b.forwardCost ?? 0);
}

function mergeHops(a: readonly SpfNextHop[], b: readonly SpfNextHop[], max: number): SpfNextHop[] {
  const out = a.slice();
  for (const h of b) if (!out.some((x) => x.iface === h.iface && x.nextHop === h.nextHop)) out.push(h);
  return out.slice(0, max);
}

/**
 * @since P3 Run the SPF of every area over `lsdb` from `routerId` and merge the routes (the module header). Areas are
 * computed in the order given; the trees keep that order.
 */
export function computeOspfRoutes(
  lsdb: readonly OspfLsaRow[],
  routerId: Ipv4Address,
  areas: readonly OspfAreaRoot[],
  opts: { readonly maximumPaths: number; readonly now: SimTime; readonly areaPolicy?: AreaPolicy; readonly previousTranslation?: TranslationPlan },
): OspfRouteComputation {
  const trees: { area: OspfAreaId; tree: SpfTree }[] = [];
  const best = new Map<string, OspfRouteEntry>();
  const winners = new Map<string, OspfLsaRow>();
  const abr = areas.length > 1 && areas.some((a) => a.area === OSPF_BACKBONE_AREA);
  const areaOfPort = new Map<string, OspfAreaId>();
  for (const a of areas) for (const r of a.rootIfaces) if (!areaOfPort.has(r.port)) areaOfPort.set(r.port, a.area);
  const hopAreas = (hops: readonly SpfNextHop[]): OspfAreaId[] => {
    const out: OspfAreaId[] = [];
    for (const h of hops) {
      const area = areaOfPort.get(h.iface);
      if (area !== undefined && !out.includes(area)) out.push(area);
    }
    return out;
  };
  const candidates = new Map<string, SummaryRoute>();
  const borders = new Map<Ipv4Address, OspfBorderRouter & { readonly area: OspfAreaId }>();
  const borderAreas = new Map<Ipv4Address, readonly OspfAreaId[]>();
  for (const a of areas) {
    // The ABR's AS-wide database can contain externals learned over a normal area.
    const stub = stubOf(opts.areaPolicy, a.area);
    const visible = lsdbForArea(lsdb, a.area, stub?.nssa ? 'nssa' : !!stub);
    const graph = buildSpfGraph(visible, a.area, opts.now);
    const result = runSpf(graph, routerId, a.rootIfaces);
    trees.push({ area: a.area, tree: result.tree });
    const area = ospfAreaRoutes(graph, result, { maximumPaths: opts.maximumPaths, summaries: !abr || a.area === OSPF_BACKBONE_AREA,
      ...(stub?.nssa ? { nssaBorder: abr, noSummary: stub.noSummary } : {}) });
    for (const r of area.routes) {
      const key = routeKey(r.network, r.prefixLen);
      const prev = best.get(key);
      const cmp = prev ? better(r, prev) : -1;
      const selected = area.nssaWinners?.get(key);
      if (!prev || cmp < 0 || (!cmp && selected && !winners.has(key))) {
        best.set(key, r);
        if (selected) winners.set(key, selected);
        else winners.delete(key);
      } else if (!cmp && prev.routeType === r.routeType) {
        best.set(key, { ...prev, nextHops: mergeHops(prev.nextHops, r.nextHops, opts.maximumPaths) });
      }
    }
    for (const c of area.summaryCandidates) {
      const key = routeKey(c.network, c.prefixLen);
      const prev = candidates.get(key);
      const rank = (x: { inter: boolean; cost: number }): number => (x.inter ? 1 : 0) * 0x1000000 + x.cost;
      if (prev === undefined || rank(c) < rank(prev)) {
        candidates.set(key, { network: c.network, prefixLen: c.prefixLen, cost: c.cost, area: a.area, inter: c.inter, hopAreas: hopAreas(c.nextHops) });
      } else if (rank(c) === rank(prev)) {
        candidates.set(key, { ...prev, hopAreas: [...new Set([...prev.hopAreas, prev.area, a.area, ...hopAreas(c.nextHops)])] });
      }
    }
    for (const b of area.borderRouters) {
      const prev = borders.get(b.routerId);
      const rank = (x: { inter: boolean; cost: number }): number => (x.inter ? 1 : 0) * 0x1000000 + x.cost;
      if (prev === undefined || rank(b) < rank(prev)) {
        borders.set(b.routerId, { ...b, area: a.area });
        borderAreas.set(b.routerId, [a.area]);
      } else if (rank(b) === rank(prev)) {
        borders.set(b.routerId, { ...prev, nextHops: mergeHops(prev.nextHops, b.nextHops, opts.maximumPaths) });
        borderAreas.set(b.routerId, [...new Set([...(borderAreas.get(b.routerId) ?? []), a.area])]);
      }
    }
  }
  const policy = abr && opts.areaPolicy ? applyAreaPolicy(opts.areaPolicy, [...candidates.values()]) : undefined;
  const discards = new Map<string, RouteRow>();
  for (const range of policy?.active ?? []) {
    const { network, prefixLen, metric } = range;
    const key = routeKey(network, prefixLen);
    // A real intra-area path of the same length wins. Otherwise prevent a
    // covering default or a reflected inter-area path from sending holes back.
    const path = best.get(key);
    if (path && !path.routeType) continue;
    if ((discards.get(key)?.metric ?? Infinity) <= metric) continue;
    if (path) best.delete(key);
    winners.delete(key);
    discards.set(key, { key, network, prefixLen, source: 'O', ad: AD_OSPF, metric, updatedAt: opts.now, discard: true });
  }
  const routes = [...best.values()].sort((x, y) => ipv4ToU32(x.network) - ipv4ToU32(y.network) || x.prefixLen - y.prefixLen);
  const borderRouters = [...borders.values()].sort((x, y) => ipv4ToU32(x.routerId) - ipv4ToU32(y.routerId));
  const asbrs: SummaryAsbr[] = borderRouters.filter((b) => b.asbr && !stubOf(opts.areaPolicy, b.area)?.nssa).map((b) => ({ routerId: b.routerId, cost: b.cost, area: b.area, inter: b.inter, hopAreas: [...new Set([...hopAreas(b.nextHops), ...(borderAreas.get(b.routerId) ?? [])])] }));
  const summaries = summaryLsasOf(routerId, abr, areas.map((a) => a.area), policy?.exported ?? [...candidates.values()], asbrs, policy?.into, opts.areaPolicy?.stubs);
  const rows = ospfRouteRows(routes, opts.now);
  for (const discard of discards.values()) rows.push(discard);
  const translation = abr && opts.areaPolicy?.stubs?.some(a => a.nssa)
    ? translationPlan(routerId, trees, lsdb, winners, opts.areaPolicy, opts.now, opts.previousTranslation) : undefined;
  return { rows, routes, trees, abr, borderRouters, summaries, ...(policy ? { ranges: policy.active } : {}),
    ...(translation ? { translation } : {}) };
}

/** @since P3 The `ipv4.routes` rows of `routes` (the module header), in the order given. */
export function ospfRouteRows(routes: readonly OspfRouteEntry[], now: SimTime): RouteRow[] {
  const out: RouteRow[] = [];
  for (const r of routes) {
    for (const h of r.nextHops) {
      const row: RouteRow = {
        key: routeKey(r.network, r.prefixLen),
        network: r.network,
        prefixLen: r.prefixLen,
        source: 'O',
        ad: AD_OSPF,
        metric: r.cost,
        iface: h.iface,
        updatedAt: now,
      };
      if (h.nextHop !== undefined) row.nextHop = h.nextHop;
      if (r.routeType !== undefined) row.routeType = r.routeType;
      if (r.prefixLen === 0 && r.network === '0.0.0.0') row.isDefault = true;
      out.push(row);
    }
  }
  return out;
}

/** @since P3 'O 10.3.0.0/24 [110/3] via 10.0.12.2' — one row in `ip ospf spf` lines ('O IA' @since P3c [S4]). */
export function ospfRouteText(r: Pick<RouteRow, 'network' | 'prefixLen' | 'metric' | 'routeType' | 'nextHop' | 'iface' | 'discard'>): string {
  if (r.discard) return 'O ' + r.network + '/' + r.prefixLen + ' [' + AD_OSPF + '/' + r.metric + '] discard (Null0)';
  const code = r.routeType ? (r.prefixLen === 0 ? 'O*' : 'O ') + r.routeType : 'O';
  return `${code} ${r.network}/${r.prefixLen} [${AD_OSPF}/${r.metric}] via ${r.nextHop ?? r.iface ?? '?'}`;
}
