import { describe, expect, it } from 'vitest';
import type { OspfLsaRow, OspfNeighborRow, Ospf6NeighborRow, Route6Row } from '../src/contracts/tables.js';
import { SEC } from '../src/contracts/time.js';
import type { TraceEvent } from '../src/contracts/trace.js';
import { createOspfv3 } from '../src/protocols/ospfv3.js';
import { OSPF_SPF_HOLD_NS } from '../src/protocols/ospf.js';
import { OSPF_HELLO_S_DEFAULT } from '../src/protocols/ospf/config.js';
import { LAB_CLONE_BOOT_EVENTS } from '../src/sim/lab-checks/core.js';
import { createStagedSimulation } from './staged.world.js';
import { GI0, GI1, SE0, startup } from './ospf.harness.js';

const COUNT = 50, SE1 = 'Serial0/0/1';
type Edge = { a: number; b: number; pa: string; pb: string; area: number; net: string; serial?: true };
const area = (n: number) => n < 17 ? 1 : n < 34 ? 0 : 2;
const edges: Edge[] = [
  ...Array.from({ length: COUNT - 1 }, (_, i) => ({ a: i + 1, b: i + 2, pa: GI0, pb: GI1, area: area(i + 1), net: `1.${i + 1}` })),
  { a: 1, b: 17, pa: SE0, pb: SE0, area: 1, net: '2.1', serial: true },
  { a: 17, b: 34, pa: SE1, pb: SE0, area: 0, net: '2.2', serial: true },
  { a: 34, b: 50, pa: SE1, pb: SE0, area: 2, net: '2.3', serial: true },
];

function scale(dual: boolean) {
  const sim = createStagedSimulation({ stage: 'P3c', seed: 508, traceCapacity: 10000, factories: { ospfv3: createOspfv3 } });
  const events: TraceEvent[] = []; sim.onTrace((e) => events.push(e));
  for (let n = 1; n <= COUNT; n++) {
    const own = edges.filter((e) => e.a === n || e.b === n), localArea = n <= 16 ? 1 : n >= 35 ? 2 : 0;
    sim.addDevice({ id: `r${n}`, name: `R${n}`, type: 'router.nf2911', startupConfig: startup([
      [`hostname R${n}`], ...(dual ? [['ipv6 unicast-routing']] : []),
      ['interface Loopback0', ` ip address 10.255.0.${n} 255.255.255.255`, ...(dual ? [` ipv6 address 2001:db8:ffff::${n}/128`, ` ipv6 ospf 1 area ${localArea}`] : [])],
      ...own.map((e) => [`interface ${e.a === n ? e.pa : e.pb}`, ` ip address 10.${e.net}.${e.a === n ? 1 : 2} 255.255.255.252`,
        ' ip ospf network point-to-point', ...(dual ? [` ipv6 address 2001:db8:${e.net.replace('.', ':')}::${e.a === n ? 1 : 2}/64`, ` ipv6 ospf 1 area ${e.area}`, ' ipv6 ospf network point-to-point'] : []),
        ...(e.serial && e.a === n ? [' clock rate 64000'] : []), ' no shutdown']),
      ...(n === 25 ? [['interface Loopback99', ' ip address 192.0.2.1 255.255.255.0'], ['ip route 0.0.0.0 0.0.0.0 192.0.2.2']] : []),
      ['router ospf 1', ` router-id ${n}.${n}.${n}.${n}`, ' passive-interface Loopback0', ` network 10.255.0.${n} 0.0.0.0 area ${localArea}`,
        ...own.map((e) => ` network 10.${e.net}.0 0.0.0.3 area ${e.area}`), ...(n === 25 ? [' default-information originate'] : [])],
      ...(dual ? [['ipv6 router ospf 1', ` router-id ${n}.${n}.${n}.${n}`, ' passive-interface Loopback0']] : []),
    ]) });
  }
  for (const [i, e] of edges.entries()) sim.addLink({ id: `e${i}`, a: { device: `r${e.a}`, port: e.pa }, b: { device: `r${e.b}`, port: e.pb }, ...(e.serial ? { media: 'serial-dce' as const, dceEnd: 'a' as const } : {}) });
  return { sim, events };
}

describe('50 routers in three areas, two ABRs and an ASBR', () => {
  it.each([false, true])('converges, remains quiet and obeys the SPF throttle (dual stack %s)', (dual) => {
    const { sim, events } = scale(dual);
    const boot = sim.runToIdle(LAB_CLONE_BOOT_EVENTS);
    expect(boot.stopped).toBeUndefined();
    for (let n = 1; n <= COUNT; n++) {
      const router = sim.device(`r${n}`)!;
      expect(router.tables.get<OspfNeighborRow>('ospf-neighbors')!.rows().every((r) => r.state === 'full')).toBe(true);
      expect(router.tables.rib.rows().filter((r) => r.source === 'O' && r.prefixLen === 32)).toHaveLength(COUNT - 1);
      expect(router.tables.rib.rows().some((r) => r.network === '0.0.0.0' && r.prefixLen === 0)).toBe(true);
      if (dual) {
        expect(router.tables.get<Ospf6NeighborRow>('ospf6-neighbors')!.rows().every((r) => r.state === 'full')).toBe(true);
        expect(router.tables.get<Route6Row>('rib6')!.rows().filter((r) => r.source === 'O' && r.prefixLen === 128)).toHaveLength(COUNT - 1);
      }
    }
    for (const n of [17, 34]) {
      const own = sim.device(`r${n}`)!.tables.get<OspfLsaRow>('ospf-lsdb')!.rows().filter((r) => r.type === 1 && r.advRouter === `${n}.${n}.${n}.${n}`);
      expect(own).toHaveLength(2);
      expect(own.every((r) => r.flags?.b)).toBe(true);
    }
    const helloBudget = edges.length * 2 * (60 / OSPF_HELLO_S_DEFAULT) * (dual ? 2 : 1) * 12;
    expect(events.filter((e) => e.kind === 'drop' && e.detail === 'action-budget')).toEqual([]);
    events.length = 0;
    expect(sim.runFor(60 * SEC).events).toBeLessThan(helloBudget);
    expect(events.filter((e) => e.kind === 'tableWrite' && (e.table === 'rib' || e.table === 'rib6'))).toEqual([]);
    expect(events.filter((e) => e.kind === 'drop' && e.detail === 'action-budget')).toEqual([]);
    events.length = 0;
    sim.removeLink('e4'); sim.runFor(90 * SEC);
    for (let n = 1; n <= COUNT; n++) for (const process of dual ? ['ospf', 'ospfv3'] : ['ospf']) {
      const runs = events.flatMap((e) => e.kind === 'debug' && e.event.device === `r${n}` && e.event.process === process && e.event.message.startsWith('SPF run ') ? [e.t] : []);
      expect(runs.length).toBeLessThanOrEqual(1 + Math.ceil(90 * SEC / OSPF_SPF_HOLD_NS));
      for (let i = 1; i < runs.length; i++) expect(runs[i]! - runs[i - 1]!).toBeGreaterThanOrEqual(OSPF_SPF_HOLD_NS);
    }
    expect(events.filter((e) => e.kind === 'drop' && e.detail === 'action-budget')).toEqual([]);
  }, 180_000);
});
