import { describe, expect, it } from 'vitest';
import type { LabAssertion } from '../src/contracts/scenario.js';
import { SEC } from '../src/contracts/time.js';
import { evaluateLab, labCloneMemoStats } from '../src/sim/lab-checks.js';
import { checkConvergence } from '../src/sim/lab-checks/convergence.js';
import { runCheck } from '../src/sim/lab-checks/registry.js';
import { createStagedSimulation } from './staged.world.js';
import { measureChecks, measurementFingerprint, measurementLab } from './lab-measurement.fixtures.js';
import { measureConvergence } from '../src/timeline/convergence.js';
import { dualOspfTriangle } from './ospf-p3c.world.js';
import { eigrpAcceptWorld } from './accept.p3.eigrp.world.js';
import { ND_DAD_TIMEOUT_NS } from '../src/contracts/services.js';

type Assertion = Extract<LabAssertion, { kind: 'convergence' }>;
const check: Assertion = { kind: 'convergence', protocol: 'routing', only: 'ospf', fault: { cut: { a: 'R1', b: 'R2' } }, withinMs: 30_000, windowMs: 40_000 };
function world() {
  const sim = createStagedSimulation({ stage: 'P3c', seed: 59 });
  for (const n of [1, 2]) sim.addDevice({ id: `r${n}`, type: 'router.nf2911', name: `R${n}`, startupConfig: `hostname R${n}\n!\ninterface GigabitEthernet0/0\n ip address 10.0.0.${n} 255.255.255.0\n ip ospf network point-to-point\n no shutdown\n!\ninterface Loopback0\n ip address ${n}.${n}.${n}.${n} 255.255.255.255\n!\nrouter ospf 1\n router-id ${n}.${n}.${n}.${n}\n network 10.0.0.0 0.0.0.255 area 0\n network ${n}.${n}.${n}.${n} 0.0.0.0 area 0\n!\nend\n` });
  sim.addLink({ id: 'link', a: { device: 'r1', port: 'GigabitEthernet0/0' }, b: { device: 'r2', port: 'GigabitEthernet0/0' } });
  sim.addDevice({ id: 'r3', type: 'router.nf2911', name: 'R3', startupConfig: 'hostname R3\n!\ninterface GigabitEthernet0/0\n ip address 10.0.13.3 255.255.255.0\n ip ospf network point-to-point\n no shutdown\n!\ninterface GigabitEthernet0/1\n ip address 10.0.23.3 255.255.255.0\n ip ospf network point-to-point\n no shutdown\n!\nrouter ospf 1\n router-id 3.3.3.3\n network 10.0.0.0 0.0.255.255 area 0\n!\nend\n' });
  for (const n of [1, 2]) {
    sim.addLink({ id: `via${n}`, a: { device: `r${n}`, port: 'GigabitEthernet0/1' }, b: { device: 'r3', port: `GigabitEthernet0/${n - 1}` } });
  }
  sim.runFor(70 * SEC);
  for (const n of [1, 2]) expect(sim.configure(`r${n}`, ['interface GigabitEthernet0/1', `ip address 10.0.${n}3.${n} 255.255.255.0`, 'no shutdown', 'ip ospf network point-to-point', 'exit', 'router ospf 1', 'network 10.0.0.0 0.0.255.255 area 0']).ok).toBe(true);
  sim.runFor(100 * SEC);
  return sim;
}

