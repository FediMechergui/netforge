import { describe, expect, it } from 'vitest';
import { u32ToIpv4 } from '../src/contracts/addr.js';
import type { Ospf6DbRow, Ospf6LsaBody } from '../src/core/ospf6-lsa.js';
import { buildSpfGraph6, ospf6AreaRoutes, ospf6Routes, runSpf6, spfSteps6, type Ospf6RootIface } from '../src/core/ospf6-spf.js';
import { LSA_INITIAL_SEQ } from '../src/core/ospf-lsa.js';
import { OSPF_V6_LSA, ospf6LsaKey } from '../src/protocols/ospf/lsdb-v6.js';
import { computeOspf6Routes } from '../src/protocols/ospf/routes-v6.js';
import type { Iface } from '../src/protocols/ospf/engine.js';

const rid = (n: number): string => `${n}.${n}.${n}.${n}`;
type Link = NonNullable<Ospf6LsaBody['links']>[number];
const p2p = (cost: number, ifaceId: number, nbrIfaceId: number, n: number): Link => ({ type: 1, metric: cost, ifaceId, nbrIfaceId, nbrRouterId: rid(n) });
function row(type: number, n: number, fields: Partial<Ospf6LsaBody> = {}, id = 0, scope = '0.0.0.0'): Ospf6DbRow {
  const b = { type, lsid: u32ToIpv4(id), advRouter: rid(n), options: 0x13, ...fields };
  return OSPF_V6_LSA.selfRowOf(ospf6LsaKey(scope, type, b.lsid, b.advRouter), scope, b, LSA_INITIAL_SEQ, 0);
}
const router = (n: number, links: Link[], flags = { b: false, e: false, v: false }): Ospf6DbRow => row(0x2001, n, { links, flags });
const prefix = (n: number, network: string, metric = 1): Ospf6DbRow => row(0x2009, n, { ref: { lsType: 0x2001, lsId: 0, advRouter: rid(n) }, prefixes: [{ prefix: network, prefixLen: 64, metric }] });
const link = (n: number, id: number, port: string): Ospf6DbRow => row(8, n, { linkLocal: `fe80::${n}`, prefixes: [], priority: 1 }, id, `link:${port}`);
const rootIface = (port: string, ifaceId: number, n: number, nbrIfaceId: number): Ospf6RootIface => ({ port, ifaceId, linkLocal: 'fe80::1', prefixes: [], neighbors: [{ routerId: rid(n), ifaceId: nbrIfaceId, linkLocal: `fe80::${n}` }] });
function activeIface(area: string, port: string, ifaceId: number, n: number, nbrIfaceId: number): Iface {
  return {
    area, port, ifaceId, address: 'fe80::1', role: 'routed', networkType: 'point-to-point', cost: 1, costSource: 'configured',
    priority: 1, helloS: 10, deadS: 40, passive: false, silent: false, state: 'point-to-point', stateSince: 0,
    dr: '0.0.0.0', bdr: '0.0.0.0', joined: new Set(), helloCount: 0, pairMark: 0, replyArmed: false, drHelloArmed: false,
    nbrs: new Map([[rid(n), {
      port, routerId: rid(n), ifaceId: nbrIfaceId, address: `fe80::${n}`, priority: 1, state: 'full', stateSince: 0,
      attempt: 0, ddSeq: 1, master: false, allSent: true, summary: [], requests: new Map(), lastLsr: [], rxmt: new Map(),
      rxmtArmed: false, exstartRetransmits: 0, deadAt: 40_000_000_000, sentBack: new Map(),
    }]]),
  };
}
const run = (rows: Ospf6DbRow[], roots: Ospf6RootIface[], max = 4) => {
  const g = buildSpfGraph6(rows, '0.0.0.0');
  return ospf6Routes(g, runSpf6(g, rid(1), roots), { maximumPaths: max });
};

