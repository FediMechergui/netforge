/** W4a [S4]: the full section 3.1 chain, with original timing assertions retained. */
import { describe, expect, it } from 'vitest';
import type { DeviceId, LinkId } from '../src/contracts/ids.js';
import type { Simulation } from '../src/contracts/simulation.js';
import type { OspfLsaRow } from '../src/contracts/tables.js';
import { SEC, type SimTime } from '../src/contracts/time.js';
import type { TraceEvent } from '../src/contracts/trace.js';
import { routeSourceCode } from '../src/protocols/ipv4.js';
import { addRouter, adminPort, cursor, debugLines, eventsSince, GI0, GI1, iface, lsdbRows, ospfRoutes, portUpAt, SE0, tableEvents } from './ospf.harness.js';

import { createStagedSimulation } from './staged.world.js';
import { createOspf } from '../src/protocols/ospf.js';
import { buildSpfGraph, runSpf, ospfAreaRoutes } from '../src/core/ospf-spf.js';
import { ospfAreaRoutes as pureAreaRoutes } from '../src/pure.js';
const A0 = '0.0.0.0', A1 = '0.0.0.1';
function ospfWorld(seed: number) { return createStagedSimulation({ seed, stage: 'P3c', factories: { ospf: createOspf } }); }

const P2P = ['ip ospf network point-to-point'];

/**
 * §3.1: R1 Gi0/0 10.0.12.1/30 – R2 Gi0/0 (area 1), R2 Gi0/1 10.0.23.1/30 – R3 Gi0/0 (area 0), point-to-point, shut until
 * `converge`; R1 Gi0/1 10.1.0.0/24 (area 1) and R3 Gi0/1 10.3.0.0/24 (area 0) passive; R3 Se0/0/0 203.0.113.1/30 to
 * ISP (not in OSPF), `ip route 0.0.0.0 0.0.0.0 203.0.113.2`, `default-information originate`.
 */
function chain(): { sim: Simulation; l23: LinkId } {
  const sim = ospfWorld(41);
  addRouter(sim, 'r1', 'R1', [
    iface(GI0, '10.0.12.1', '255.255.255.252', P2P, false),
    iface(GI1, '10.1.0.1', '255.255.255.0'),
    ['router ospf 1', ' router-id 1.1.1.1', ' passive-interface GigabitEthernet0/1', ' network 10.0.12.0 0.0.0.3 area 1', ' network 10.1.0.0 0.0.0.255 area 1'],
  ]);
  addRouter(sim, 'r2', 'R2', [
    iface(GI0, '10.0.12.2', '255.255.255.252', P2P, false),
    iface(GI1, '10.0.23.1', '255.255.255.252', P2P, false),
    ['router ospf 1', ' router-id 2.2.2.2', ' network 10.0.12.0 0.0.0.3 area 1', ' network 10.0.23.0 0.0.0.3 area 0'],
  ]);
  addRouter(sim, 'r3', 'R3', [
    iface(GI0, '10.0.23.2', '255.255.255.252', P2P, false),
    iface(GI1, '10.3.0.1', '255.255.255.0'),
    iface(SE0, '203.0.113.1', '255.255.255.252', ['clock rate 64000']),
    ['ip route 0.0.0.0 0.0.0.0 203.0.113.2'],
    ['router ospf 1', ' router-id 3.3.3.3', ' passive-interface GigabitEthernet0/1', ' network 10.0.23.0 0.0.0.3 area 0', ' network 10.3.0.0 0.0.0.255 area 0', ' default-information originate'],
  ]);
  addRouter(sim, 'isp', 'ISP', [iface(SE0, '203.0.113.2', '255.255.255.252')]);
  for (const [pc, net] of [['pc1', '10.1.0'], ['pc3', '10.3.0']] as const) {
    sim.addDevice({ id: pc, type: 'pc.nfpc', name: pc.toUpperCase(), startupConfig: ['hostname ' + pc.toUpperCase(), '!', 'interface GigabitEthernet0', ` ip address ${net}.10 255.255.255.0`, '!', `ip default-gateway ${net}.1`, '!', 'end', ''].join('\n') });
  }
  sim.addLink({ a: { device: 'r1', port: GI0 }, b: { device: 'r2', port: GI0 } });
  const l23 = sim.addLink({ a: { device: 'r2', port: GI1 }, b: { device: 'r3', port: GI0 } });
  sim.addLink({ a: { device: 'r3', port: SE0 }, b: { device: 'isp', port: SE0 }, media: 'serial-dce' });
  sim.addLink({ a: { device: 'pc1', port: 'GigabitEthernet0' }, b: { device: 'r1', port: GI1 } });
  sim.addLink({ a: { device: 'pc3', port: 'GigabitEthernet0' }, b: { device: 'r3', port: GI1 } });
  sim.runFor(100 * SEC);
  return { sim, l23 };
}

