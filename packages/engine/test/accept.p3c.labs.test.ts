/** P3c W5b: the nine new/expanded lab documents and the real learner workflow. */
import { describe, expect, it } from 'vitest';
import { evaluateLab } from '../src/sim/lab-checks.js';
import { CCNA3_LABS } from '../src/sim/scenarios.js';
import { measurementFingerprint } from './lab-measurement.fixtures.js';
import { P3C_LABS, P3C_LAB_NAMES, p3cLabWorld } from './p3c-labs.world.js';
import { solve } from './sim.grade.harness.js';

describe('P3c course labs', () => {
  it('ships all 26 labs and inserts the nine affected documents in lesson order', () => {
    expect(CCNA3_LABS).toHaveLength(26);
    expect(CCNA3_LABS.filter((lab) => P3C_LABS.includes(lab)).map((lab) => lab.name)).toEqual(P3C_LAB_NAMES);
    expect(P3C_LABS.map((lab) => lab.version)).toEqual([2, 2, 1, 1, 2, 2, 1, 1, 1]);
  });
  for (const lab of P3C_LABS) {
    it(`${lab.name}: every task fails initially and passes after the complete learner workflow, read-only`, () => {
      const sim = p3cLabWorld(lab);
      const untouched = measurementFingerprint(sim);
      const initial = evaluateLab(sim, lab);
      expect(initial.score).toBe(0);
      expect(initial.results.map((result) => [result.task, result.pass])).toEqual(lab.tasks!.map((task) => [task.id, false]));
      expect(measurementFingerprint(sim)).toBe(untouched);
      solve(sim, lab);
      const completed = measurementFingerprint(sim);
      const graded = evaluateLab(sim, lab);
      expect(graded.results.filter((result) => !result.pass)).toEqual([]);
      expect(graded.score).toBe(100);
      expect(evaluateLab(sim, lab)).toEqual(graded);
      expect(measurementFingerprint(sim)).toBe(completed);
    }, 120_000);
  }
});
