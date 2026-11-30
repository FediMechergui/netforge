// core/ospf-spf inter-area routes and the type-4 ASBR lookup (ARCHITECTURE-P3C D7 [S4], §3.1, §9.2 W2b; RFC 2328
// §16.1 step (5), §16.2, §16.4): R1's area-1 view of the §3.1 chain at U + 25 s (`O IA` 10.0.23.0/30 [2], `O IA`
// 10.3.0.0/24 [3], `O*E2` 0.0.0.0/0 [1] through the type 4 for 3.3.3.3), routing by the B bit (a summary from a router
// whose router-LSA lacks B is ignored, §16.1–16.2), LSInfinity, the root's own summaries, a type 4 for a router in the
// tree, intra-area and connected prefixes beating a summary, equal-cost ABRs merged in port order, `summaries: false`,
// the border routers and the summary candidates; then protocols/ospf/routes.ts: an ABR examines backbone summaries only,
// intra (any area) < IA < E2, the rows' `routeType`, `O IA` in the route text and in `show ip route`'s code.
import { describe, expect, it } from 'vitest';
import { ospfLsaKey, type OspfLsaRow, type OspfRouterLink } from '../src/contracts/tables.js';
import { LSA_INITIAL_SEQ } from '../src/core/ospf-lsa.js';
import { buildSpfGraph, OSPF_LS_INFINITY, ospfAreaRoutes, ospfRoutes, runSpf, type SpfRootIface } from '../src/core/ospf-spf.js';
import { routeSourceCode } from '../src/protocols/ipv4.js';
import { computeOspfRoutes, ospfRouteText } from '../src/protocols/ospf/routes.js';

const A0 = '0.0.0.0';
const A1 = '0.0.0.1';
const A2 = '0.0.0.2';
const GI0 = 'GigabitEthernet0/0';
const GI1 = 'GigabitEthernet0/1';
const base = { updatedAt: 0, seq: LSA_INITIAL_SEQ, ageAtInstall: 0, installedAt: 0, checksum: 0, length: 0, options: 2, self: false };
type L = [OspfRouterLink['kind'], string, string, number];
const NONE = { b: false, e: false, v: false };
const B = { b: true, e: false, v: false };
const E = { b: false, e: true, v: false };
const BE = { b: true, e: true, v: false };

const R = (area: string, rid: string, links: L[], flags = NONE): OspfLsaRow => ({
  ...base,
  key: ospfLsaKey(area, 1, rid, rid),
  scope: area,
  type: 1,
  lsid: rid,
  advRouter: rid,
  flags: { ...flags },
  links: links.map(([kind, id, data, metric]) => ({ kind, id, data, metric })),
});
const S3 = (area: string, adv: string, network: string, mask: string, metric: number): OspfLsaRow => ({
  ...base,
  key: ospfLsaKey(area, 3, network, adv),
  scope: area,
  type: 3,
  lsid: network,
  advRouter: adv,
  mask,
  metric,
});
const S4 = (area: string, adv: string, asbr: string, metric: number): OspfLsaRow => ({
  ...base,
  key: ospfLsaKey(area, 4, asbr, adv),
  scope: area,
  type: 4,
  lsid: asbr,
  advRouter: adv,
  mask: '0.0.0.0',
  metric,
});
const X = (adv: string, prefix: string, mask: string, metric: number): OspfLsaRow => ({
  ...base,
  key: ospfLsaKey('as', 5, prefix, adv),
  scope: 'as',
  type: 5,
  lsid: prefix,
  advRouter: adv,
  mask,
  metric,
  external: { e2: true, forward: '0.0.0.0', tag: 0 },
});

