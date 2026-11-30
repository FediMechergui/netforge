import { describe, expect, it } from 'vitest';
import type { LabAssertion } from '../src/contracts/scenario.js';
import { SEC } from '../src/contracts/time.js';
import { createSnmpAgent } from '../src/protocols/snmp-agent.js';
import { createSnmpManager } from '../src/protocols/snmp-manager.js';
import { pcRouterPc } from '../src/sim/scenarios.js';
import { checkPacketSeen } from '../src/sim/lab-checks/capture.js';
import { runCheck } from '../src/sim/lab-checks/registry.js';
import { createStagedSimulation } from './staged.world.js';
import { measureChecks, measurementFingerprint } from './lab-measurement.fixtures.js';
import { tunnelWorld } from './tunnel.world.js';
import { aclTrafficWorld } from './acl-p3c.world.js';

type Assertion = Extract<LabAssertion, { kind: 'packetSeen' }>;
const probe: Assertion = { kind: 'packetSeen', at: { device: 'PC2', port: 'Gi0' }, filter: 'icmp', drive: { probe: { from: 'PC1', to: 'PC2' } } };
function world() {
  const sim = createStagedSimulation({ seed: 31, stage: 'P3c', profile: 'P3' });
  sim.loadTopology({ ...pcRouterPc(), profile: 'P3' }); sim.runFor(100 * SEC);
  return sim;
}

