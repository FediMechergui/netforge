import { describe, expect, it } from 'vitest';
import { EIGRP_INFINITY } from '../src/contracts/pdu.js';
import type { ScenarioInfo } from '../src/contracts/scenario.js';
import type { EigrpTopologyRow } from '../src/contracts/tables.js';
import { courseById, ENARSI_OBJECTIVES } from '../src/curriculum/index.js';
import { decodeLayers, encodeLayers } from '../src/pdu/codecs/registry.js';
import { eigrpParseRoutes, eigrpRouteEntry } from '../src/protocols/eigrp.js';
import { eigrpConnectedVector, eigrpMetric, eigrpOffsetVector, eigrpUnreachableVector, eigrpVectorThrough } from '../src/protocols/eigrp/metric.js';
import { evaluateLab } from '../src/sim/lab-checks.js';
import { enarsiEigrpPolicy as policy, enarsiSuboptimal as repair } from '../src/sim/scenarios/enarsi.js';
import { createSimulation } from '../src/sim/simulation.js';

function start(lab: ScenarioInfo) {
  const sim = createSimulation({ seed: lab.seed! });
  sim.loadTopology({ ...lab.build(), lab: { name: lab.name, version: 1 } });
  sim.runToIdle();
  const configure = (id: string, ...lines: string[]) => {
    expect(sim.configure(id, lines).lines.filter(line => !line.ok)).toEqual([]);
    sim.runToIdle();
  };
  const topology = (prefix: string) => sim.device('r1')!.tables.get<EigrpTopologyRow>('eigrp-topology')!.get(prefix)!;
  const path = (prefix: string, hop: string) => {
    const row = topology(prefix);
    return [...row.successors, ...row.feasible, ...row.others].find(p => p.nextHop === hop);
  };
  const show = (id: string, line: string) => {
    const session = sim.cli.open(id, 'console');
    sim.cli.exec(session, 'enable');
    return sim.cli.exec(session, line).output;
  };
  return { sim, configure, topology, path, show, grade: () => evaluateLab(sim, lab) };
}

const branch = '10.4.0.0/22';
const app = '10.4.0.0/24';
const replication = '10.4.1.0/24';
const via2 = '10.0.12.2';
const via3 = '10.0.13.3';

describe('Classic EIGRP metric policy', () => {
  it('keeps sub-unit offsets across TLV encoding and handles carries, K3 and saturation', () => {
    const link = { bwKbps: 1_000_000, delayUs: 10 };
    const original = eigrpConnectedVector(link);
    const v = eigrpOffsetVector(original, 129);
    const routes = eigrpRouteEntry(app, v);
    const wire = (text: string) => encodeLayers([{ proto: 'eigrp', fields: { as: 100, opcode: 1, seq: 2, routes: text } }]);
    const bytes = wire(routes);
    const fields = decodeLayers(bytes, 'eigrp')[0]!.fields;
    expect(fields.checksumValid).toBe(true);
    expect(wire(String(fields.routes))).toEqual(bytes);
    const parsed = eigrpParseRoutes(String(fields.routes))[0]!.vector;
    expect(parsed).toEqual(v);
    expect(eigrpMetric(parsed)).toBe(2816 + 129);
    expect(eigrpMetric(parsed, [1, 0, 2, 0, 0])).toBe(2560 + 2 * 385);
    const carried = eigrpOffsetVector(eigrpVectorThrough(parsed, link), 127);
    expect(carried).toEqual({ ...original, hops: 1, delayUs: 30 });
    expect(eigrpRouteEntry(app, carried)).not.toContain('scaled:');
    expect(eigrpOffsetVector(original, 0)).toBe(original);
    expect(eigrpMetric(eigrpOffsetVector(original, EIGRP_INFINITY - 256))).toBe(EIGRP_INFINITY);
    expect(eigrpOffsetVector(eigrpUnreachableVector(), 20)).toEqual(eigrpUnreachableVector());
    for (const invalid of ['scaled:', 'scaled:-1', 'scaled:4294967295', 'scaled:2.1']) {
      const broken = routes.replace('scaled:385', invalid);
      expect(eigrpParseRoutes(broken)).toEqual([]);
      expect(() => wire(broken)).toThrow();
    }
  });

  it('keeps scope, direction and exact removal independent across replacements', () => {
    const { configure, show, sim } = start(policy);
    const router = (...lines: string[]) => configure('r1', 'router eigrp 100', ...lines, 'exit');
    router('offset-list 0 in 20', 'offset-list 0 in 20 gi0/1', 'offset-list 0 out 20 gi0/1');
    router('no offset-list 0 in 20');
    expect(show('r1', 'show running-config').match(/offset-list.+/g)).toEqual([
      'offset-list 0 in 20 GigabitEthernet0/1', 'offset-list 0 out 20 GigabitEthernet0/1',
    ]);
    router('offset-list EDGE in 12 gi0/1', 'no offset-list EDGE in 13 gi0/1', 'no offset-list 0 out 20 gi0/1');
    expect(show('r1', 'show running-config').match(/offset-list.+/g)).toEqual(['offset-list EDGE in 12 GigabitEthernet0/1']);
    expect(show('r1', 'show ip protocols')).toContain('Metric offset in +12 on GigabitEthernet0/1, ACL EDGE (undefined)');
    for (const bad of ['101 in 1', '0 both 5', '0 out -1', '0 in 2147483648', '0 in 1 gi0/9']) {
      expect(sim.configure('r1', ['router eigrp 100', 'offset-list ' + bad, 'exit']).lines[1]!.ok, bad).toBe(false);
    }
  });

  it('recomputes from raw reports when named and numbered selectors change, without stacking', () => {
    const { configure, path } = start(policy);
    const cost = (prefix: string) => path(prefix, via3)?.metric;
    configure('r1', 'router eigrp 100', 'offset-list 0 in 8', 'offset-list LAN in 17 gi0/1', 'exit');
    expect(cost(app)).toBe(28680);
    configure('r1', 'ip access-list standard LAN', 'deny host 10.4.1.0', 'permit any', 'exit');
    expect(cost(app)).toBe(28689);
    expect(cost(replication)).toBe(28680);
    configure('r1', 'access-list 11 permit host 10.4.0.0', 'router eigrp 100', 'offset-list 11 in 0 gi0/1', 'exit');
    expect(cost(app)).toBe(28672);
    expect(cost(replication)).toBe(28680);
    configure('r1', 'no access-list 11');
    expect(cost(app)).toBe(28680);
    configure('r1', 'router eigrp 100', 'no offset-list 0 in 8', 'exit');
    expect(cost(app)).toBe(28672);
  });

  it('refreshes a live summary across two hops on an ACL edit, and withdraws it even under policy', () => {
    const { configure, path, sim } = start(policy);
    configure('r4', ...policy.solution!.R4!, 'router eigrp 100', 'offset-list 11 out 7 gi0/0/1', 'exit');
    expect(path(branch, via3)).toMatchObject({ metric: 28672, rd: 3072 });
    configure('r4', 'access-list 11 permit host 10.4.0.0');
    expect(path(branch, via3)).toMatchObject({ metric: 28679, rd: 3079 });
    expect(path(branch, via2)).toMatchObject({ metric: 3328, rd: 3072 });
    configure('r4', 'no access-list 11');
    expect(path(branch, via3)).toMatchObject({ metric: 28672, rd: 3072 });
    configure('r4', 'access-list 11 permit any', 'interface gi0/1/0', 'shutdown', 'exit', 'interface gi0/1/1', 'shutdown', 'exit');
    expect(sim.device('r1')!.tables.rib.get(branch)).toBeUndefined();
  });
});

