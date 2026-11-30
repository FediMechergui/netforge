import { describe, expect, it } from 'vitest';
import type { Simulation } from '../src/contracts/simulation.js';
import type { ScriptRunRow } from '../src/contracts/tables.js';
import { SEC } from '../src/contracts/time.js';
import { runtimeTableOf } from '../src/sim/grade.js';
import { evaluateLab } from '../src/sim/lab-checks.js';
import { checkFact } from '../src/sim/lab-checks/facts.js';
import { ccna3PlaybookVlans as lab, PLAYBOOK_LAB_FILE, PLAYBOOK_LAB_FILES } from '../src/sim/scenarios/ccna3/automation.js';
import { createSimulation } from '../src/sim/simulation.js';
import { measurementFingerprint } from './lab-measurement.fixtures.js';

function world() { const sim = createSimulation({ seed: lab.seed! }); sim.loadTopology(lab.build()); sim.runFor(90 * SEC); sim.runToIdle(); return sim; }
function solve(sim: Simulation) {
  for (const [name, lines] of Object.entries(lab.solution!)) {
    const dev = [...sim.devices()].find((d) => d.spec.name === name)!;
    expect(sim.configure(dev.id, lines).ok).toBe(true);
  }
  for (const file of PLAYBOOK_LAB_FILES) sim.hostRequest('dev1', { app: 'file.write', path: file.path, content: file.content });
  sim.runToIdle();
}
function run(sim: Simulation) {
  const session = sim.cli.open('dev1', 'console');
  expect(sim.cli.exec(session, `playbook ${PLAYBOOK_LAB_FILE} -i inventory.yaml`).error).toBeUndefined(); sim.runFor(10 * SEC); sim.cli.close(session); sim.runToIdle();
  return sim.device('dev1')!.tables.get<ScriptRunRow>('script-runs')!.rows().at(-1)!;
}
const failed = (sim: Simulation) => evaluateLab(sim, lab).results.filter((r) => !r.pass).map((r) => ({ task: r.task, assertions: r.assertions.filter((a) => !a.pass) }));
const changes = { kind: 'fact', device: 'DEV1', fact: 'automation.lastRunChanges', subject: PLAYBOOK_LAB_FILE, equals: 0 } as const;

describe('CCNA3 VLAN playbook lab', () => {
  it('starts at zero, changes all three switches, then proves a read-only idempotent run', () => {
    const sim = world(); expect(evaluateLab(sim, lab).score).toBe(0); expect(failed(sim)).toHaveLength(5);
    solve(sim); expect(evaluateLab(sim, lab).score).toBe(0);
    expect(run(sim)).toMatchObject({ state: 'completed', recap: [1, 2, 3].map((n) => ({ host: `SW${n}`, changed: 2, failed: 0, unreachable: 0 })) });
    expect(evaluateLab(sim, lab).score).toBe(60); expect(checkFact(sim, changes).pass).toBe(false);
    expect(run(sim)).toMatchObject({ requests: 6, state: 'completed', recap: [1, 2, 3].map((n) => ({ host: `SW${n}`, changed: 0, ok: 2 })) });
    const before = measurementFingerprint(sim); expect(failed(sim)).toEqual([]); expect(evaluateLab(sim, lab).score).toBe(100); expect(measurementFingerprint(sim)).toBe(before);
    expect(runtimeTableOf(changes)).toBe('script-runs');
  }, 90_000);
  it('grades the newest run after changes, failures and retries rather than reusing a previous no-op', () => {
    const sim = world(); solve(sim); run(sim); run(sim);
    expect(sim.configure('sw1', ['vlan 10', 'name WRONG', 'exit']).ok).toBe(true); run(sim);
    expect(failed(sim).map((r) => r.task)).toEqual(['idempotent']);
    run(sim); expect(failed(sim)).toEqual([]);
    sim.hostRequest('dev1', { app: 'file.write', path: 'inventory.yaml', content: PLAYBOOK_LAB_FILES[0]!.content.replace('Playbook39!', 'WrongPass39!') });
    expect(run(sim).state).toBe('failed'); expect(checkFact(sim, changes).pass).toBe(false);
    expect(failed(sim).map((r) => r.task)).toEqual(['two-runs', 'idempotent']);
    sim.hostRequest('dev1', { app: 'file.write', path: 'inventory.yaml', content: PLAYBOOK_LAB_FILES[0]!.content }); run(sim);
    expect(failed(sim)).toEqual([]);
  }, 90_000);
  it('does not carry live run evidence through a topology export, and rejects an omitted switch', () => {
    const sim = world(); solve(sim); run(sim); run(sim);
    const clone = createSimulation({ seed: lab.seed! }); clone.loadTopology(sim.exportTopology()); clone.runFor(90 * SEC); clone.runToIdle();
    expect(failed(clone).map((r) => r.task)).toEqual(['two-runs', 'idempotent']); run(clone); run(clone); expect(failed(clone)).toEqual([]);
    const partial = world(); solve(partial);
    partial.hostRequest('dev1', { app: 'file.write', path: 'inventory.yaml', content: PLAYBOOK_LAB_FILES[0]!.content.replace('    SW3: { address: 10.39.0.13 }\n', '') });
    run(partial); run(partial); expect(failed(partial).map((r) => r.task)).toContain('vlans-sw3');
  }, 90_000);
});