/** R1 of §3.1 (area 1): its links, R2's area-1 router-LSA (`r2Flags`), R2's summaries and R3's external default. */
function r1View(r2Flags = B, extra: OspfLsaRow[] = []): OspfLsaRow[] {
  return [
    R(A1, '1.1.1.1', [
      ['p2p', '2.2.2.2', '10.0.12.1', 1],
      ['stub', '10.0.12.0', '255.255.255.252', 1],
      ['stub', '10.1.0.0', '255.255.255.0', 1],
    ]),
    R(A1, '2.2.2.2', [
      ['p2p', '1.1.1.1', '10.0.12.2', 1],
      ['stub', '10.0.12.0', '255.255.255.252', 1],
    ], r2Flags),
    S3(A1, '2.2.2.2', '10.0.23.0', '255.255.255.252', 1),
    S3(A1, '2.2.2.2', '10.3.0.0', '255.255.255.0', 2),
    S4(A1, '2.2.2.2', '3.3.3.3', 1),
    X('3.3.3.3', '0.0.0.0', '0.0.0.0', 1),
    ...extra,
  ];
}
const R1_IFACES: SpfRootIface[] = [
  { port: GI0, address: '10.0.12.1' },
  { port: GI1, address: '10.1.0.1' },
];
const viaR2 = { iface: GI0, nextHop: '10.0.12.2' };

function r1Routes(rows: OspfLsaRow[], opts: { summaries?: boolean } = {}) {
  const graph = buildSpfGraph(rows, A1);
  return ospfAreaRoutes(graph, runSpf(graph, '1.1.1.1', R1_IFACES), opts);
}

