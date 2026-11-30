/**
 * ospf.b-flag — the router-LSA's B bit by the ARCHITECTURE-P3C D7 rule (an up, addressed area-0 interface and one more
 * area; [S4], §4.4, §9.2 W2b item 19, §9.5): `isAreaBorder` (pure); on `staged.world` a two-area router with both
 * interfaces up carries B in both router-LSAs and summarises its connected networks; it loses B (and flushes its
 * summaries) when its area-0 interface goes down and regains it when the interface returns; a router of two
 * non-backbone areas, or whose area-0 interface is administratively down, never carries B (P3a set B over every
 * configured interface of more than one area); and the scan of every P3 golden world for a router whose B bit flips
 * under the new rule (D7: lab 07's R2 keeps B; no other world is expected to move) — the flips are listed in the
 * failure message for the item's report.
 */
import { describe, expect, it } from 'vitest';
import type { DeviceId } from '../src/contracts/ids.js';
import type { Simulation } from '../src/contracts/simulation.js';
import type { OspfInterfaceRow, OspfLsaRow } from '../src/contracts/tables.js';
import { SEC, type SimTime } from '../src/contracts/time.js';
import type { TraceEvent } from '../src/contracts/trace.js';
import { isAreaBorder } from '../src/protocols/ospf/originate.js';
import { addRouter, adminPort, cursor, eventsSince, GI0, GI1, iface, lsdbRows, ospfWorld, portUpAt, tableEvents } from './ospf.harness.js';
import { p3Worlds } from './profile-digests.harness.js';

const A0 = '0.0.0.0';
const A1 = '0.0.0.1';
const A2 = '0.0.0.2';
const up = (area: string, address = '10.0.0.1') => ({ area, state: 'point-to-point' as const, address });
const down = (area: string) => ({ area, state: 'down' as const, address: '10.0.0.1' });

describe('ospf.b-flag: isAreaBorder (D7)', () => {
  it('an up, addressed area-0 interface and an up, addressed interface in another area', () => {
    expect(isAreaBorder([])).toBe(false);
    expect(isAreaBorder([up(A0), up(A1)])).toBe(true);
    expect(isAreaBorder([up(A1), up(A0, '10.0.1.1'), up(A2)])).toBe(true);
    expect(isAreaBorder([up(A0)])).toBe(false);
    expect(isAreaBorder([up(A1), up(A2)])).toBe(false);
    expect(isAreaBorder([down(A0), up(A1)])).toBe(false);
    expect(isAreaBorder([up(A0), down(A1)])).toBe(false);
    expect(isAreaBorder([{ area: A0, state: 'waiting', address: undefined }, up(A1)])).toBe(false);
    expect(isAreaBorder([{ area: A0, state: 'loopback', address: '2.2.2.2' }, up(A1)])).toBe(true);
  });
});

const selfRouterLsas = (sim: Simulation, d: DeviceId): [string, boolean | undefined][] =>
  lsdbRows(sim, d).filter((r) => r.type === 1 && r.self && r.maxAge !== true).map((r) => [r.scope, r.flags?.b] as [string, boolean | undefined]).sort();
const liveSummaryKeys = (sim: Simulation, d: DeviceId): string[] => lsdbRows(sim, d).filter((r) => (r.type === 3 || r.type === 4) && r.maxAge !== true).map((r) => r.key).sort();

/** One router with Gi0/0 in `areaA` and Gi0/1 in `areaB`, a PC on each (the interfaces come up without a neighbour). */
function twoAreaRouter(areaA: string, areaB: string, gi1Up = true): Simulation {
  const sim = ospfWorld(43);
  addRouter(sim, 'r2', 'R2', [
    iface(GI0, '10.0.1.1', '255.255.255.0'),
    iface(GI1, '10.0.2.1', '255.255.255.0', [], gi1Up),
    ['router ospf 1', ' router-id 2.2.2.2', ` network 10.0.1.0 0.0.0.255 area ${areaA}`, ` network 10.0.2.0 0.0.0.255 area ${areaB}`],
  ]);
  for (const [pc, net, port] of [['pc1', '10.0.1', GI0], ['pc2', '10.0.2', GI1]] as const) {
    sim.addDevice({ id: pc, type: 'pc.nfpc', name: pc.toUpperCase(), startupConfig: ['hostname ' + pc.toUpperCase(), '!', 'interface GigabitEthernet0', ` ip address ${net}.10 255.255.255.0`, '!', `ip default-gateway ${net}.1`, '!', 'end', ''].join('\n') });
    sim.addLink({ a: { device: pc, port: 'GigabitEthernet0' }, b: { device: 'r2', port } });
  }
  sim.runFor(120 * SEC);
  return sim;
}

/** The `ospf-lsdb` writes of R2's own area-`scope` router-LSA since cursor: (time from `from`, B). */
function routerLsaWrites(evs: readonly TraceEvent[], scope: string, from: SimTime): [number, boolean | undefined][] {
  return tableEvents(evs, 'r2', 'ospf-lsdb')
    .filter((e) => e.kind === 'tableWrite' && e.row.key === `${scope}|1|2.2.2.2|2.2.2.2`)
    .map((e) => [(e.t - from) / SEC, (e.row.flags as OspfLsaRow['flags'])?.b]);
}

