import { describe, expect, it } from 'vitest';
import type { Simulation } from '../src/contracts/simulation.js';
import type { AclRow, VtyLoginRow } from '../src/contracts/tables.js';
import { SEC } from '../src/contracts/time.js';
import { createConfigAst } from '../src/cli/config-ast.js';
import { createTcp } from '../src/protocols/tcp.js';
import { createVty } from '../src/protocols/vty.js';
import { BOOT_NS, createWorld6 } from './ip6.harness.js';
import { readVtyConfig } from '../src/protocols/vty.js';
import { createStagedSimulation } from './staged.world.js';
import { ETHERTYPE_IPV6, type LayerSpec } from '../src/contracts/pdu.js';
import { lintAcl6, readAcls6 } from '../src/core/acl6.js';
import { aclTrafficWorld, ACL_HOST, ACL_IN } from './acl-p3c.world.js';
import { injectFrames } from './inject.js';
import { ofKind, ping } from './sim.harness.js';

const R6 = '2001:db8:10::1';
const PC6 = '2001:db8:10::100';
const start = (sections: string[][]) => [...sections.flatMap((s) => [...s, '!']), 'end', ''].join('\n');
function world(permit6: boolean, permit4 = false, global6 = true): Simulation {
  const sim = createStagedSimulation({ seed: 11, stage: 'P3c' });
  sim.addDevice({ id: 'r1', type: 'router.nf2911', name: 'R1', startupConfig: start([
    ['hostname R1'], ['ipv6 unicast-routing'],
    ['interface GigabitEthernet0/0', ' ip address 10.0.0.1 255.255.255.0', global6 ? ` ipv6 address ${R6}/64` : ' ipv6 enable', ' no shutdown'],
    ['username admin privilege 15 secret Lab-Pass1'],
    ['ip domain-name lab.nf'], ['crypto key generate rsa modulus 1024'],
    ['ipv6 access-list VTY6', ` ${permit6 ? 'permit' : 'deny'} tcp any any`],
    [`access-list 10 ${permit4 ? 'permit' : 'deny'} any`],
    ['line vty 0 4', ' login local', ' transport input telnet ssh', ' access-class 10 in', ' ipv6 access-class VTY6 in'],
  ]) });
  sim.addDevice({ id: 'pc', type: 'pc.nfpc', name: 'PC', startupConfig: start([
    ['hostname PC'], ['interface GigabitEthernet0', ' ip address 10.0.0.100 255.255.255.0', ` ipv6 address ${PC6}/64`],
  ]) });
  sim.addLink({ id: 'link', a: { device: 'r1', port: 'GigabitEthernet0/0' }, b: { device: 'pc', port: 'GigabitEthernet0' } });
  sim.runFor(100 * SEC);
  return sim;
}
function connect(sim: Simulation, proto: 'telnet' | 'ssh', target = R6) {
  const session = sim.cli.open('pc', 'console');
  sim.device('pc')!.applyActions('sim', [{ type: 'request', to: 'vty-client', req: { kind: 'vty.connect', session, target, proto, user: 'admin', password: 'Lab-Pass1' } }], sim.now);
  sim.runFor(5 * SEC);
  return session;
}
const logins = (sim: Simulation) => sim.device('r1')!.tables.get<VtyLoginRow>('vty-logins')!.rows();