describe('core.ospf-spf.interarea: RFC 2328 §16.2 on R1 of §3.1', () => {
  it('step 5: O IA 10.0.23.0/30 [2], O IA 10.3.0.0/24 [3] and O*E2 0.0.0.0/0 [1] (forwarding cost 2) through the type 4', () => {
    const out = r1Routes(r1View());
    expect(out.routes).toEqual([
      { network: '0.0.0.0', prefixLen: 0, cost: 1, routeType: 'E2', forwardCost: 2, nextHops: [viaR2] },
      { network: '10.0.23.0', prefixLen: 30, cost: 2, routeType: 'IA', nextHops: [viaR2] },
      { network: '10.3.0.0', prefixLen: 24, cost: 3, routeType: 'IA', nextHops: [viaR2] },
    ]);
    expect(ospfRoutes(buildSpfGraph(r1View(), A1), runSpf(buildSpfGraph(r1View(), A1), '1.1.1.1', R1_IFACES))).toEqual(out.routes);
  });

  it('step 7: the border routers — R2 an ABR intra-area at cost 1, R3 an ASBR inter-area at cost 2', () => {
    expect(r1Routes(r1View()).borderRouters).toEqual([
      { routerId: '2.2.2.2', cost: 1, abr: true, asbr: false, inter: false, nextHops: [viaR2] },
      { routerId: '3.3.3.3', cost: 2, abr: false, asbr: true, inter: true, nextHops: [viaR2] },
    ]);
  });

  it('the summary candidates: every prefix at its best cost, the root\'s own with no next hop, inter-area ones marked', () => {
    expect(r1Routes(r1View()).summaryCandidates).toEqual([
      { network: '10.0.12.0', prefixLen: 30, cost: 1, inter: false, nextHops: [] },
      { network: '10.0.23.0', prefixLen: 30, cost: 2, inter: true, nextHops: [viaR2] },
      { network: '10.1.0.0', prefixLen: 24, cost: 1, inter: false, nextHops: [] },
      { network: '10.3.0.0', prefixLen: 24, cost: 3, inter: true, nextHops: [viaR2] },
    ]);
  });

  it('step 9, routing by the B bit: without B on R2\'s router-LSA every type 3 and type 4 is ignored, so no IA route and no E2 default', () => {
    const out = r1Routes(r1View(NONE));
    expect(out.routes).toEqual([]);
    expect(out.borderRouters).toEqual([]);
    expect(out.summaryCandidates.map((c) => [c.network, c.prefixLen, c.cost])).toEqual([['10.0.12.0', 30, 1], ['10.1.0.0', 24, 1]]);
    // E alone does not make a border router whose summaries count either (§16.2 step (4): an area border router entry)
    expect(r1Routes(r1View(E)).routes).toEqual([]);
    expect(r1Routes(r1View(E)).borderRouters).toEqual([{ routerId: '2.2.2.2', cost: 1, abr: false, asbr: true, inter: false, nextHops: [viaR2] }]);
  });

  it('summaries: false (the non-backbone area of an ABR) examines no summary: no IA route, and the ASBR is not found through the type 4', () => {
    const out = r1Routes(r1View(), { summaries: false });
    expect(out.routes).toEqual([]);
    expect(out.borderRouters).toEqual([{ routerId: '2.2.2.2', cost: 1, abr: true, asbr: false, inter: false, nextHops: [viaR2] }]);
  });

  it('ignored summaries: LSInfinity, the root\'s own, a type 4 for a router in the tree, a type 3 for a connected or intra-area prefix', () => {
    const rows = r1View(B, [
      S3(A1, '2.2.2.2', '10.7.0.0', '255.255.255.0', OSPF_LS_INFINITY),
      S3(A1, '1.1.1.1', '10.8.0.0', '255.255.255.0', 1),
      S4(A1, '2.2.2.2', '1.1.1.1', 5),
      S3(A1, '2.2.2.2', '10.1.0.0', '255.255.255.0', 7),
      S3(A1, '2.2.2.2', '10.0.12.0', '255.255.255.252', 7),
    ]);
    const out = r1Routes(rows);
    expect(out.routes.map((r) => [r.network, r.prefixLen, r.cost, r.routeType])).toEqual([
      ['0.0.0.0', 0, 1, 'E2'],
      ['10.0.23.0', 30, 2, 'IA'],
      ['10.3.0.0', 24, 3, 'IA'],
    ]);
    expect(out.borderRouters.map((b) => b.routerId)).toEqual(['2.2.2.2', '3.3.3.3']);
  });

  it('two ABRs at equal cost advertising one prefix: one IA route, next hops merged in port order; the cheaper ABR alone otherwise', () => {
    const rows = [
      R(A1, '1.1.1.1', [
        ['p2p', '2.2.2.2', '10.0.12.1', 1],
        ['stub', '10.0.12.0', '255.255.255.252', 1],
        ['p2p', '4.4.4.4', '10.0.14.1', 1],
        ['stub', '10.0.14.0', '255.255.255.252', 1],
      ]),
      R(A1, '2.2.2.2', [['p2p', '1.1.1.1', '10.0.12.2', 1], ['stub', '10.0.12.0', '255.255.255.252', 1]], B),
      R(A1, '4.4.4.4', [['p2p', '1.1.1.1', '10.0.14.2', 1], ['stub', '10.0.14.0', '255.255.255.252', 1]], B),
      S3(A1, '2.2.2.2', '10.3.0.0', '255.255.255.0', 2),
      S3(A1, '4.4.4.4', '10.3.0.0', '255.255.255.0', 2),
      S3(A1, '2.2.2.2', '10.5.0.0', '255.255.255.0', 4),
      S3(A1, '4.4.4.4', '10.5.0.0', '255.255.255.0', 3),
    ];
    const graph = buildSpfGraph(rows, A1);
    const ifaces: SpfRootIface[] = [{ port: GI0, address: '10.0.12.1' }, { port: GI1, address: '10.0.14.1' }];
    expect(ospfRoutes(graph, runSpf(graph, '1.1.1.1', ifaces))).toEqual([
      { network: '10.3.0.0', prefixLen: 24, cost: 3, routeType: 'IA', nextHops: [{ iface: GI0, nextHop: '10.0.12.2' }, { iface: GI1, nextHop: '10.0.14.2' }] },
      { network: '10.5.0.0', prefixLen: 24, cost: 4, routeType: 'IA', nextHops: [{ iface: GI1, nextHop: '10.0.14.2' }] },
    ]);
  });

  it('buildSpfGraph: the area\'s summaries in (type, link-state id, advertising router) order; another area\'s and MaxAge copies left out', () => {
    const rows = [
      S4(A1, '2.2.2.2', '3.3.3.3', 1),
      S3(A1, '9.9.9.9', '10.3.0.0', '255.255.255.0', 2),
      S3(A1, '2.2.2.2', '10.3.0.0', '255.255.255.0', 2),
      S3(A1, '2.2.2.2', '10.0.23.0', '255.255.255.252', 1),
      S3(A0, '2.2.2.2', '10.0.12.0', '255.255.255.252', 1),
      { ...S3(A1, '2.2.2.2', '10.4.0.0', '255.255.255.0', 2), maxAge: true as const },
    ];
    expect(buildSpfGraph(rows, A1).summaries.map((s) => [s.type, s.lsid, s.advRouter])).toEqual([
      [3, '10.0.23.0', '2.2.2.2'],
      [3, '10.3.0.0', '2.2.2.2'],
      [3, '10.3.0.0', '9.9.9.9'],
      [4, '3.3.3.3', '2.2.2.2'],
    ]);
  });
});

