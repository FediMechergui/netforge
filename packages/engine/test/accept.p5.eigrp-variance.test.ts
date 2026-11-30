import { describe, expect, it } from 'vitest';
import { COURSES } from '../src/curriculum/index.js';
import { ENARSI_OBJECTIVES } from '../src/curriculum/enarsi/objectives.js';
import { type ScenarioInfo } from '../src/contracts/scenario.js';
import { evaluateLab } from '../src/sim/lab-checks.js';
import { enarsiEigrpVariance } from '../src/sim/scenarios/enarsi.js';
import { createSimulation } from '../src/sim/simulation.js';
import { eigrpAcceptWorld, R1, LAN, ribRow, topologyRow, typed } from './accept.p3.eigrp.world.js';

const bootAndSettle = (lab: ScenarioInfo) => {
  const sim = createSimulation({ seed: lab.seed ?? 1 });
  sim.loadTopology({ ...lab.build(), lab: { name: lab.name, version: lab.version ?? 1 } });
  sim.runToIdle();
  return sim;
};

function applySolution(sim: ReturnType<typeof bootAndSettle>, lab: ScenarioInfo, variance = 9): void {
  for (const [name, original] of Object.entries(lab.solution ?? {})) {
    const lines = name === 'R1' ? original.map((line) => line === 'variance 9' ? `variance ${variance}` : line) : original;
    const deviceId = sim.devices().find((device) => device.spec.name === name)?.id;
    expect(deviceId, `${lab.name} has ${name}`).toBeDefined();
    const result = sim.configure(deviceId!, lines);
    expect(result.lines.filter((line) => !line.ok).map((line) => `${line.line}: ${line.error?.message ?? line.output}`), `${lab.name}/${name}`).toEqual([]);
  }
  sim.runToIdle();
}

describe('P5 ENARSI EIGRP variance', () => {
  it('registers an original lesson and task-mapped objectives for the CCNP course', () => {
    const course = COURSES.find((item) => item.id === 'enarsi');
    expect(course?.status).toBe('in-progress');
    const lesson = course?.modules.flatMap((module) => module.lessons).find((item) => item.id === 'enarsi-eigrp-variance');
    expect(lesson).toMatchObject({ lab: enarsiEigrpVariance.name, theory: expect.stringContaining('strictly lower') });
    expect(ENARSI_OBJECTIVES.filter((objective) => objective.lesson === 'enarsi-eigrp-variance').map((objective) => [objective.task, objective.lab, objective.lesson])).toEqual([
      ['path-metrics', enarsiEigrpVariance.name, 'enarsi-eigrp-variance'],
      ['variance-threshold', enarsiEigrpVariance.name, 'enarsi-eigrp-variance'],
      ['bounded-forwarding', enarsiEigrpVariance.name, 'enarsi-eigrp-variance'],
    ]);
  });

  it('grades the unsolved, solved and too-small-variance worlds', () => {
    const unsolved = bootAndSettle(enarsiEigrpVariance);
    expect(evaluateLab(unsolved, enarsiEigrpVariance).score).toBeLessThan(100);

    const solved = bootAndSettle(enarsiEigrpVariance);
    applySolution(solved, enarsiEigrpVariance);
    const solvedStatus = evaluateLab(solved, enarsiEigrpVariance);
    expect(solvedStatus, JSON.stringify(solvedStatus.results)).toMatchObject({ score: 100, total: 100 });
    expect(topologyRow(solved, R1, LAN)?.successors.map((path) => [path.nextHop, path.metric])).toEqual([
      ['10.0.12.2', 3328],
      ['10.0.13.3', 28672],
    ]);

    const tooSmall = bootAndSettle(enarsiEigrpVariance);
    applySolution(tooSmall, enarsiEigrpVariance, 8);
    const status = evaluateLab(tooSmall, enarsiEigrpVariance);
    expect(status.score).toBeLessThan(100);
    expect(status.results.find((result) => result.task === 'variance-threshold')?.pass).toBe(false);
    expect(ribRow(tooSmall, R1, LAN)?.paths).toBeUndefined();
  }, 120_000);

  it('applies the metric threshold dynamically and never bypasses feasibility', () => {
    const nine = eigrpAcceptWorld({
      stage: 'P4',
      process: { [R1]: ['router eigrp 100', 'network 10.0.0.0'] },
    });
    nine.sim.runToIdle();
    typed(nine.sim, R1, ['router eigrp 100', 'variance 9', 'exit']);
    nine.sim.runToIdle();
    expect(topologyRow(nine.sim, R1, LAN)?.successors.map((path) => path.nextHop)).toEqual(['10.0.12.2', '10.0.13.3']);
    expect(ribRow(nine.sim, R1, LAN)?.paths, JSON.stringify(ribRow(nine.sim, R1, LAN))).toHaveLength(2);

    const infeasible = eigrpAcceptWorld({
      stage: 'P4',
      variant: 'no-fs',
      process: { [R1]: ['router eigrp 100', 'network 10.0.0.0', 'variance 128'] },
    });
    infeasible.sim.runToIdle();
    expect(topologyRow(infeasible.sim, R1, LAN)?.successors.map((path) => path.nextHop)).toEqual(['10.0.12.2']);
    expect(ribRow(infeasible.sim, R1, LAN)?.paths).toBeUndefined();
  }, 120_000);
});