describe('packet assertions from the clone wire', () => {
  it('observes the LLQ policy marking rather than a pre-marked generator packet', () => {
    const sim = world();
    expect(sim.configure('r1', ['ip access-list extended VOICE-PORTS', 'permit udp any any', 'exit', 'class-map match-all VOICE',
      'match access-group name VOICE-PORTS', 'exit', 'policy-map OUT', 'class VOICE', 'priority 64', 'set dscp ef',
      'exit', 'exit', 'interface GigabitEthernet0/1', 'service-policy output OUT']).ok).toBe(true);
    const results = measureChecks(sim, [{ ...probe, filter: 'ip.dsfield.dscp == 46', drive: {
      flows: [{ from: 'PC1', to: 'PC2', dst: '', sizeBytes: 120, pps: 20, dscp: 0, count: 5 }], runMs: 1000,
    } }]);
    expect(results[0]!.pass, results[0]!.detail).toBe(true);
  });

  it('sees ESP wrapping on the provider circuit and no unwrapped ICMP', () => {
    const sim = tunnelWorld({ mode: 'ipsec', stage: 'P3c' });
    const drive = { probe: { from: 'PC1', to: 'PC2' } };
    const result = measureChecks(sim, [
      { kind: 'packetSeen', at: { device: 'ISP' }, filter: 'esp', drive },
      // The educational ESP codec deliberately exposes the inner decode under its simulated-protection banner.
      { kind: 'packetSeen', at: { device: 'ISP' }, filter: 'icmp && !esp', expect: 'absent', drive },
    ]);
    expect(result.map((r) => r.pass), JSON.stringify(result)).toEqual([true, true]);
  });

  it('captures a mirror at the analyzer and proves SSH-only management emits no clear-text telnet', () => {
    const sim = aclTrafficWorld();
    sim.addDevice({ id: 'mon', name: 'MON', type: 'pc.nfpc' });
    sim.addLink({ a: { device: 'mon', port: 'GigabitEthernet0' }, b: { device: 'sw', port: 'FastEthernet0/5' } });
    expect(sim.configure('sw', ['monitor session 1 source interface FastEthernet0/1 rx', 'monitor session 1 destination interface FastEthernet0/5']).ok).toBe(true);
    expect(sim.configure('r', ['username admin privilege 15 secret Lab-Pass1', 'ip domain-name lab.nf', 'crypto key generate rsa modulus 1024', 'line vty 0 4', 'login local', 'transport input ssh']).ok).toBe(true);
    sim.runFor(10 * SEC);
    const result = measureChecks(sim, [
      { kind: 'packetSeen', at: { device: 'MON' }, filter: 'icmp', drive: { probe: { from: 'PC1', to: 'SRV' } } },
      { kind: 'packetSeen', at: { device: 'R1' }, filter: 'telnet', expect: 'absent', drive: { probe: { from: 'PC1', to: 'R1', proto: 'tcp', port: 23 } } },
    ]);
    expect(result.map((r) => r.pass), JSON.stringify(result)).toEqual([true, true]);
  });
  it('sees ICMP at a device or a link, reports the first offender, and preserves live state', () => {
    const sim = world(), before = measurementFingerprint(sim);
    const result = measureChecks(sim, [probe, { ...probe, at: { link: ['PC1', 'R1'] } }, { ...probe, expect: 'absent' }, { ...probe, filter: 'tcp', expect: 'absent' }, { ...probe, min: 100 }]);
    expect(result.map((r) => r.pass)).toEqual([true, true, false, true, false]);
    expect(result[2]!.detail).toMatch(/matching frames; first frame/);
    expect(measurementFingerprint(sim)).toBe(before);
    expect(measureChecks(sim, [probe])[0]!.pass).toBe(true);
  });
  it('distinguishes an applied ACL from a drive that cannot send and honours capture direction', () => {
    const sim = world();
    const after = [{ config: { device: 'R1', lines: ['ip access-list extended NO-PING', ' deny icmp any any', ' permit ip any any', 'interface GigabitEthernet0/0', ' ip access-group NO-PING in'] } }];
    const result = measureChecks(sim, [
      { ...probe, after, expect: 'absent' }, { ...probe, after },
      { ...probe, after: [{ shutdown: { device: 'PC1', port: 'Gi0' } }], expect: 'absent' },
      { ...probe, at: { device: 'PC1' }, dir: 'tx', filter: 'icmp.type == 0', expect: 'absent' },
    ]);
    expect(result.map((r) => r.pass)).toEqual([true, false, false, true]);
    expect(result[2]!.detail).toContain('did not transmit');
  });
  it('captures transport probes and marked generated flows, without passive false positives', () => {
    const sim = world();
    const result = measureChecks(sim, [
      { ...probe, filter: 'tcp.port == 80', drive: { probe: { from: 'PC1', to: 'PC2', proto: 'tcp', port: 80 } } },
      { ...probe, filter: 'udp.port == 53', drive: { probe: { from: 'PC1', to: 'PC2', proto: 'udp', port: 53 } } },
      { ...probe, filter: 'ip.dsfield.dscp == 46', drive: { flows: [{ from: 'PC1', to: 'PC2', dst: '', sizeBytes: 120, pps: 20, dscp: 46, count: 5 }], runMs: 1000 } },
      { ...probe, drive: { runMs: 1000 } },
    ]);
    expect(result.map((r) => r.pass), JSON.stringify(result)).toEqual([true, true, true, false]);
  });
  it('requires an active SNMP GET to observe its clear-text community', () => {
    const sim = createStagedSimulation({ stage: 'P3c', seed: 33, factories: { 'snmp-agent': createSnmpAgent, 'snmp-manager': createSnmpManager } });
    sim.addDevice({ id: 'nms', type: 'server.nfserver', name: 'NMS', startupConfig: 'hostname NMS\n!\ninterface GigabitEthernet0\n ip address 10.0.0.100 255.255.255.0\n!\nend\n' });
    sim.addDevice({ id: 'r1', type: 'router.nf2911', name: 'R1', startupConfig: 'hostname R1\n!\ninterface GigabitEthernet0/0\n ip address 10.0.0.1 255.255.255.0\n no shutdown\n!\nsnmp-server community NMS-RO ro\n!\nend\n' });
    sim.addLink({ id: 'link', a: { device: 'r1', port: 'GigabitEthernet0/0' }, b: { device: 'nms', port: 'GigabitEthernet0' } });
    sim.runFor(100 * SEC);
    const assertion: Assertion = { kind: 'packetSeen', at: { device: 'R1' }, filter: 'snmp.community == "NMS-RO"', drive: { snmp: { from: 'NMS', to: 'R1', community: 'NMS-RO', oid: '1.3.6.1.2.1.1.5.0' }, runMs: 7000 } };
    const before = measurementFingerprint(sim);
    const result = measureChecks(sim, [assertion, { ...assertion, drive: { runMs: 7000 } }, { ...assertion, expect: 'absent' }]);
    expect(result.map((r) => r.pass), JSON.stringify(result)).toEqual([true, false, false]);
    expect(measurementFingerprint(sim)).toBe(before);
  });
  it('rejects bad filters, targets, bounds and non-transmitting flows', () => {
    const sim = world();
    const results = measureChecks(sim, [
      { ...probe, filter: 'tcp.unknown == 1' }, { ...probe, at: { device: 'Missing' } }, { ...probe, at: { device: 'PC1', port: 'Gi99' } },
      { ...probe, min: 0 }, { ...probe, drive: { runMs: 300_001 } }, { ...probe, drive: { probe: { from: 'PC1', to: 'PC2', proto: 'tcp' } } },
      { ...probe, expect: 'absent', drive: { flows: [{ from: 'PC1', to: 'PC1', dst: '', sizeBytes: 120, count: 1, pps: 1 }], runMs: 1000 } },
    ]);
    expect(results.every((r) => !r.pass)).toBe(true);
    expect(runCheck({ sim, host: undefined }, probe).detail).toContain('cannot capture');
    expect(checkPacketSeen(sim, { run: (_faults, _settle, _key, work) => work({ clone: sim }, () => 'test') }, { ...probe, drive: { runMs: 100_000 } }, 1).detail).toContain('event limit');
  });
  it('refuses an overflowed capture even when the discarded interval might contain a match', () => {
    const sim = world();
    const result = measureChecks(sim, [{ ...probe, at: { device: 'PC1' }, filter: 'tcp', expect: 'absent', drive: { flows: [{ from: 'PC1', to: 'PC2', dst: '', sizeBytes: 120, count: 10_010, pps: 1000 }], runMs: 12000 } }]);
    expect(result[0]!.pass).toBe(false);
    expect(result[0]!.detail).toContain('retained record limit');
  });
});
