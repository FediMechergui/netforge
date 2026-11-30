import { describe, expect, it } from 'vitest';
import { configTextLinesOf } from '../src/cli/config-text.js';
import { COURSES } from '../src/curriculum/index.js';
import { ENARSI_OBJECTIVES } from '../src/curriculum/enarsi/objectives.js';
import type { ScenarioInfo } from '../src/contracts/scenario.js';
import { SEC } from '../src/contracts/time.js';
import { evaluateLab } from '../src/sim/lab-checks.js';
import { enarsiEigrpSummary } from '../src/sim/scenarios/enarsi.js';
import { createSimulation } from '../src/sim/simulation.js';

const bootAndSettle = (lab: ScenarioInfo) => {
  const sim = createSimulation({ seed: lab.seed ?? 1 });
  sim.loadTopology({ ...lab.build(), lab: { name: lab.name, version: lab.version ?? 1 } });
  sim.runToIdle();
  return sim;
};

function applySolution(sim: ReturnType<typeof bootAndSettle>, lab: ScenarioInfo, badMask = false): void {
  for (const [name, original] of Object.entries(lab.solution ?? {})) {
    const lines = badMask && name === 'R4'
      ? original.map((line) => line.replaceAll('255.255.252.0', '255.255.255.0'))
      : original;
    const deviceId = sim.devices().find((device) => device.spec.name === name)?.id;
    expect(deviceId, `${lab.name} has ${name}`).toBeDefined();
    const result = sim.configure(deviceId!, lines);
    expect(result.lines.filter((line) => !line.ok).map((line) => `${line.line}: ${line.error?.message ?? line.output}`), `${lab.name}/${name}`).toEqual([]);
  }
  sim.runToIdle();
}

function settleRouteUpdates(sim: ReturnType<typeof bootAndSettle>): void {
  const stats = sim.runFor(2 * SEC, { maxEvents: 10_000 });
  if (stats.stopped === 'maxEvents') throw new Error(`summary route update did not settle after ${stats.events} events`);
}

