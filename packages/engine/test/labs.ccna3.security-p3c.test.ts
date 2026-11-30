import { describe, expect, it } from 'vitest';
import type { ScenarioInfo } from '../src/contracts/scenario.js';
import { SEC } from '../src/contracts/time.js';
import { evaluateLab } from '../src/sim/lab-checks.js';
import { ACL_EDIT_IPV6_LIST, ccna3AclEditVerify } from '../src/sim/scenarios/ccna3/acl.js';
import { ccna3DhcpSnoopingDai } from '../src/sim/scenarios/ccna3/hardening.js';
import { createSimulation } from '../src/sim/simulation.js';
import { measurementFingerprint } from './lab-measurement.fixtures.js';

function solved(lab: ScenarioInfo) {
  const sim = createSimulation({ seed: lab.seed! }); sim.loadTopology(lab.build());
  for (const f of lab.faults ?? []) sim.injectFault(f.at, f.fault);
  sim.runFor(90 * SEC); sim.runToIdle();
  expect(evaluateLab(sim, lab).score).toBe(0);
  for (const [name, lines] of Object.entries(lab.solution!)) {
    const id = [...sim.devices()].find((d) => d.spec.name === name)!.id;
    expect(sim.configure(id, lines).ok).toBe(true);
  }
  sim.runToIdle();
  const before = measurementFingerprint(sim);
  expect(evaluateLab(sim, lab).results.filter((r) => !r.pass)).toEqual([]);
  expect(evaluateLab(sim, lab).score).toBe(100); expect(measurementFingerprint(sim)).toBe(before);
  return sim;
}
describe('P3c security extensions in existing CCNA3 labs', () => {
  it('lab 17 rejects an explicit IPv6 deny that blocks ND, and rejects a correct but unapplied list', () => {
    const lab = ccna3AclEditVerify, sim = solved(lab);
    const task = () => evaluateLab(sim, lab).results.find((r) => r.task === 'ipv6-policy')!;
    expect(sim.configure('r1', [`ipv6 access-list ${ACL_EDIT_IPV6_LIST}`, '40 deny ipv6 any any', 'exit']).ok).toBe(true);
    expect(task().pass).toBe(false); expect(task().assertions.filter((a) => !a.pass).map((a) => lab.tasks!.find((t) => t.id === 'ipv6-policy')!.assertions[a.index]!.kind)).toEqual(['connectivity']);
    expect(sim.configure('r1', [`ipv6 access-list ${ACL_EDIT_IPV6_LIST}`, 'no sequence 40', 'exit']).ok).toBe(true); expect(task().pass).toBe(true);
    expect(sim.configure('r1', ['interface GigabitEthernet0/0', `no ipv6 traffic-filter ${ACL_EDIT_IPV6_LIST} in`, 'exit']).ok).toBe(true); expect(task().pass).toBe(false);
  }, 90_000);
  it('lab 20 requires the actual IP source guard drop and a one-percent threshold, independently of DAI', () => {
    const lab = ccna3DhcpSnoopingDai, sim = solved(lab);
    expect(sim.configure('sw1', ['interface FastEthernet0/5', 'no ip verify source', 'exit', 'interface GigabitEthernet0/1', 'storm-control broadcast level 0.10', 'exit']).ok).toBe(true);
    const results = evaluateLab(sim, lab).results;
    expect(results.filter((r) => !r.pass).map((r) => r.task)).toEqual(['source-guard', 'storm-threshold']);
    expect(results.find((r) => r.task === 'source-guard')!.assertions.filter((a) => !a.pass).map((a) => lab.tasks!.find((t) => t.id === 'source-guard')!.assertions[a.index]!.kind)).toContain('connectivity');
    expect(results.find((r) => r.task === 'spoof-dropped')!.pass).toBe(true);
  }, 90_000);
});