/** R2 of §3.1 as the root (Gi0/0 area 1, Gi0/1 area 0), with a false ABR in area 1 and R3 an ABR+ASBR in area 0. */
function r2Lsdb(): OspfLsaRow[] {
  return [
    R(A1, '1.1.1.1', [['p2p', '2.2.2.2', '10.0.12.1', 1], ['stub', '10.0.12.0', '255.255.255.252', 1], ['stub', '10.1.0.0', '255.255.255.0', 1]], B),
    R(A1, '2.2.2.2', [['p2p', '1.1.1.1', '10.0.12.2', 1], ['stub', '10.0.12.0', '255.255.255.252', 1]], B),
    S3(A1, '1.1.1.1', '10.9.0.0', '255.255.255.0', 1),
    R(A0, '2.2.2.2', [['p2p', '3.3.3.3', '10.0.23.1', 1], ['stub', '10.0.23.0', '255.255.255.252', 1]], B),
    R(A0, '3.3.3.3', [['p2p', '2.2.2.2', '10.0.23.2', 1], ['stub', '10.0.23.0', '255.255.255.252', 1], ['stub', '10.3.0.0', '255.255.255.0', 1]], BE),
    S3(A0, '3.3.3.3', '10.8.0.0', '255.255.255.0', 1),
    S3(A0, '3.3.3.3', '10.1.0.0', '255.255.255.0', 1),
    X('3.3.3.3', '10.8.0.0', '255.255.255.0', 1),
    X('3.3.3.3', '0.0.0.0', '0.0.0.0', 1),
  ];
}
const R2_AREAS = [
  { area: A1, rootIfaces: [{ port: GI0, address: '10.0.12.2' }] },
  { area: A0, rootIfaces: [{ port: GI1, address: '10.0.23.1' }] },
];

