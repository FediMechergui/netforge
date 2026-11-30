import { describe, expect, it } from 'vitest';
import { COURSES } from '../src/curriculum/index.js';
import { ENARSI_OBJECTIVES } from '../src/curriculum/enarsi/objectives.js';
import type { ScenarioInfo } from '../src/contracts/scenario.js';
import type { EigrpNeighborRow } from '../src/contracts/tables.js';
import { EIGRP_OPCODE } from '../src/pdu/codecs/eigrp.js';
import { evaluateLab } from '../src/sim/lab-checks.js';
import { enarsiEigrpStub } from '../src/sim/scenarios/enarsi.js';
import { createSimulation } from '../src/sim/simulation.js';
import { eigrpAcceptWorld, eigrpCreated, eigrpFields, R1, R2, R3, R4, LAN, topologyRow } from './accept.p3.eigrp.world.js';

const bootAndSettle = (lab: ScenarioInfo) => {
  const sim = createSimulation({ seed: lab.seed ?? 1 });
  sim.loadTopology({ ...lab.build(), lab: { name: lab.name, version: lab.version ?? 1 } });
  sim.runToIdle();
  return sim;
};

function applySolution(sim: ReturnType<typeof bootAndSettle>, lab: ScenarioInfo): void {
  for (const [name, lines] of Object.entries(lab.solution ?? {})) {
    const deviceId = sim.devices().find((device) => device.spec.name === name)?.id;
    expect(deviceId, `${lab.name} has ${name}`).toBeDefined();
    const result = sim.configure(deviceId!, lines);
    expect(result.lines.filter((line) => !line.ok).map((line) => `${line.line}: ${line.error?.message ?? line.output}`), `${lab.name}/${name}`).toEqual([]);
  }
  sim.runToIdle();
}

describe('P5 ENARSI EIGRP stub', () => {
  it('registers the lesson, graded lab and task-mapped objectives', () => {
    const course = COURSES.find((item) => item.id === 'enarsi');
    expect(course?.status).toBe('in-progress');
    expect(course?.modules.flatMap((module) => module.lessons).find((lesson) => lesson.id === 'enarsi-eigrp-stub'))
      .toMatchObject({ lab: enarsiEigrpStub.name, theory: expect.stringContaining('query-scope') });
    expect(ENARSI_OBJECTIVES.filter((objective) => objective.lesson === 'enarsi-eigrp-stub').map((objective) => [objective.task, objective.lab])).toEqual([
      ['stub-advertisements', enarsiEigrpStub.name],
      ['peer-status', enarsiEigrpStub.name],
      ['query-boundary', enarsiEigrpStub.name],
    ]);
  });

  it('grades the unsolved and solved branch topology, including route withdrawal after the core link fails', () => {
    const unsolved = bootAndSettle(enarsiEigrpStub);
    expect(evaluateLab(unsolved, enarsiEigrpStub).score).toBeLessThan(100);

    const solved = bootAndSettle(enarsiEigrpStub);
    applySolution(solved, enarsiEigrpStub);
    const status = evaluateLab(solved, enarsiEigrpStub);
    expect(status, JSON.stringify(status.results)).toMatchObject({ score: 100, total: 100 });
  }, 120_000);

  it('marks the peer stub in hellos, advertises only local networks, and sends no query to it on core-route loss', () => {
    const world = eigrpAcceptWorld({
      stage: 'P4',
      process: {
        [R1]: ['router eigrp 100', 'network 10.0.0.0'],
        [R2]: ['router eigrp 100', 'network 10.0.0.0'],
        [R3]: ['router eigrp 100', 'network 10.0.0.0', 'eigrp stub'],
        [R4]: ['router eigrp 100', 'network 10.0.0.0'],
      },
    });
    world.sim.runToIdle();

    const r3Peer = world.sim.device(R1)!.tables.get<EigrpNeighborRow>('eigrp-neighbors')!.rows()
      .find((row) => row.address === '10.0.13.3');
    expect(r3Peer).toMatchObject({ stub: true });
    const neighbors = world.sim.snapshot().devices.find(device => device.id === R1)?.tables.extra?.find(table => table.name === 'eigrp-neighbors');
    expect(neighbors?.columns.find(column => column.key === 'stub')).toMatchObject({ format: 'bool' });
    const r3Hello = eigrpCreated(world.sim.trace(0).events, R3)
      .find((created) => eigrpFields(world.sim, created).opcode === EIGRP_OPCODE.hello && eigrpFields(world.sim, created).stubFlags !== undefined);
    expect(r3Hello).toBeDefined();
    expect(eigrpFields(world.sim, r3Hello!)['stubFlags']).toBe(13);
    expect(topologyRow(world.sim, R1, LAN)?.successors.map((path) => path.nextHop)).toEqual(['10.0.12.2']);

    const cursor = world.sim.trace(0).next;
    world.sim.injectFault(world.sim.now + 1_000_000_000, { id: 'stub-core-cut', kind: 'cable-cut', target: { link: world.links.r1r2 } });
    world.sim.runToIdle();
    const events = world.sim.trace(cursor).events;
    const queries = eigrpCreated(events, R1).filter((created) => eigrpFields(world.sim, created).opcode === EIGRP_OPCODE.query);
    expect(queries).toEqual([]);
    expect(topologyRow(world.sim, R1, LAN)).toBeUndefined();
    expect(world.sim.device(R1)!.tables.rib.get('10.4.0.0/24')).toBeUndefined();
  }, 120_000);
});
