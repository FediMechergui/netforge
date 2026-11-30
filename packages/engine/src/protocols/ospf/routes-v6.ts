/** Merge OSPFv3 area routes and originate ABR summaries without feeding a route back into its source area. */
import { ipv4ToU32, u32ToIpv4 } from '../../contracts/addr.js';
import { AD_OSPF, route6Key, type Route6Row, type SpfTree } from '../../contracts/tables.js';
import type { SimTime } from '../../contracts/time.js';
import type { Ospf6DbRow, Ospf6LsaBody } from '../../core/ospf6-lsa.js';
import { buildSpfGraph6, compareOspf6Addresses, ospf6AreaRoutes, runSpf6, type Ospf6BorderRouter, type Ospf6RootIface, type Ospf6RouteEntry } from '../../core/ospf6-spf.js';
import { OSPF6_DEFAULT_OPTIONS, OSPF6_LSA_KIND as K } from '../../pdu/codecs/ospf6.js';
import type { Iface } from './engine.js';
import { ospf6LsaKey } from './lsdb-v6.js';
import { ospf6Abr, ospf6Running } from './originate-v6.js';
import { nsmAtLeast } from './nsm.js';

const rank = (r: Ospf6RouteEntry): number => r.routeType === 'OE2' ? 2 : r.routeType === 'OI' ? 1 : 0;
const preference = (a: Ospf6RouteEntry, b: Ospf6RouteEntry): number => rank(a) - rank(b) || a.cost - b.cost || (a.forwardCost ?? 0) - (b.forwardCost ?? 0);
type Candidate = Ospf6RouteEntry & { readonly areas: readonly string[] };