describe('convergence lab measurements', () => {
  it('measures a direct OSPF cut at five seconds with three byte-identical runs', () => {
    const execute = () => {
      const { sim, plug } = dualOspfTriangle(); const link = plug(); sim.runFor(100 * SEC);
      const cursor = sim.trace(0).next, from = sim.now;
      sim.removeLink(link); sim.runFor(65 * SEC);
      const events = sim.trace(cursor).events;
      const result = measureConvergence(events, { protocol: 'routing', only: 'ospf', from, to: sim.now });
      expect(result.durationNs, JSON.stringify(result)).toBeGreaterThanOrEqual(5 * SEC);
      expect(result.durationNs).toBeLessThan(5 * SEC + SEC / 100);
      return JSON.stringify([events, sim.snapshot(), result]);
    };
    const first = execute(); expect(execute()).toBe(first); expect(execute()).toBe(first);
  });

  it('waits for an indirect broadcast failure and measures the shorter hello/dead interval', () => {
    const durations = [10, 5].map((hello) => {
      const { sim, plug } = dualOspfTriangle(63, { broadcast: true, hello }); plug(); sim.runFor(130 * SEC);
      const cursor = sim.trace(0).next, from = sim.now;
      // A silent failure behind the LAN leaves carrier up and delivers no withdrawal through another path.
      // Both neighbors lose R2's control traffic and must wait for their dead timers.
      for (const [device, port] of [['r1', 'GigabitEthernet0/0'], ['r3', 'GigabitEthernet0/0']]) {
        expect(sim.configure(device!, ['ip access-list extended SILENT', 'deny ospf any any', 'permit ip any any', 'exit',
          'ipv6 access-list SILENT', 'deny 89 any any', 'permit ipv6 any any', 'exit', `interface ${port}`,
          'ip access-group SILENT in', 'ipv6 traffic-filter SILENT in']).ok).toBe(true);
      }
      sim.runFor(80 * SEC);
      expect(sim.device('r1')!.port('GigabitEthernet0/0')!.operUp).toBe(true);
      const result = measureConvergence(sim.trace(cursor).events, { protocol: 'routing', only: 'ospf', from, to: sim.now });
      expect(result.durationNs, JSON.stringify(result)).not.toBeNull();
      return result.durationNs!;
    });
    expect(durations[0]).toBeGreaterThanOrEqual(30 * SEC);
    expect(durations[0]).toBeLessThanOrEqual(45 * SEC + ND_DAD_TIMEOUT_NS + SEC / 100);
    expect(durations[1]).toBeGreaterThanOrEqual(15 * SEC);
    expect(durations[1]).toBeLessThan(durations[0]!);
  });

  it('measures immediate EIGRP promotion of a feasible successor', () => {
    const { sim, links } = eigrpAcceptWorld({ stage: 'P3c', variant: 'fs' }); sim.runFor(100 * SEC);
    const cursor = sim.trace(0).next, from = sim.now;
    sim.removeLink(links.r1r2); sim.runFor(60 * SEC);
    const result = measureConvergence(sim.trace(cursor).events, { protocol: 'routing', only: 'eigrp', from, to: sim.now });
    expect(result.durationNs).toBeGreaterThanOrEqual(0);
    expect(result.durationNs).toBeLessThan(SEC / 100);
  });
  it('grades both boundaries in fresh fault clones, memoises, and leaves the live world untouched', () => {
    const sim = world(), before = measurementFingerprint(sim);
    const lab = measurementLab(sim, [check, { ...check, withinMs: 0 }, { ...check, atLeastMs: 30_000 }, check]);
    const first = evaluateLab(sim, lab);
    expect(first.results[0]!.assertions.map((r) => r.pass)).toEqual([true, false, false, true]);
    expect(first.results[0]!.assertions[0]!.detail).toMatch(/settled in \d+\.\d{3} ms/);
    expect(first.results[0]!.assertions[0]!.detail).toBe(first.results[0]!.assertions[3]!.detail);
    const stats = labCloneMemoStats(sim);
    expect(evaluateLab(sim, lab)).toEqual(first);
    expect(labCloneMemoStats(sim).builds).toBe(stats.builds);
    expect(measurementFingerprint(sim)).toBe(before);
  });
  it('refuses missing quiet time, invalid bounds, unresolved faults and nested measurements', () => {
    const sim = world();
    const checks = measureChecks(sim, [
      { ...check, windowMs: 12_000 }, { ...check, windowMs: 300_001 },
      { ...check, atLeastMs: 30_001 }, { ...check, fault: { powerOff: 'Missing' } },
      { ...check, protocol: 'stp' },
    ]);
    expect(checks.every((r) => !r.pass)).toBe(true);
    expect(checks[0]!.detail).toContain('did not complete a quiet period');
    expect(runCheck({ sim, host: undefined }, check).detail).toContain('cannot measure');
  });
  it('fails an exhausted event budget and permits a genuinely unchanged protocol', () => {
    const sim = world();
    expect(checkConvergence(sim, { run: (_faults, _settle, _key, work) => work({ clone: sim }, () => 'test') }, check, 1).pass).toBe(false);
    const { only: _only, ...base } = check;
    expect(measureChecks(world(), [{ ...base, protocol: 'wan', withinMs: 0, windowMs: 5000 }])[0]!.pass).toBe(true);
  });
});