describe('OSPFv3 SPF and prefix attachment', () => {
  it('withdraws both forwarding and ABR summaries when the confirming Link-LSA disappears or reaches MaxAge', () => {
    const rows = [router(1, [p2p(1, 1, 8, 2)]), router(2, [p2p(1, 8, 1, 1)]), prefix(2, '2001:db8:2::'), link(2, 8, 'a')];
    const ifaces = [activeIface('0.0.0.0', 'a', 1, 2, 8), activeIface('0.0.0.1', 'b', 2, 3, 9)];
    const compute = (db: Ospf6DbRow[]) => computeOspf6Routes(db, rid(1), ifaces, 0, 4, () => 1);
    expect(compute(rows).rows).toHaveLength(1);
    expect(compute(rows).summaries.size).toBe(1);
    for (const db of [rows.slice(0, 3), rows.map((r) => r.type === 8 ? { ...r, maxAge: true as const } : r)]) {
      expect(compute(db).rows).toEqual([]);
      expect(compute(db).summaries.size).toBe(0);
    }
  });

  it('does not advertise equal-cost prefixes or ASBRs back into either source area', () => {
    const rows = ['0.0.0.0', '0.0.0.1'].flatMap((area, index) => {
      const id = index + 1, peerId = index + 8, port = index === 0 ? 'a' : 'b';
      return [router(1, [p2p(1, id, peerId, 2)]), router(2, [p2p(1, peerId, id, 1)], { b: false, e: true, v: false }), prefix(2, '2001:db8:2::')]
        .map((r) => ({ ...r, scope: area, key: ospf6LsaKey(area, r.type, r.lsid, r.advRouter) })).concat([link(2, peerId, port)]);
    });
    const ifaces = [activeIface('0.0.0.0', 'a', 1, 2, 8), activeIface('0.0.0.1', 'b', 2, 2, 9), activeIface('0.0.0.2', 'c', 3, 3, 10)];
    const result = computeOspf6Routes(rows, rid(1), ifaces, 0, 4, () => 1);
    expect(result.rows.map((r) => r.iface)).toEqual(['a', 'b']);
    expect([...result.summaries.keys()].map((k) => k.split('|').slice(0, 2).join('|'))).toEqual(['0.0.0.2|8195', '0.0.0.2|8196']);
  });

  it('excludes NU prefixes from intra-area, inter-area and external unicast routes', () => {
    const rows = [router(1, [p2p(1, 1, 8, 2)]), router(2, [p2p(1, 8, 1, 1)], { b: true, e: true, v: false }), link(2, 8, 'a'),
      row(0x2009, 2, { ref: { lsType: 0x2001, lsId: 0, advRouter: rid(2) }, prefixes: [{ prefix: '2001:db8:2::', prefixLen: 64, metric: 1, options: 1 }] }),
      row(0x2003, 2, { metric: 1, prefixes: [{ prefix: '2001:db8:3::', prefixLen: 64, metric: 1, options: 1 }] }),
      row(0x4005, 2, { metric: 1, external: { e2: true }, prefixes: [{ prefix: '::', prefixLen: 0, metric: 1, options: 1 }] }, 0, 'as')];
    const g = buildSpfGraph6(rows, '0.0.0.0'), result = ospf6AreaRoutes(g, runSpf6(g, rid(1), [rootIface('a', 1, 2, 8)]));
    expect(result.routes).toEqual([]); expect(result.summaryCandidates).toEqual([]);
  });
  it('requires reciprocal interface IDs and a link-local next hop confirmed by both hello and link-LSA', () => {
    const rows = [router(1, [p2p(1, 1, 8, 2)]), router(2, [p2p(1, 8, 1, 1)]), prefix(2, '2001:db8:2::'), link(2, 8, 'a')];
    const roots = [rootIface('a', 1, 2, 8)];
    expect(run(rows, roots)).toEqual([{ network: '2001:db8:2::', prefixLen: 64, cost: 2, nextHops: [{ iface: 'a', nextHop: 'fe80::2' }] }]);
    expect(run(rows.slice(0, 3), roots)).toEqual([]);
    expect(run([...rows.slice(0, 3), link(2, 8, 'wrong-port')], roots)).toEqual([]);
    expect(run(rows, [{ ...roots[0]!, neighbors: [{ routerId: rid(2), ifaceId: 8, linkLocal: 'fe80::bad' }] }])).toEqual([]);
    expect(run([rows[0]!, router(2, [p2p(1, 9, 1, 1)]), rows[2]!, rows[3]!], roots)).toEqual([]);
  });

  it('merges a diamond in deterministic port order, caps multipath and shares the stepper traversal', () => {
    const rows = [router(1, [p2p(1, 1, 7, 2), p2p(1, 2, 8, 3)]), router(2, [p2p(1, 7, 1, 1), p2p(1, 9, 11, 4)]), router(3, [p2p(1, 8, 2, 1), p2p(1, 10, 12, 4)]), router(4, [p2p(1, 11, 9, 2), p2p(1, 12, 10, 3)]), prefix(4, '2001:db8:4::'), link(2, 7, 'z'), link(3, 8, 'a')];
    const roots = [rootIface('z', 1, 2, 7), rootIface('a', 2, 3, 8)];
    expect(run(rows, roots)).toMatchObject([{ cost: 3, nextHops: [{ iface: 'z', nextHop: 'fe80::2' }, { iface: 'a', nextHop: 'fe80::3' }] }]);
    expect(run(rows.slice().reverse(), roots)).toEqual(run(rows, roots));
    expect(run(rows, roots, 1)[0]!.nextHops).toEqual([{ iface: 'z', nextHop: 'fe80::2' }]);
    const graph = buildSpfGraph6(rows, '0.0.0.0');
    expect(spfSteps6(graph, rid(1), roots).map((s) => s.settled)).toEqual(runSpf6(graph, rid(1), roots).tree.vertices);
  });

  it('uses the DR router ID plus interface ID as the network vertex and resolves a directly attached peer', () => {
    const transit = (id: number): Link => ({ type: 2, metric: 1, ifaceId: id, nbrIfaceId: 9, nbrRouterId: rid(2) });
    const rows = [router(1, [transit(1)]), router(2, [transit(9)]), router(3, [transit(17)]), row(0x2002, 2, { attached: [rid(1), rid(2), rid(3)] }, 9), prefix(3, '2001:db8:3::'), link(2, 9, 'a'), link(3, 17, 'a')];
    const roots = [{ ...rootIface('a', 1, 2, 9), neighbors: [...rootIface('a', 1, 2, 9).neighbors, { routerId: rid(3), ifaceId: 17, linkLocal: 'fe80::3' }] }];
    const graph = buildSpfGraph6(rows, '0.0.0.0'), result = runSpf6(graph, rid(1), roots);
    expect(result.tree.vertices.map((v) => v.key)).toEqual(['R:1.1.1.1', 'N:2.2.2.2.9', 'R:2.2.2.2', 'R:3.3.3.3']);
    expect(ospf6Routes(graph, result)).toMatchObject([{ cost: 2, nextHops: [{ iface: 'a', nextHop: 'fe80::3' }] }]);
    const lan = row(0x2009, 2, { ref: { lsType: 0x2002, lsId: 9, advRouter: rid(2) }, prefixes: [{ prefix: '2001:db8:123::', prefixLen: 64, metric: 0 }] }, 9);
    expect(run([...rows, lan], roots).find((r) => r.network === '2001:db8:123::')).toEqual({ network: '2001:db8:123::', prefixLen: 64, cost: 1, nextHops: [{ iface: 'a' }] });
    const external = row(0x4005, 3, { metric: 20, external: { e2: true, forward: '2001:db8:123::99' }, prefixes: [{ prefix: '::', prefixLen: 0, metric: 20 }] }, 0, 'as');
    const withAsbr = rows.map((r) => r.type === 0x2001 && r.advRouter === rid(3) ? { ...r, flags: { b: false, e: true, v: false } } : r);
    expect(run([...withAsbr, lan, external], roots).find((r) => r.network === '::')!.nextHops).toEqual([{ iface: 'a', nextHop: '2001:db8:123::99' }]);
  });

  it('prefers intra-area routes, requires an ABR for summaries, and reaches an external ASBR through a type 4', () => {
    const rows = [router(1, [p2p(1, 1, 8, 2)]), router(2, [p2p(1, 8, 1, 1)], { b: true, e: false, v: false }), link(2, 8, 'a'),
      row(0x2003, 2, { metric: 9, prefixes: [{ prefix: '2001:db8:99::', prefixLen: 64, metric: 9 }] }, 3),
      row(0x2004, 2, { metric: 4, destRouterId: rid(4) }, 4),
      row(0x4005, 4, { metric: 20, external: { e2: true }, prefixes: [{ prefix: '::', prefixLen: 0, metric: 20 }] }, 0, 'as')];
    const roots = [rootIface('a', 1, 2, 8)];
    expect(run(rows, roots)).toMatchObject([{ network: '::', cost: 20, forwardCost: 5, routeType: 'OE2' }, { network: '2001:db8:99::', cost: 10, routeType: 'OI' }]);
    expect(run([rows[0]!, router(2, [p2p(1, 8, 1, 1)]), ...rows.slice(2)], roots)).toEqual([]);
    const intra = run([...rows, prefix(2, '2001:db8:99::', 100)], roots).find((r) => r.network === '2001:db8:99::')!;
    expect(intra.cost).toBe(101); expect(intra.routeType).toBeUndefined();
    const g = buildSpfGraph6(rows, '0.0.0.0');
    expect(ospf6AreaRoutes(g, runSpf6(g, rid(1), roots), { summaries: false }).routes).toEqual([]);
  });

  it('ignores MaxAge, disabled forwarding capability and a prefix referencing a missing router-LSA fragment', () => {
    const rows = [router(1, [p2p(1, 1, 8, 2)]), router(2, [p2p(1, 8, 1, 1)]), link(2, 8, 'a'), prefix(2, '2001:db8:2::')];
    const roots = [rootIface('a', 1, 2, 8)];
    expect(run(rows.map((r, n) => n === 1 ? { ...r, maxAge: true } : r), roots)).toEqual([]);
    expect(run(rows.map((r, n) => n === 1 ? { ...r, options: 3 } : r), roots)).toEqual([]);
    expect(run(rows.map((r, n) => n === 3 ? { ...r, ref: { lsType: 0x2001, lsId: 99, advRouter: rid(2) } } : r), roots)).toEqual([]);
    const g = buildSpfGraph6(rows, '0.0.0.0', 3600 * 1_000_000_000);
    expect(ospf6Routes(g, runSpf6(g, rid(1), roots))).toEqual([]);
  });
});