describe('core.ospf-spf.interarea: protocols/ospf/routes.ts across areas', () => {
  it('merges equal paths across areas before suppressing prefix and ASBR summary feedback', () => {
    const rows = [A0, A1].flatMap((area, n) => [
      R(area, '1.1.1.1', [['p2p', '2.2.2.2', `10.0.${n}.1`, 1]], B),
      R(area, '2.2.2.2', [['p2p', '1.1.1.1', `10.0.${n}.2`, 1], ['stub', '10.99.0.0', '255.255.255.0', 1]], E),
    ]);
    const areas = [A0, A1, A2].map((area, n) => ({ area, rootIfaces: [{ port: `p${n}`, address: `10.0.${n}.1` }] }));
    const out = computeOspfRoutes(rows, '1.1.1.1', areas, { maximumPaths: 4, now: 0 });
    expect(out.routes.find((r) => r.network === '10.99.0.0')!.nextHops.map((h) => h.iface)).toEqual(['p0', 'p1']);
    expect(out.borderRouters.find((r) => r.routerId === '2.2.2.2')!.nextHops.map((h) => h.iface)).toEqual(['p0', 'p1']);
    expect([...out.summaries.keys()]).toEqual(['0.0.0.2|3|10.99.0.0|1.1.1.1', '0.0.0.2|4|2.2.2.2|1.1.1.1']);
  });
  it('an ABR examines backbone summaries only; intra (any area) < IA < E2; rows carry routeType IA; O IA in the texts', () => {
    const out = computeOspfRoutes(r2Lsdb(), '2.2.2.2', R2_AREAS, { maximumPaths: 4, now: 0 });
    expect(out.abr).toBe(true);
    expect(out.routes.map((r) => [r.network, r.prefixLen, r.cost, r.routeType ?? 'intra', r.nextHops[0]!.nextHop])).toEqual([
      ['0.0.0.0', 0, 1, 'E2', '10.0.23.2'],
      ['10.1.0.0', 24, 2, 'intra', '10.0.12.1'],
      ['10.3.0.0', 24, 2, 'intra', '10.0.23.2'],
      ['10.8.0.0', 24, 2, 'IA', '10.0.23.2'],
    ]);
    const ia = out.rows.find((r) => r.key === '10.8.0.0/24')!;
    expect([ia.source, ia.ad, ia.metric, ia.routeType, ia.iface, ia.nextHop]).toEqual(['O', 110, 2, 'IA', GI1, '10.0.23.2']);
    expect(ospfRouteText(ia)).toBe('O IA 10.8.0.0/24 [110/2] via 10.0.23.2');
    expect(routeSourceCode(ia)).toBe('O IA');
    expect(routeSourceCode({ ...ia, network: '0.0.0.0', prefixLen: 0, isDefault: true })).toBe('O*IA');
    expect(out.rows.find((r) => r.key === '10.1.0.0/24')!.routeType).toBeUndefined();
    expect(out.rows.find((r) => r.key === '0.0.0.0/0')!.routeType).toBe('E2');
  });

  it('the border routers carry the area they are reached in; the wanted summaries follow §3.1 (type 3s by target area, then the type 4)', () => {
    const out = computeOspfRoutes(r2Lsdb(), '2.2.2.2', R2_AREAS, { maximumPaths: 4, now: 0 });
    expect(out.borderRouters.map((b) => [b.routerId, b.area, b.cost, b.abr, b.asbr, b.inter])).toEqual([
      ['1.1.1.1', A1, 1, true, false, false],
      ['3.3.3.3', A0, 1, true, true, false],
    ]);
    expect([...out.summaries.entries()].map(([k, b]) => [k, b.type, b.lsid, b.mask, b.metric])).toEqual([
      ['0.0.0.0|3|10.0.12.0|2.2.2.2', 3, '10.0.12.0', '255.255.255.252', 1],
      ['0.0.0.0|3|10.1.0.0|2.2.2.2', 3, '10.1.0.0', '255.255.255.0', 2],
      ['0.0.0.1|3|10.0.23.0|2.2.2.2', 3, '10.0.23.0', '255.255.255.252', 1],
      ['0.0.0.1|3|10.3.0.0|2.2.2.2', 3, '10.3.0.0', '255.255.255.0', 2],
      ['0.0.0.1|3|10.8.0.0|2.2.2.2', 3, '10.8.0.0', '255.255.255.0', 2],
      ['0.0.0.1|4|3.3.3.3|2.2.2.2', 4, '3.3.3.3', '0.0.0.0', 1],
    ]);
  });

  it('a router of two non-backbone areas is no ABR: it examines both areas\' summaries and wants none', () => {
    const rows = r2Lsdb().map((r) => (r.scope === A0 ? { ...r, scope: A2, key: r.key.replace(`${A0}|`, `${A2}|`) } : r));
    const areas = [R2_AREAS[0]!, { area: A2, rootIfaces: R2_AREAS[1]!.rootIfaces }];
    const out = computeOspfRoutes(rows, '2.2.2.2', areas, { maximumPaths: 4, now: 0 });
    expect(out.abr).toBe(false);
    expect(out.routes.filter((r) => r.routeType === 'IA').map((r) => [r.network, r.cost])).toEqual([['10.8.0.0', 2], ['10.9.0.0', 2]]);
    expect(out.summaries.size).toBe(0);
  });

  it('a single-area router computes exactly what P3a computed: no abr, no summaries, intra and E2 routes only', () => {
    const rows = r2Lsdb().filter((r) => r.scope !== A1);
    const out = computeOspfRoutes(rows, '2.2.2.2', [R2_AREAS[1]!], { maximumPaths: 4, now: 0 });
    expect(out.abr).toBe(false);
    expect(out.summaries.size).toBe(0);
    expect(out.routes.map((r) => [r.network, r.routeType ?? 'intra'])).toEqual([['0.0.0.0', 'E2'], ['10.1.0.0', 'IA'], ['10.3.0.0', 'intra'], ['10.8.0.0', 'IA']]);
  });
});