function converge(sim: Simulation): { U: SimTime; evs: TraceEvent[] } {
  const c = cursor(sim);
  for (const [d, p] of [['r1', GI0], ['r2', GI0], ['r2', GI1], ['r3', GI0]] as const) adminPort(sim, d, p, true);
  sim.runToIdle();
  const evs = eventsSince(sim, c);
  return { U: portUpAt(evs, 'r1', GI0)!, evs };
}

const selfRouterLsas = (sim: Simulation, d: DeviceId): OspfLsaRow[] => lsdbRows(sim, d).filter((r) => r.type === 1 && r.self && r.maxAge !== true);
const liveKeys = (sim: Simulation, d: DeviceId): string[] => lsdbRows(sim, d).filter((r) => r.maxAge !== true).map((r) => r.key).sort();
// The RIB retains insertion order across SPF batches; compare its contents in key order.
const routeTable = (sim: Simulation, d: DeviceId) => ospfRoutes(sim, d).sort((a, b) => a.key.localeCompare(b.key)).map((r) => [r.key, r.metric, r.routeType ?? 'intra', r.nextHop, r.iface, routeSourceCode(r)]);

/** The first `ospf-lsdb` write of each self summary row of `device` (key, time from `U`, metric, flushed). */
function summaryWrites(evs: readonly TraceEvent[], device: DeviceId, U: SimTime, flushed: boolean): [string, number, number | undefined][] {
  const seen = new Set<string>();
  const out: [string, number, number | undefined][] = [];
  for (const e of tableEvents(evs, device, 'ospf-lsdb')) {
    if (e.kind !== 'tableWrite') continue;
    const row = e.row as Pick<OspfLsaRow, 'key' | 'type' | 'self' | 'maxAge' | 'metric'>;
    if ((row.type !== 3 && row.type !== 4) || !row.self || (row.maxAge === true) !== flushed || seen.has(row.key)) continue;
    seen.add(row.key);
    out.push([row.key, (e.t - U) / SEC, row.metric]);
  }
  return out;
}

/** R1's `rib` writes of OSPF rows: time from `U`, key, metric, route type, next hop. */
function ribWrites(evs: readonly TraceEvent[], device: DeviceId, U: SimTime) {
  return tableEvents(evs, device, 'rib')
    .filter((e) => e.kind === 'tableWrite' && e.row.source === 'O')
    .map((e) => [(e.t - U) / SEC, e.key, e.row.metric, (e.row as { routeType?: string }).routeType ?? 'intra', e.row.nextHop]);
}

const spfRuns = (evs: readonly TraceEvent[], d: DeviceId, from: SimTime) => debugLines(evs, d, 'ip ospf spf').filter((l) => l.message.startsWith('SPF run')).map((l) => (l.t - from) / SEC);

