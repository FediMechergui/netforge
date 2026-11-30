import { describe, expect, it } from 'vitest';
import type { AclRow } from '../src/contracts/tables.js';
import { SEC } from '../src/contracts/time.js';
import { checkAcl, checkAclDecision, probeTuple6 } from '../src/sim/lab-checks/acl.js';
import { checkFact } from '../src/sim/lab-checks/facts.js';
import { createStagedSimulation } from './staged.world.js';
import { addRouter, GI0, startup } from './ospf.harness.js';
import { measurementFingerprint } from './lab-measurement.fixtures.js';

function world() {
  const sim = createStagedSimulation({ seed: 3611, stage: 'P3c' });
  addRouter(sim, 'r', 'R', [['ipv6 unicast-routing'], [`interface ${GI0}`, ' ipv6 address 2001:db8:1::1/64', ' no shutdown']]);
  sim.addDevice({ id: 'h', name: 'HOST', type: 'pc.nfpc', startupConfig: startup([['interface GigabitEthernet0', ' ipv6 address 2001:db8:1::10/64']]) });
  sim.addDevice({ id: 'sw', name: 'SW', type: 'switch.nfc2960' });
  sim.addLink({ a: { device: 'r', port: GI0 }, b: { device: 'h', port: 'GigabitEthernet0' } }); sim.runFor(60 * SEC);
  expect(sim.configure('r', ['ip access-list extended WEB', '10 permit ip any any', 'exit', 'ipv6 access-list WEB', '10 deny tcp any any eq 22', '20 permit tcp any any established', 'exit', 'ipv6 access-list EMPTY', 'exit', `interface ${GI0}`, 'ipv6 traffic-filter WEB in', 'exit', 'line vty 0 4', 'ipv6 access-class WEB in']).ok).toBe(true);
  return sim;
}

describe('IPv6 ACL and source-guard grading', () => {
  it('keeps families, canonical entries, bindings and implicit ND counters distinct', () => {
    const sim = world();
    expect(checkAcl(sim, { kind: 'acl', device: 'R', family: 6, list: 'WEB', type: 'ipv6', entries: ['10 deny tcp any any eq 22', '20 permit tcp any any established'], applied: [{ iface: 'Gi0/0', dir: 'in' }, { vty: true, dir: 'in' }] })).toEqual({ pass: true });
    expect(checkAcl(sim, { kind: 'acl', device: 'R', family: 4, list: 'WEB', entries: ['permit ip any any'] })).toEqual({ pass: true });
    expect(checkAcl(sim, { kind: 'acl', device: 'R', family: 6, list: 'WEB', applied: [{ iface: 'Gi0/0', dir: 'out' }] }).pass).toBe(false);
    const session = sim.cli.open('h', 'console'); expect(sim.cli.exec(session, 'ping 2001:db8:1::1').error).toBeUndefined(); sim.runFor(5 * SEC);
    const counters = sim.device('r')!.tables.get<AclRow>('acl')!.rows();
    expect(counters.find((row) => row.family === 6 && row.list === 'WEB' && row.implicit === 'nd-ns')?.matches).toBeGreaterThan(0);
    expect(checkAcl(sim, { kind: 'acl', device: 'R', family: 6, list: 'WEB', entry: 'nd-ns', minMatches: 1 }).pass).toBe(true);
    expect(checkAcl(sim, { kind: 'acl', device: 'R', family: 6, list: 'WEB', entry: 'nd-ns', minMatches: 100 }).pass).toBe(false);
    expect(checkAcl(sim, { kind: 'acl', device: 'R', family: 4, list: 'WEB', entry: 'nd-ns' }).pass).toBe(false);
    expect(checkAcl(sim, { kind: 'acl', device: 'R', family: 6, list: 'absent', exists: false }).pass).toBe(true);
  });
  it('evaluates IPv6 probes purely, with TCP flags, ICMPv6 echo and empty-list semantics', () => {
    const sim = world(), before = measurementFingerprint(sim);
    const packet = { proto: 'tcp' as const, src: 'HOST', dst: '2001:db8:2::1', dstPort: 22 };
    expect(checkAclDecision(sim, { kind: 'aclDecision', device: 'R', family: 6, list: 'WEB', packet, expect: 'deny', entry: 10 }).pass).toBe(true);
    expect(checkAclDecision(sim, { kind: 'aclDecision', device: 'R', family: 6, list: 'WEB', packet: { ...packet, dstPort: 80, established: true }, expect: 'permit', entry: 20 }).pass).toBe(true);
    expect(checkAclDecision(sim, { kind: 'aclDecision', device: 'R', family: 6, list: 'WEB', packet: { ...packet, proto: 'icmp' }, expect: 'deny', entry: 'implicit' }).pass).toBe(true);
    expect(probeTuple6(sim, { ...packet, proto: 'icmp' })).toMatchObject({ tuple: { family: 6, proto: 58, icmpType: 128, src: '2001:db8:1::10' } });
    expect(checkAclDecision(sim, { kind: 'aclDecision', device: 'R', family: 6, list: 'EMPTY', packet, expect: 'permit' }).pass).toBe(true);
    expect(checkAclDecision(sim, { kind: 'aclDecision', device: 'R', family: 6, list: 'EMPTY', packet, expect: 'permit', entry: 'implicit' }).pass).toBe(false);
    expect(checkAclDecision(sim, { kind: 'aclDecision', device: 'R', family: 6, list: 'WEB', packet: { ...packet, src: 'missing' }, expect: 'deny' }).pass).toBe(false);
    expect(measurementFingerprint(sim)).toBe(before);
  });
  it('reads source guard from the named port configuration and rejects a missing port', () => {
    const sim = world();
    expect(sim.configure('sw', ['interface FastEthernet0/1', 'ip verify source']).ok).toBe(true);
    expect(checkFact(sim, { kind: 'fact', device: 'SW', fact: 'ipsg.enabled', subject: 'Fa0/1', equals: true }).pass).toBe(true);
    expect(checkFact(sim, { kind: 'fact', device: 'SW', fact: 'ipsg.enabled', subject: 'Fa0/2', equals: false }).pass).toBe(true);
    expect(checkFact(sim, { kind: 'fact', device: 'SW', fact: 'ipsg.enabled', subject: 'bad', equals: false }).pass).toBe(false);
  });
});