export function computeOspf6Routes(
  lsdb: readonly Ospf6DbRow[], rid: string, ifaces: readonly Iface[], now: SimTime, maximumPaths: number,
  summaryId: (prefix: string) => number,
): { rows: Route6Row[]; routes: readonly Ospf6RouteEntry[]; trees: { area: string; tree: SpfTree }[]; summaries: Map<string, Ospf6LsaBody> } {
  const active = ifaces.filter(ospf6Running);
  const abr = ospf6Abr(active);
  const areas = [...new Set(active.map((i) => i.area))];
  const portRank = new Map(ifaces.map((i, n) => [i.port, n]));
  const areaOfPort = new Map(ifaces.map((i) => [i.port, i.area]));
  const best = new Map<string, Ospf6RouteEntry>(), candidates = new Map<string, Candidate>();
  const borders = new Map<string, Ospf6BorderRouter & { areas: readonly string[] }>();
  const trees: { area: string; tree: SpfTree }[] = [];
  const merge = (a: Ospf6RouteEntry['nextHops'], b: Ospf6RouteEntry['nextHops']): Ospf6RouteEntry['nextHops'] => {
    const out = [...a];
    for (const h of b) if (!out.some((x) => x.iface === h.iface && x.nextHop === h.nextHop)) out.push(h);
    return out.sort((x, y) => (portRank.get(x.iface) ?? 0) - (portRank.get(y.iface) ?? 0)
      || (x.nextHop === y.nextHop ? 0 : x.nextHop === undefined ? -1 : y.nextHop === undefined ? 1 : compareOspf6Addresses(x.nextHop, y.nextHop))).slice(0, maximumPaths);
  };
  for (const area of areas) {
    const roots: Ospf6RootIface[] = active.filter((i) => i.area === area).map((i) => ({
      port: i.port, ifaceId: i.ifaceId!, linkLocal: i.address!, prefixes: i.prefixes ?? [],
      neighbors: [...i.nbrs.values()].filter((n) => n.ifaceId !== undefined && nsmAtLeast(n.state, '2way')).map((n) => ({ routerId: n.routerId, ifaceId: n.ifaceId!, linkLocal: n.address })),
    }));
    const graph = buildSpfGraph6(lsdb, area, now), result = runSpf6(graph, rid, roots);
    trees.push({ area, tree: result.tree });
    const computed = ospf6AreaRoutes(graph, result, { maximumPaths, summaries: !abr || area === '0.0.0.0' });
    for (const r of computed.routes) {
      const key = route6Key(r.network, r.prefixLen), old = best.get(key);
      if (old === undefined || preference(r, old) < 0) best.set(key, r);
      else if (preference(r, old) === 0) best.set(key, { ...old, nextHops: merge(old.nextHops, r.nextHops) });
    }
    for (const r of computed.summaryCandidates) {
      const key = route6Key(r.network, r.prefixLen), old = candidates.get(key);
      if (old === undefined || preference(r, old) < 0) candidates.set(key, { ...r, areas: [area] });
      else if (preference(r, old) === 0) candidates.set(key, { ...old, areas: [...new Set([...old.areas, area])], nextHops: merge(old.nextHops, r.nextHops) });
    }
    for (const b of computed.borderRouters) {
      const old = borders.get(b.routerId);
      if (old === undefined || Number(b.inter) < Number(old.inter) || b.inter === old.inter && b.cost < old.cost) borders.set(b.routerId, { ...b, areas: [area] });
      else if (b.inter === old.inter && b.cost === old.cost) borders.set(b.routerId, { ...old, areas: [...new Set([...old.areas, area])], nextHops: merge(old.nextHops, b.nextHops) });
    }
  }
  const routes = [...best.values()].sort((a, b) => compareOspf6Addresses(a.network, b.network) || a.prefixLen - b.prefixLen);
  const rows: Route6Row[] = routes.flatMap((r) => r.nextHops.map((h) => ({
    key: route6Key(r.network, r.prefixLen), network: r.network, prefixLen: r.prefixLen, source: 'O' as const,
    ad: AD_OSPF, metric: r.cost, iface: h.iface, ...(h.nextHop === undefined ? {} : { nextHop: h.nextHop }), updatedAt: now,
    ...(r.routeType === undefined ? {} : { routeType: r.routeType }), ...(r.prefixLen === 0 ? { isDefault: true } : {}),
  })));
  const summaries = new Map<string, Ospf6LsaBody>();
  const canSummarise = (r: { areas: readonly string[]; inter: boolean; nextHops: Ospf6RouteEntry['nextHops'] }, target: string): boolean =>
    !r.areas.includes(target) && !r.nextHops.some((h) => areaOfPort.get(h.iface) === target) && (!r.inter || r.areas.includes('0.0.0.0') && target !== '0.0.0.0');
  if (abr) for (const target of [...areas].sort((a, b) => ipv4ToU32(a) - ipv4ToU32(b))) {
    for (const r of [...candidates.values()].sort((a, b) => compareOspf6Addresses(a.network, b.network) || a.prefixLen - b.prefixLen)) {
      if (r.cost >= 0xffffff || !canSummarise({ ...r, inter: r.routeType === 'OI' }, target)) continue;
      const lsid = u32ToIpv4(summaryId(route6Key(r.network, r.prefixLen)));
      const body: Ospf6LsaBody = { type: K.interAreaPrefix, lsid, advRouter: rid, options: 0, metric: r.cost, prefixes: [{ prefix: r.network, prefixLen: r.prefixLen, metric: r.cost }] };
      summaries.set(ospf6LsaKey(target, body.type, lsid, rid), body);
    }
    for (const b of [...borders.values()].sort((a, b) => ipv4ToU32(a.routerId) - ipv4ToU32(b.routerId))) {
      if (!b.asbr || b.cost >= 0xffffff || !canSummarise(b, target)) continue;
      const body: Ospf6LsaBody = { type: K.interAreaRouter, lsid: b.routerId, advRouter: rid, options: OSPF6_DEFAULT_OPTIONS, metric: b.cost, destRouterId: b.routerId };
      summaries.set(ospf6LsaKey(target, body.type, body.lsid, rid), body);
    }
  }
  return { rows, routes, trees, summaries };
}