describe('IPv6 remote terminal access lists', () => {
  it('filters real IPv6 ingress, rates administrative errors, preserves IPv4 rows and exposes blocked ND', () => {
    const sim = aclTrafficWorld();
    expect(sim.configure('r', [
      'access-list 10 permit any', 'ipv6 access-list EDGE6',
      '10 deny tcp any any eq www', '20 permit icmp any any echo-request', 'exit',
      `interface ${ACL_IN}`, 'ipv6 traffic-filter EDGE6 in',
    ]).ok).toBe(true);
    const rows = () => sim.device('r')!.tables.get<AclRow>('acl')!.rows();
    const oldV4 = JSON.stringify(rows().filter((r) => r.family === 4));
    expect(ping(sim, 'pc1', '2001:db8:20::100').text).toContain('Sent 5, received 5, lost 0');
    expect(rows().find((r) => r.key === '6|EDGE6|nd-ns')!.matches).toBeGreaterThan(0);
    const syn: LayerSpec[] = [
      { proto: 'ethernet', fields: { src: sim.device('inj')!.port(ACL_HOST)!.mac, dst: sim.device('r')!.port(ACL_IN)!.mac, type: ETHERTYPE_IPV6 } },
      { proto: 'ipv6', fields: { src: '2001:db8:10::10', dst: '2001:db8:20::100', nextHeader: 6, hopLimit: 64 } },
      { proto: 'tcp', fields: { srcPort: 49152, dstPort: 80, flags: 'S' } },
    ];
    const cursor = sim.trace(0).next;
    injectFrames(sim, { from: 'inj', port: ACL_HOST, frames: [syn], count: 7, spacingNs: SEC / 10 }); sim.runFor(2 * SEC);
    const events = sim.trace(cursor).events;
    const denied = ofKind(events, 'drop').filter((e) => e.reason === 'acl-deny');
    expect(denied).toHaveLength(7);
    for (const e of denied) expect(e.rule).toMatchObject({ family: 6, key: '6|EDGE6|10', seq: 10 });
    const errors = ofKind(events, 'pduCreated').filter((e) => e.device === 'r'
      && sim.pdu(e.pdu.id)!.get('icmpv6.type') === 1 && sim.pdu(e.pdu.id)!.get('icmpv6.code') === 1);
    expect(errors).toHaveLength(2);
    expect(errors[1]!.t - errors[0]!.t).toBeGreaterThanOrEqual(SEC / 2);
    expect(JSON.stringify(rows().filter((r) => r.family === 4))).toBe(oldV4);
    expect(sim.configure('r', ['ipv6 access-list EDGE6', '30 deny ipv6 any any']).ok).toBe(true);
    expect(lintAcl6(readAcls6(sim.device('r')!.running).get('EDGE6')!).some((f) => f.code === 'nd-blocked')).toBe(true);
    sim.runFor(120 * SEC);
    ping(sim, 'pc1', '2001:db8:20::100'); sim.runFor(10 * SEC);
    const result = ping(sim, 'pc1', '2001:db8:20::100');
    expect(result.text).toContain('received 0');
    const explicit = rows().find((r) => r.key === '6|EDGE6|30')!;
    expect(explicit.matches).toBeGreaterThan(0);
    const blockedTypes = new Set(ofKind(sim.trace(0).events, 'drop')
      .filter((e) => e.rule?.key === '6|EDGE6|30').map((e) => sim.pdu(e.pdu.id)!.get('icmpv6.type')));
    expect(blockedTypes.has(135)).toBe(true);
    expect(blockedTypes.has(136)).toBe(true);
  });
  it.each(['telnet', 'ssh'] as const)('%s permits IPv6 with its own list even when the IPv4 list denies', (proto) => {
    const sim = world(true);
    const session = connect(sim, proto);
    expect(logins(sim)).toEqual([expect.objectContaining({ peer: PC6, proto, result: 'success', user: 'admin' })]);
    const rows = sim.device('r1')!.tables.get<AclRow>('acl')!.rows();
    expect(rows.find((r) => r.list === 'VTY6' && r.seq === 10)).toMatchObject({ matches: 1, lastIface: 'vty' });
    expect(rows.filter((r) => r.list === '10').every((r) => r.matches === 0)).toBe(true);
    const cursor = sim.trace(0).next;
    sim.device('pc')!.applyActions('sim', [{ type: 'request', to: 'vty-client', req: { kind: 'vty.input', session, line: 'show running-config | include hostname' } }], sim.now);
    sim.runFor(2 * SEC);
    const output = sim.trace(cursor).events.flatMap((e) => e.kind === 'cliOutput' && e.session === session ? [e.text] : []).join('');
    expect(output).toContain('hostname R1');
  });

  it.each(['telnet', 'ssh'] as const)('%s denies IPv6 despite an IPv4 permit and counts the IPv6 rule', (proto) => {
    const sim = world(false, true);
    connect(sim, proto);
    expect(logins(sim)).toEqual([expect.objectContaining({ peer: PC6, proto, result: 'refused', reason: 'access-class VTY6' })]);
    expect(sim.device('r1')!.tables.get<AclRow>('acl')!.rows().find((r) => r.list === 'VTY6' && r.seq === 10)).toMatchObject({ matches: 1, lastIface: 'vty' });
    connect(sim, proto, '10.0.0.1');
    expect(logins(sim).at(-1)).toMatchObject({ peer: '10.0.0.100', result: 'success' });
  });

  it('opens no IPv6 VTY view until a preferred global address exists, and exposes no listener row', () => {
    const sim = world(true, true, false);
    const router = sim.device('r1')!;
    const w = createWorld6({ extra: { tcp: createTcp, vty: createVty } });
    w.add('r', 'router');
    w.add('p', 'pc');
    w.link({ device: 'r', port: 'GigabitEthernet0/0' }, { device: 'p', port: 'GigabitEthernet0' });
    w.runFor(BOOT_NS);
    w.iface('r', 'GigabitEthernet0/0', 'ipv6 enable', 'no shutdown');
    w.global('r', 'line vty 0 4');
    w.runFor(2 * SEC);
    const ll = w.dev('r').port('GigabitEthernet0/0')!.l3.ipv6!.find((a) => a.scope === 'link-local')!.address;
    const syn = w.build([{ proto: 'ipv6', fields: { src: 'fe80::100', dst: ll, nextHeader: 6, hopLimit: 64 } }, { proto: 'tcp', fields: { srcPort: 50000, dstPort: 23, seq: 1, flags: 'S', window: 65535 } }]);
    w.act('r', 'sim', [{ type: 'deliver', to: 'tcp', pdu: syn, port: 'GigabitEthernet0/0' }]);
    // TCP emits a RST; scoped link-local delivery itself belongs to IPv6, so inspect the transport decision.
    expect(w.dev('r').processes.get('tcp')!.stateSnapshot().state).toMatchObject({ connections: [], resetsOut: 1 });
    router.applyActions('sim', [], sim.now);
    router.applyConfigLine([['interface', 'GigabitEthernet0/0']], ['ipv6', 'address', `${R6}/64`], false);
    sim.runFor(2 * SEC);
    connect(sim, 'telnet');
    expect(logins(sim).at(-1)?.result).toBe('success');
    const tcp = router.processes.get('tcp')!.stateSnapshot().state as { listeners: unknown[] };
    expect(tcp.listeners).toEqual([]);
  });

  it('keeps IPv4 and IPv6 range settings separate when line ranges overlap', () => {
    const ast = createConfigAst();
    ast.set([], ['line', 'vty', '0', '4']);
    ast.set([['line', 'vty', '0', '4']], ['access-class', '10', 'in']);
    ast.set([['line', 'vty', '0', '4']], ['ipv6', 'access-class', 'FIRST', 'in']);
    ast.set([], ['line', 'vty', '2', '8']);
    ast.set([['line', 'vty', '2', '8']], ['ipv6', 'access-class', 'SECOND', 'in']);
    expect(readVtyConfig(ast.root).lines.map((l) => [l.name, l.accessClass, l.ipv6AccessClass])).toEqual([
      ['vty 0 1', '10', 'FIRST'], ['vty 2 4', '10', 'SECOND'], ['vty 5 8', undefined, 'SECOND'],
    ]);
  });
});
