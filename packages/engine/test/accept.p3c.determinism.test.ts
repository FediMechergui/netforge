/** P3c W5b: every affected lab runs three times with its authored seed, including interactive jobs. */
import { describe, expect, it } from 'vitest';
import { evaluateLab } from '../src/sim/lab-checks.js';
import { P3C_LABS, p3cLabWorld } from './p3c-labs.world.js';
import { solve } from './sim.grade.harness.js';

describe('P3c lab determinism', () => {
  for (const lab of P3C_LABS) {
    it(`${lab.name}: three complete solutions produce identical trace, snapshot, export and grade bytes`, () => {
      const run = () => {
        const sim = p3cLabWorld(lab);
        solve(sim, lab);
        expect(sim.runToIdle().stopped).toBeUndefined();
        const status = evaluateLab(sim, lab);
        expect(status.results.filter((result) => !result.pass)).toEqual([]);
        const trace = sim.trace(0);
        expect(trace.events.length).toBeGreaterThan(0);
        expect(trace.dropped).toBe(0);
        return JSON.stringify({ trace, snapshot: sim.snapshot(), topology: sim.exportTopology(), status });
      };
      const first = run();
      expect(run()).toBe(first);
      expect(run()).toBe(first);
    }, 180_000);
  }
});