describe('ospf.originate.summary: §3.1 on staged.world', () => {
  it('exposes the same inter-area paths through the pure entry and the border-router command', () => {
    const { sim } = chain(); converge(sim);
    const graph = buildSpfGraph(lsdbRows(sim, 'r1'), A1, sim.now);
    const spf = runSpf(graph, '1.1.1.1', [{ port: GI0, address: '10.0.12.1' }, { port: GI1, address: '10.1.0.1' }]);
    const routes = ospfAreaRoutes(graph, spf);
    expect(pureAreaRoutes(graph, spf)).toEqual(routes);
    expect(routes.routes.some((r) => r.routeType === 'IA' && r.network === '10.3.0.0' && r.cost === 3)).toBe(true);
    const session = sim.cli.open('r1', 'console'); sim.cli.exec(session, 'enable');
    const result = sim.cli.exec(session, 'show ip ospf border-routers');
    expect(result.error).toBeUndefined();
    expect(result.output.trim().split('\n').map((line) => line.trim().replace(/\s+/g, ' '))).toEqual([
      'Router ID Role Area Path Cost Next hops',
      '2.2.2.2 ABR 0.0.0.1 intra-area 1 10.0.12.2 (GigabitEthernet0/0)',
      '3.3.3.3 ASBR 0.0.0.1 inter-area 2 10.0.12.2 (GigabitEthernet0/0)',
    ]);
  });

  it('does not advertise a border role or summaries between two areas without the backbone', () => {
    const { sim } = chain();
    for (const id of ['r2', 'r3']) expect(sim.configure(id, [
      'router ospf 1', 'no network 10.0.23.0 0.0.0.3 area 0', 'network 10.0.23.0 0.0.0.3 area 2',
      ...(id === 'r3' ? ['no network 10.3.0.0 0.0.0.255 area 0', 'network 10.3.0.0 0.0.0.255 area 2'] : []),
    ]).ok).toBe(true);
    converge(sim);
    expect(selfRouterLsas(sim, 'r2').every((r) => r.flags?.b === false)).toBe(true);
    expect(lsdbRows(sim, 'r2').filter((r) => (r.type === 3 || r.type === 4) && r.maxAge !== true)).toEqual([]);
    expect(ospfRoutes(sim, 'r1').filter((r) => r.routeType === 'IA' || r.network === '0.0.0.0')).toEqual([]);
  });

  it('steps 1–6: B on R2 in both areas, the type 3s at U + 5 s and U + 15 s, the type 4 into area 1, R1\'s O IA routes at U + 15 s and U + 25 s, O*E2 at U + 25 s, the area-scoped LSDB', () => {
    const { sim } = chain();
    const { U, evs } = converge(sim);
    // step 1: R2's two router-LSAs carry B; R3's carries E
    expect(selfRouterLsas(sim, 'r2').map((r) => [r.scope, r.flags?.b, r.flags?.e]).sort()).toEqual([[A0, true, false], [A1, true, false]]);
    expect(selfRouterLsas(sim, 'r3').map((r) => [r.scope, r.flags?.b, r.flags?.e])).toEqual([[A0, false, true]]);
    expect(selfRouterLsas(sim, 'r1').map((r) => [r.scope, r.flags?.b, r.flags?.e])).toEqual([[A1, false, false]]);
    // steps 3 and 4: R2's summaries, in this order, at these instants, with these metrics
    expect(summaryWrites(evs, 'r2', U, false)).toEqual([
      ['0.0.0.0|3|10.0.12.0|2.2.2.2', 5, 1],
      ['0.0.0.1|3|10.0.23.0|2.2.2.2', 5, 1],
      ['0.0.0.0|3|10.1.0.0|2.2.2.2', 15, 2],
      ['0.0.0.1|3|10.3.0.0|2.2.2.2', 15, 2],
      ['0.0.0.1|4|3.3.3.3|2.2.2.2', 15, 1],
    ]);
    expect(summaryWrites(evs, 'r2', U, true)).toEqual([]);
    expect(summaryWrites(evs, 'r1', U, false)).toEqual([]);
    expect(summaryWrites(evs, 'r3', U, false)).toEqual([]);
    // steps 4 and 5: R1's and R3's inter-area routes, and R1's E2 default through the type 4
    expect(ribWrites(evs, 'r1', U)).toEqual([
      [15, '10.0.23.0/30', 2, 'IA', '10.0.12.2'],
      [25, '0.0.0.0/0', 1, 'E2', '10.0.12.2'],
      [25, '10.3.0.0/24', 3, 'IA', '10.0.12.2'],
    ]);
    expect(ribWrites(evs, 'r3', U)).toEqual([
      [15, '10.0.12.0/30', 2, 'IA', '10.0.23.1'],
      [25, '10.1.0.0/24', 3, 'IA', '10.0.23.1'],
    ]);
    expect(routeTable(sim, 'r1')).toEqual([
      ['0.0.0.0/0', 1, 'E2', '10.0.12.2', GI0, 'O*E2'],
      ['10.0.23.0/30', 2, 'IA', '10.0.12.2', GI0, 'O IA'],
      ['10.3.0.0/24', 3, 'IA', '10.0.12.2', GI0, 'O IA'],
    ]);
    // R2: intra-area routes of both areas and the E2 default; no IA route
    expect(routeTable(sim, 'r2')).toEqual([
      ['0.0.0.0/0', 1, 'E2', '10.0.23.2', GI1, 'O*E2'],
      ['10.1.0.0/24', 2, 'intra', '10.0.12.1', GI0, 'O'],
      ['10.3.0.0/24', 2, 'intra', '10.0.23.2', GI1, 'O'],
    ]);
    // step 6: area-scoped rows — R1 holds area 1 and the AS-scoped external, no area-0 router-LSA
    expect(liveKeys(sim, 'r1')).toEqual([
      '0.0.0.1|1|1.1.1.1|1.1.1.1',
      '0.0.0.1|1|2.2.2.2|2.2.2.2',
      '0.0.0.1|3|10.0.23.0|2.2.2.2',
      '0.0.0.1|3|10.3.0.0|2.2.2.2',
      '0.0.0.1|4|3.3.3.3|2.2.2.2',
      'as|5|0.0.0.0|3.3.3.3',
    ]);
    expect(liveKeys(sim, 'r3')).toEqual([
      '0.0.0.0|1|2.2.2.2|2.2.2.2',
      '0.0.0.0|1|3.3.3.3|3.3.3.3',
      '0.0.0.0|3|10.0.12.0|2.2.2.2',
      '0.0.0.0|3|10.1.0.0|2.2.2.2',
      'as|5|0.0.0.0|3.3.3.3',
    ]);
    expect(lsdbRows(sim, 'r1').find((r) => r.key === '0.0.0.1|1|2.2.2.2|2.2.2.2')?.flags?.b).toBe(true);
    // no SPF churn from a router's own summaries: R2 runs at U + 5 s and U + 15 s only; R1 and R3 once more at U + 25 s
    expect(spfRuns(evs, 'r2', U)).toEqual([5, 15]);
    expect(spfRuns(evs, 'r1', U)).toEqual([5, 15, 25]);
    expect(spfRuns(evs, 'r3', U)).toEqual([5, 15, 25]);
  });

  it('step 8: a summarised network goes away — R2 flushes its type 3 at T + 5 s (no re-origination), R1 drops the O IA route at T + 10 s', () => {
    const { sim } = chain();
    const { U } = converge(sim);
    sim.runFor(U + 60 * SEC - sim.now);
    const T = sim.now;
    const c = cursor(sim);
    adminPort(sim, 'r3', GI1, false);
    sim.runToIdle();
    const evs = eventsSince(sim, c);
    // RC9: receipt of R3's LSA includes the deterministic Ethernet transmission delay.
    expect(summaryWrites(evs, 'r2', T, true)).toEqual([['0.0.0.1|3|10.3.0.0|2.2.2.2', 5.000001936, 2]]);
    expect(summaryWrites(evs, 'r2', T, false)).toEqual([]);
    const removed = debugLines(evs, 'r1', 'ip ospf spf').filter((l) => l.message.startsWith('route removed'));
    expect(removed.map((l) => [(l.t - T) / SEC, l.message])).toEqual([[10.000002864, 'route removed: O IA 10.3.0.0/24 [110/3] via 10.0.12.2']]);
    expect(routeTable(sim, 'r1').map((r) => r[0])).toEqual(['0.0.0.0/0', '10.0.23.0/30']);
    expect(liveKeys(sim, 'r1')).not.toContain('0.0.0.1|3|10.3.0.0|2.2.2.2');
  });

  it('step 9: the ABR loses area 0 — R2\'s area-1 router-LSA without B at T2; every O IA route and the O*E2 default gone from R1 at T2 + 5 s; R2 flushes every summary at T2 + 5 s', () => {
    const { sim, l23 } = chain();
    const { U } = converge(sim);
    sim.runFor(U + 60 * SEC - sim.now);
    const T2 = sim.now;
    const c = cursor(sim);
    sim.removeLink(l23);
    sim.runToIdle();
    const evs = eventsSince(sim, c);
    const r2Router = tableEvents(evs, 'r2', 'ospf-lsdb').filter((e) => e.kind === 'tableWrite' && e.row.key === '0.0.0.1|1|2.2.2.2|2.2.2.2');
    expect(r2Router.map((e) => [(e.t - T2) / SEC, (e.row.flags as OspfLsaRow['flags'])?.b])).toEqual([[0, false]]);
    expect(selfRouterLsas(sim, 'r2').find((r) => r.scope === A1)?.flags?.b).toBe(false);
    // RC9: the summary flushes arrive before the already pending SPF; the scheduler coalesces them into that run.
    const removed = debugLines(evs, 'r1', 'ip ospf spf').filter((l) => l.message.startsWith('route removed'));
    expect(removed.map((l) => [(l.t - T2) / SEC, l.message.slice('route removed: '.length)])).toEqual([
      [5.000003096, 'O*E2 0.0.0.0/0 [110/1] via 10.0.12.2'],
      [5.000003096, 'O IA 10.0.23.0/30 [110/2] via 10.0.12.2'],
      [5.000003096, 'O IA 10.3.0.0/24 [110/3] via 10.0.12.2'],
    ]);
    expect(spfRuns(evs, 'r1', T2)).toEqual([5.000003096]);
    expect(routeTable(sim, 'r1')).toEqual([]);
    // R2's own SPF at T2 + 5 s wants no summary: every type 3 and type 4 it originated is flushed, none re-originated
    expect(summaryWrites(evs, 'r2', T2, true).map(([k, t]) => [k, t])).toEqual([
      ['0.0.0.0|3|10.0.12.0|2.2.2.2', 5],
      ['0.0.0.0|3|10.1.0.0|2.2.2.2', 5],
      ['0.0.0.1|3|10.0.23.0|2.2.2.2', 5],
      ['0.0.0.1|3|10.3.0.0|2.2.2.2', 5],
      ['0.0.0.1|4|3.3.3.3|2.2.2.2', 5],
    ]);
    expect(summaryWrites(evs, 'r2', T2, false)).toEqual([]);
    expect(lsdbRows(sim, 'r2').filter((r) => (r.type === 3 || r.type === 4) && r.maxAge !== true)).toEqual([]);
    expect(lsdbRows(sim, 'r1').filter((r) => (r.type === 3 || r.type === 4) && r.maxAge !== true)).toEqual([]);
  });
});
