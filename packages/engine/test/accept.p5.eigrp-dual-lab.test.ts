import { describe, expect, it } from 'vitest';
import { MS } from '../src/contracts/time.js';
import { courseById, ENARSI_OBJECTIVES } from '../src/curriculum/index.js';
import { evaluateLab } from '../src/sim/lab-checks.js';
import { enarsiEigrpDual as lab } from '../src/sim/scenarios/enarsi.js';
import { createSimulation } from '../src/sim/simulation.js';

describe('ENARSI DUAL recovery exercise', () => {
  it('teaches and grades every registered objective', () => {
    const lessons = courseById('enarsi')!.modules.flatMap(module => module.lessons);
    expect(lessons.find(lesson => lesson.lab === lab.name)?.theory).toContain('strictly smaller');
    expect(ENARSI_OBJECTIVES.filter(objective => objective.lesson === lab.name).map(objective => objective.task))
      .toEqual(lab.tasks!.map(task => task.id));
  });

  it('distinguishes adjacency repair from a metric repair and observes both DUAL transitions', () => {
    const sim = createSimulation({ seed: lab.seed!, traceCapacity: 10_000 });
    sim.loadTopology({ ...lab.build(), lab: { name: lab.name, version: 1 } });
    sim.runToIdle();
    const grade = () => evaluateLab(sim, lab);
    expect(grade().score).toBe(0);
    const configure = (lines: readonly string[]) => {
      expect(sim.configure('r3', lines).lines.filter(result => !result.ok)).toEqual([]);
      sim.runToIdle();
    };
    configure(['router eigrp 100', 'no passive-interface GigabitEthernet0/0', 'exit']);
    expect(grade()).toMatchObject({ score: 25, total: 100 });
    configure(['interface GigabitEthernet0/1', 'delay 19', 'exit']);
    expect(grade().score).toBe(25);
    configure(lab.solution!.R3!);
    const solved = grade();
    expect(solved, JSON.stringify(solved.results)).toMatchObject({ score: 100, total: 100 });
    expect(sim.link('l_r1_r2')?.downReason).toBeUndefined();

    const session = sim.cli.open('r1', 'console');
    for (const line of ['enable', 'debug eigrp fsm', 'configure terminal', 'interface GigabitEthernet0/0']) {
      expect(sim.cli.exec(session, line).output).not.toMatch(/^%/m);
    }
    const cursor = sim.trace(0).next;
    const at = sim.now;
    sim.cli.exec(session, 'shutdown');
    sim.runFor(500 * MS);
    const changes = sim.trace(cursor).events.flatMap(event =>
      event.kind === 'debug' && event.event.device === 'r1' && event.event.fsm?.machine === 'eigrp-route'
        ? [{ ...event.event.fsm, elapsed: event.t - at }] : []);
    expect(changes.filter(change => change.subject === '10.4.0.0/24')).toMatchObject([
      { from: 'passive', to: 'passive', cause: 'feasible successor promoted', elapsed: 0 },
    ]);
    const transit = changes.filter(change => change.subject === '10.0.24.0/24');
    expect(transit.map(({ from, to }) => [from, to])).toEqual([['passive', 'active'], ['active', 'passive']]);
    expect(transit[1]!.elapsed).toBeGreaterThan(0);
    expect(transit[1]!.elapsed).toBeLessThan(500 * MS);
  });
});
