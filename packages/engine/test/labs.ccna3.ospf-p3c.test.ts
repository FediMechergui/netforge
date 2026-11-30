import { describe, expect, it } from 'vitest';
import type { ScenarioInfo } from '../src/contracts/scenario.js';
import type { Simulation } from '../src/contracts/simulation.js';
import { SEC } from '../src/contracts/time.js';
import { evaluateLab } from '../src/sim/lab-checks.js';
import { ccna3OspfIpv6, ccna3OspfMultiArea, ccna3TroubleshootOspf } from '../src/sim/scenarios/ccna3/ospf.js';
import { createSimulation } from '../src/sim/simulation.js';
import { measurementFingerprint } from './lab-measurement.fixtures.js';

function world(lab: ScenarioInfo): Simulation {
  const sim = createSimulation({ seed: lab.seed! });
  sim.loadTopology(lab.build());
  for (const fault of lab.faults ?? []) sim.injectFault(fault.at, fault.fault);
  sim.runFor(90 * SEC); sim.runToIdle();
  return sim;
}
function configure(sim: Simulation, name: string, lines: readonly string[]) {
  const id = [...sim.devices()].find((d) => d.spec.name === name)!.id;
  const result = sim.configure(id, lines);
  expect(result.lines.filter((l) => !l.ok).map((l) => `${name}: ${l.line}: ${l.error?.message ?? l.output}`)).toEqual([]);
}
function solve(sim: Simulation, lab: ScenarioInfo) {
  for (const [name, lines] of Object.entries(lab.solution!)) configure(sim, name, lines);
  sim.runFor(90 * SEC); sim.runToIdle();
}
const failed = (sim: Simulation, lab: ScenarioInfo) => evaluateLab(sim, lab).results.filter((r) => !r.pass).map((r) => ({ task: r.task, assertions: r.assertions.filter((a) => !a.pass) }));

describe('P3c OSPF lab solutions', () => {
  for (const lab of [ccna3OspfMultiArea, ccna3OspfIpv6]) {
    it(`${lab.name}: starts at zero, solves completely, grades read-only and survives export`, () => {
      const sim = world(lab);
      expect(evaluateLab(sim, lab).score).toBe(0);
      expect(evaluateLab(sim, lab).results.every((r) => !r.pass)).toBe(true);
      solve(sim, lab);
      const before = measurementFingerprint(sim);
      expect(failed(sim, lab)).toEqual([]);
      expect(evaluateLab(sim, lab).score).toBe(100);
      expect(measurementFingerprint(sim)).toBe(before);
      const clone = createSimulation({ seed: lab.seed! }); clone.loadTopology(sim.exportTopology()); clone.runFor(90 * SEC); clone.runToIdle();
      expect(failed(clone, lab)).toEqual([]);
    }, 90_000);
  }
  it('rejects an area mismatch and loss of the backbone even if the branch area still peers', () => {
    const lab = ccna3OspfMultiArea, sim = world(lab); solve(sim, lab);
    configure(sim, 'R2', ['interface GigabitEthernet0/1', 'ip ospf 1 area 2', 'exit']); sim.runFor(90 * SEC); sim.runToIdle();
    const tasks = failed(sim, lab).map((r) => r.task);
    expect(tasks).toEqual(expect.arrayContaining(['areas', 'border', 'inter-area', 'end-to-end']));
  }, 90_000);
  it('does not accept an IPv4-only solution or IPv6 routes with forwarding disabled', () => {
    const lab = ccna3OspfIpv6, sim = world(lab);
    expect(evaluateLab(sim, lab).score).toBe(0);
    solve(sim, lab); configure(sim, 'R2', ['no ipv6 unicast-routing']); sim.runToIdle();
    expect(failed(sim, lab).map((r) => r.task)).toEqual(expect.arrayContaining(['forwarding', 'ipv6-path']));
  }, 90_000);
  it('requires the host LANs to be passive and the live router ID to match', () => {
    const lab = ccna3OspfIpv6, sim = world(lab); solve(sim, lab);
    configure(sim, 'R1', ['ipv6 router ospf 1', 'no passive-interface GigabitEthernet0/1', 'exit']);
    configure(sim, 'R2', ['no ipv6 router ospf 1', 'ipv6 router ospf 1', 'router-id 9.9.9.9', 'exit']);
    sim.runFor(90 * SEC); sim.runToIdle();
    expect(failed(sim, lab).map((r) => r.task)).toEqual(expect.arrayContaining(['interfaces', 'identities']));
  }, 90_000);
  it('keeps the authentication and MTU faults independently visible after the original three repairs', () => {
    const lab = ccna3TroubleshootOspf, sim = world(lab);
    for (const [name, lines] of Object.entries(lab.solution!)) configure(sim, name, lines.filter((line) => !line.startsWith('ip ospf message-digest-key') && line !== 'no ip mtu'));
    sim.runFor(90 * SEC); sim.runToIdle();
    expect(failed(sim, lab).map((r) => r.task)).toEqual(['neighbours', 'router-ids', 'end-to-end']);
    expect(sim.device('r3')!.tables.get('ospf-neighbors')!.rows()).toEqual(expect.arrayContaining([expect.objectContaining({ routerId: '2.2.2.2', state: 'exstart' })]));
    configure(sim, 'R2', ['interface GigabitEthernet0/0', 'ip ospf message-digest-key 1 md5 AreaKey1', 'exit']);
    sim.runFor(30 * SEC); sim.runToIdle();
    expect(failed(sim, lab).map((r) => r.task)).toEqual(['router-ids', 'end-to-end']);
    configure(sim, 'R3', ['interface GigabitEthernet0/0', 'no ip mtu', 'exit']); sim.runFor(90 * SEC); sim.runToIdle();
    expect(failed(sim, lab)).toEqual([]);
  }, 90_000);
});
