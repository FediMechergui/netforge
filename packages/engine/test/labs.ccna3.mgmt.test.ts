import { describe, expect, it } from 'vitest';
import type { Simulation } from '../src/contracts/simulation.js';
import { SEC } from '../src/contracts/time.js';
import { evaluateLab } from '../src/sim/lab-checks.js';
import { ccna3WatchTheNetwork as lab, MONITORING_LAB_ACTIONS } from '../src/sim/scenarios/ccna3/mgmt.js';
import { createSimulation } from '../src/sim/simulation.js';
import { measurementFingerprint } from './lab-measurement.fixtures.js';

function configure(sim: Simulation, name: string, lines: readonly string[]) {
  const id = [...sim.devices()].find((d) => d.spec.name === name)!.id;
  const r = sim.configure(id, lines);
  expect(r.lines.filter((l) => !l.ok).map((l) => `${name}: ${l.line}: ${l.error?.message ?? l.output}`)).toEqual([]);
}
function world() { const sim = createSimulation({ seed: lab.seed! }); sim.loadTopology(lab.build()); sim.runFor(90 * SEC); sim.runToIdle(); return sim; }
function solution(sim: Simulation) { for (const [name, lines] of Object.entries(lab.solution!)) configure(sim, name, lines); sim.runToIdle(); }
function actions(sim: Simulation) {
  for (const action of MONITORING_LAB_ACTIONS) {
    const id = [...sim.devices()].find((d) => d.spec.name === action.from)!.id, s = sim.cli.open(id, 'console');
    for (const line of action.lines) { expect(sim.cli.exec(s, line).error, line).toBeUndefined(); sim.runFor(5 * SEC); }
    sim.cli.close(s);
  }
  sim.runToIdle();
}
const failures = (sim: Simulation) => evaluateLab(sim, lab).results.filter((r) => !r.pass).map((r) => ({ task: r.task, assertions: r.assertions.filter((a) => !a.pass) }));

describe('CCNA3 monitoring lab', () => {
  it('starts with every task failing, requires a live notification, and solves through real CLI and packet traffic', () => {
    const sim = world(); expect(evaluateLab(sim, lab).score).toBe(0); expect(failures(sim)).toHaveLength(lab.tasks!.length);
    solution(sim); expect(failures(sim).map((r) => r.task)).toEqual(['notification']);
    actions(sim); const before = measurementFingerprint(sim);
    expect(failures(sim)).toEqual([]); expect(evaluateLab(sim, lab).score).toBe(100); expect(measurementFingerprint(sim)).toBe(before);
    const results = sim.device('nms')!.processes.get('snmp-manager')!.stateSnapshot().state['results'] as unknown as { ok: boolean }[];
    expect(results).toHaveLength(2); expect(results.every((r) => r.ok)).toBe(true);
  }, 90_000);
  it('rejects an overbroad community ACL, an unused mirror source and a user without privacy', () => {
    const sim = world(); solution(sim); actions(sim);
    configure(sim, 'R1', ['ip access-list standard NMS-MANAGERS', 'permit any', 'exit', 'snmp-server group OPS v3 auth', 'snmp-server user observer OPS v3 auth md5 MonitorAuth1']);
    configure(sim, 'SW1', ['no monitor session 1', 'monitor session 1 source interface FastEthernet0/4 both', 'monitor session 1 destination interface FastEthernet0/3']); sim.runToIdle();
    expect(failures(sim).map((r) => r.task)).toEqual(expect.arrayContaining(['polling', 'mirror', 'private-user']));
  }, 90_000);
  it('survives export and requires the receiver to be on before a new notification', () => {
    const sim = world(); solution(sim); actions(sim);
    const clone = createSimulation({ seed: lab.seed! }); clone.loadTopology(sim.exportTopology()); clone.runFor(90 * SEC); clone.runToIdle();
    expect(failures(clone).map((r) => r.task)).toEqual(['notification']);
    configure(clone, 'NMS', ['service snmptrap off']); actions(clone);
    expect(failures(clone).map((r) => r.task)).toEqual(['notification']);
    configure(clone, 'NMS', ['service snmptrap on']); actions(clone);
    expect(failures(clone)).toEqual([]);
  }, 90_000);
});
