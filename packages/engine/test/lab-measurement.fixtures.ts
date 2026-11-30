import type { LabAssertion, ScenarioInfo } from '../src/contracts/scenario.js';
import type { Simulation } from '../src/contracts/simulation.js';
import { evaluateLab } from '../src/sim/lab-checks.js';

export function measurementLab(sim: Simulation, assertions: readonly LabAssertion[]): ScenarioInfo {
  return { name: 'measurement', title: 'Measurement', description: 'Test measurement', category: 'ccna3-lab', build: () => sim.exportTopology(),
    tasks: [{ id: 'check', title: 'Check', description: 'Inspect the network', points: 10, assertions }] };
}
export function measureChecks(sim: Simulation, assertions: readonly LabAssertion[]) {
  return evaluateLab(sim, measurementLab(sim, assertions)).results[0]!.assertions;
}
export function measurementFingerprint(sim: Simulation): string {
  return JSON.stringify({ now: sim.now, snapshot: sim.snapshot(), topology: sim.exportTopology(), trace: sim.trace(0), position: sim.position(), journal: sim.journal(), captures: sim.captures() });
}