describe('ENARSI routing policy exercises', () => {
  for (const lab of [policy, repair]) {
    it('maps every ' + lab.name + ' task to the course and an objective', () => {
      const lessons = courseById('enarsi')!.modules.flatMap(module => module.lessons);
      expect(lessons.find(lesson => lesson.lab === lab.name)?.theory).toContain('show ip');
      expect(ENARSI_OBJECTIVES.filter(objective => objective.lesson === lab.name).map(objective => objective.task))
        .toEqual(lab.tasks!.map(task => task.id));
    });
  }

  it('rejects a blanket inbound penalty and an insufficient variance despite reachability', () => {
    const { configure, grade, topology } = start(policy);
    expect(grade().score).toBe(0);
    configure('r4', ...policy.solution!.R4!);
    configure('r1', ...policy.solution!.R1!.map(line => line.replace('permit host 10.4.0.0', 'permit any')));
    expect(grade().results.find(r => r.task === 'scope-offset')?.pass).toBe(false);
    configure('r1', 'no access-list 15', 'access-list 15 permit host 10.4.0.0', 'router eigrp 100', 'variance 8', 'exit');
    // Independent outage recovery still earns credit when load sharing is missing.
    expect(grade().score).toBe(75);
    expect(grade().results.find(r => r.task === 'unequal-summary')?.pass).toBe(false);
    configure('r1', 'router eigrp 100', 'offset-list 15 in 256 gi0/1', 'variance 128', 'exit');
    expect(topology(branch).others).toContainEqual(expect.objectContaining({ nextHop: via3, rd: 3328 }));
    expect(grade().score).toBeLessThan(100);
    configure('r1', 'router eigrp 100', 'offset-list 15 in 128 gi0/1', 'variance 9', 'exit');
    expect(grade()).toMatchObject({ score: 100, total: 100 });
  }, 60_000);

  it('requires complementary preferences and verifies both independently promoted paths', () => {
    const { configure, grade, sim } = start(repair);
    expect(grade().score).toBe(0);
    configure('r2', ...repair.solution!.R2!);
    configure('r3', 'router eigrp 100', 'offset-list 0 out 200 gi0/0', 'exit');
    // Both standbys can work even when the transit advertisement is wrong.
    expect(grade().score).toBe(65);
    expect(grade().results.find(r => r.task === 'replication')?.pass).toBe(false);
    configure('r3', ...repair.solution!.R3!);
    expect(grade()).toMatchObject({ score: 100, total: 100 });
    expect(sim.link('l_r1_r2')?.downReason).toBeUndefined();
    expect(sim.link('l_r1_r3')?.downReason).toBeUndefined();
  }, 60_000);
});