describe('P5 ENARSI EIGRP summarization', () => {
  it('registers the lesson, graded lab, and objectives for each task', () => {
    const course = COURSES.find((item) => item.id === 'enarsi');
    expect(course?.status).toBe('in-progress');
    expect(course?.modules.flatMap((module) => module.lessons).find((lesson) => lesson.id === 'enarsi-eigrp-summary'))
      .toMatchObject({ lab: enarsiEigrpSummary.name, theory: expect.stringContaining('Longest-prefix forwarding') });
    expect(ENARSI_OBJECTIVES.filter((objective) => objective.lesson === 'enarsi-eigrp-summary').map((objective) => [objective.task, objective.lab])).toEqual([
      ['summarize-both-uplinks', enarsiEigrpSummary.name],
      ['summary-advertisement', enarsiEigrpSummary.name],
      ['discard-and-connected-routes', enarsiEigrpSummary.name],
    ]);
  });

  it('grades an unsolved world, the full solution, and a plausible too-narrow summary', () => {
    const unsolved = bootAndSettle(enarsiEigrpSummary);
    expect(evaluateLab(unsolved, enarsiEigrpSummary).score).toBeLessThan(100);

    const solved = bootAndSettle(enarsiEigrpSummary);
    applySolution(solved, enarsiEigrpSummary);
    const solvedStatus = evaluateLab(solved, enarsiEigrpSummary);
    expect(solvedStatus, JSON.stringify(solvedStatus.results)).toMatchObject({ score: 100, total: 100 });

    const tooNarrow = bootAndSettle(enarsiEigrpSummary);
    applySolution(tooNarrow, enarsiEigrpSummary, true);
    const narrowStatus = evaluateLab(tooNarrow, enarsiEigrpSummary);
    expect(narrowStatus.score).toBeLessThan(100);
    expect(narrowStatus.results.find((result) => result.task === 'summary-advertisement')?.pass).toBe(false);
    expect(narrowStatus.results.find((result) => result.task === 'discard-and-connected-routes')?.pass).toBe(false);
  }, 120_000);

  it('installs the local discard route, prefers both component LANs, and withdraws the summary when removed', () => {
    const sim = bootAndSettle(enarsiEigrpSummary);
    applySolution(sim, enarsiEigrpSummary);
    const r1 = sim.devices().find((device) => device.spec.name === 'R1')!;
    const r4 = sim.devices().find((device) => device.spec.name === 'R4')!;
    expect(r1.tables.rib.get('10.4.0.0/22')).toMatchObject({ source: 'EIGRP', ad: 90 });
    expect(r1.tables.rib.get('10.4.0.0/24')).toBeUndefined();
    expect(r1.tables.rib.get('10.4.1.0/24')).toBeUndefined();
    expect(r4.tables.rib.get('10.4.0.0/22')).toMatchObject({ source: 'EIGRP', ad: 5, discard: true });
    expect(r4.tables.rib.get('10.4.0.0/24')).toMatchObject({ source: 'C' });
    expect(r4.tables.rib.get('10.4.1.0/24')).toMatchObject({ source: 'C' });

    const removed = sim.configure(r4.id, [
      'interface GigabitEthernet0/0/0', 'no ip summary-address eigrp 100 10.4.0.0 255.255.252.0', 'exit',
      'interface GigabitEthernet0/0/1', 'no ip summary-address eigrp 100 10.4.0.0 255.255.252.0', 'exit',
    ]);
    expect(removed.lines.filter((line) => !line.ok).map((line) => line.error?.message)).toEqual([]);
    expect(configTextLinesOf(r4.running.root).filter((line) => line.tokens[0] === 'ip' && line.tokens[1] === 'summary-address')).toEqual([]);
    settleRouteUpdates(sim);
    expect(r1.tables.rib.get('10.4.0.0/22')).toBeUndefined();
    expect(r1.tables.rib.get('10.4.0.0/24')).toMatchObject({ source: 'EIGRP' });
    expect(r1.tables.rib.get('10.4.1.0/24')).toMatchObject({ source: 'EIGRP' });
    expect(r4.tables.rib.get('10.4.0.0/22')).toBeUndefined();

    const cursor = sim.trace(0).next;
    const restored = sim.configure(r4.id, [
      'interface GigabitEthernet0/0/0', 'ip summary-address eigrp 100 10.4.0.0 255.255.252.0', 'exit',
      'interface GigabitEthernet0/0/1', 'ip summary-address eigrp 100 10.4.0.0 255.255.252.0', 'exit',
    ]);
    expect(restored.lines.filter((line) => !line.ok).map((line) => line.error?.message)).toEqual([]);
    settleRouteUpdates(sim);
    expect(r4.tables.rib.get('10.4.0.0/22')).toMatchObject({ discard: true });
    expect(r1.tables.rib.get('10.4.0.0/22')).toMatchObject({ source: 'EIGRP' });
    const componentReplies = sim.trace(cursor).events.flatMap((event) => {
      if (event.kind !== 'pduCreated' || event.device !== r4.id || event.process !== 'eigrp') return [];
      const fields = sim.pdu(event.pdu.id)?.layer('eigrp')?.fields;
      return fields?.opcode === 4 && typeof fields.routes === 'string'
        && fields.routes.includes('10.4.0.0/24,inf') && fields.routes.includes('10.4.1.0/24,inf') ? [fields.routes] : [];
    });
    expect(componentReplies.length).toBeGreaterThan(0);

    const noComponents = sim.configure(r4.id, [
      'interface GigabitEthernet0/1/0', 'shutdown', 'exit',
      'interface GigabitEthernet0/1/1', 'shutdown', 'exit',
    ]);
    expect(noComponents.lines.filter((line) => !line.ok).map((line) => line.error?.message)).toEqual([]);
    settleRouteUpdates(sim);
    expect(r4.tables.rib.get('10.4.0.0/22')).toBeUndefined();
    expect(r1.tables.rib.get('10.4.0.0/22')).toBeUndefined();
  }, 120_000);
});