describe('ospf.b-flag: the router-LSA on staged.world', () => {
  it('area 1 + area 0, both up: B in both router-LSAs, and the connected networks summarised into the other area', () => {
    const sim = twoAreaRouter(A1, A0);
    expect(selfRouterLsas(sim, 'r2')).toEqual([[A0, true], [A1, true]]);
    expect(liveSummaryKeys(sim, 'r2')).toEqual(['0.0.0.0|3|10.0.1.0|2.2.2.2', '0.0.0.1|3|10.0.2.0|2.2.2.2']);
  });

  it('the area-0 interface goes down: the area-1 router-LSA loses B at T and the summaries are flushed at the next SPF; it comes back up: B returns', () => {
    const sim = twoAreaRouter(A1, A0);
    const T = sim.now;
    let c = cursor(sim);
    adminPort(sim, 'r2', GI1, false);
    sim.runToIdle();
    let evs = eventsSince(sim, c);
    expect(routerLsaWrites(evs, A1, T)).toEqual([[0, false]]);
    expect(selfRouterLsas(sim, 'r2')).toEqual([[A0, false], [A1, false]]);
    expect(liveSummaryKeys(sim, 'r2')).toEqual([]);
    const flushed = tableEvents(evs, 'r2', 'ospf-lsdb').filter((e) => e.kind === 'tableWrite' && e.row.type === 3 && e.row.maxAge === true);
    expect(flushed.map((e) => [(e.t - T) / SEC, e.key]).sort()).toEqual([[5, '0.0.0.0|3|10.0.1.0|2.2.2.2'], [5, '0.0.0.1|3|10.0.2.0|2.2.2.2']]);
    c = cursor(sim);
    adminPort(sim, 'r2', GI1, true);
    sim.runToIdle();
    evs = eventsSince(sim, c);
    const T2 = portUpAt(evs, 'r2', GI1)!;
    expect(routerLsaWrites(evs, A1, T2).map(([, b]) => b)).toEqual([true]);
    expect(selfRouterLsas(sim, 'r2')).toEqual([[A0, true], [A1, true]]);
    expect(liveSummaryKeys(sim, 'r2')).toEqual(['0.0.0.0|3|10.0.1.0|2.2.2.2', '0.0.0.1|3|10.0.2.0|2.2.2.2']);
  });

  it('two non-backbone areas, or an area-0 interface that is administratively down: no B, no summaries (P3a set B on both)', () => {
    const twoNonBackbone = twoAreaRouter(A1, A2);
    expect(selfRouterLsas(twoNonBackbone, 'r2')).toEqual([[A1, false], [A2, false]]);
    expect(liveSummaryKeys(twoNonBackbone, 'r2')).toEqual([]);
    const area0Shut = twoAreaRouter(A1, A0, false);
    expect(selfRouterLsas(area0Shut, 'r2')).toEqual([[A1, false]]);
    expect(liveSummaryKeys(area0Shut, 'r2')).toEqual([]);
  });
});

/** A router-LSA whose B bit differs between the P3a rule (configured interfaces in more than one area) and the D7 rule. */
interface Flip {
  world: string;
  when: 'boot' | 'solved';
  device: string;
  area: string;
  p3a: boolean;
  d7: boolean;
}

function scanB(sim: Simulation, world: string, when: Flip['when'], flips: Flip[], abrs: string[]): void {
  for (const d of sim.devices()) {
    const ifs = d.tables.get<OspfInterfaceRow>('ospf-interfaces')?.rows() ?? [];
    const areas = [...new Set(ifs.map((i) => i.area))];
    const p3a = areas.length > 1;
    for (const r of d.tables.get<OspfLsaRow>('ospf-lsdb')?.rows() ?? []) {
      if (r.type !== 1 || !r.self || r.maxAge === true) continue;
      const d7 = r.flags?.b === true;
      if (d7) abrs.push(`${world} ${when} ${d.spec.name} area ${r.scope}`);
      if (d7 !== p3a) flips.push({ world, when, device: d.spec.name, area: r.scope, p3a, d7 });
    }
  }
}

describe('ospf.b-flag: the scan of every P3 golden world', () => {
  it('no router of any P3 golden world flips its B bit under the D7 rule; lab 07\'s R2 keeps B in both areas and summarises in the unsolved world', () => {
    const flips: Flip[] = [];
    const abrs: string[] = [];
    let lab07Checked = false;
    for (const w of p3Worlds()) {
      const sim = w.build();
      sim.runFor(60 * SEC);
      scanB(sim, w.name, 'boot', flips, abrs);
      if (w.name === 'ccna3-troubleshoot-ospf') {
        const r2 = sim.devices().find((d) => d.spec.name === 'R2')!;
        const own = (r2.tables.get<OspfLsaRow>('ospf-lsdb')?.rows() ?? []).filter((r) => r.self && r.maxAge !== true);
        expect(own.filter((r) => r.type === 1).map((r) => [r.scope, r.flags?.b]).sort()).toEqual([[A0, true], [A1, true]]);
        // §9.2 W2b item 19: the unsolved world's R2 is an ABR and originates summaries (lab 07's digest entries move, §9.5)
        // R3 has a duplicate router ID in the unsolved lab, so its LAN cannot be learned or summarised by R2.
        expect(own.filter((r) => r.type === 3).map((r) => r.key).sort()).toEqual(['0.0.0.0|3|10.0.12.0|2.2.2.2', '0.0.0.1|3|10.0.23.0|2.2.2.2']);
        lab07Checked = true;
      }
      for (const [name, lines] of Object.entries(w.setup)) {
        const id = sim.devices().find((d) => d.spec.name === name)?.id;
        if (id !== undefined) sim.configure(id, lines);
      }
      sim.runFor(30 * SEC);
      scanB(sim, w.name, 'solved', flips, abrs);
    }
    expect(lab07Checked).toBe(true);
    // the only ABR in the golden: lab 07's R2 before its solution
    expect(abrs).toEqual(['ccna3-troubleshoot-ospf boot R2 area 0.0.0.0', 'ccna3-troubleshoot-ospf boot R2 area 0.0.0.1']);
    expect(flips, `B-bit flips under D7: ${JSON.stringify(flips)}`).toEqual([]);
  }, 600_000);
});
