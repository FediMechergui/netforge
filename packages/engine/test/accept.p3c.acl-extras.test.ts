import { expect, it } from 'vitest';
import { ETHERTYPE_IPV4, type LayerSpec } from '../src/contracts/pdu.js';
import { SEC } from '../src/contracts/time.js';
import { aclTrafficWorld, ACL_HOST, ACL_IN, ACL_OUT } from './acl-p3c.world.js';
import { injectFrames } from './inject.js';
import { ofKind, ping } from './sim.harness.js';

it('uses an extended NAT selector, input logging, unreachable suppression and EF matching on real packets', () => {
  const sim = aclTrafficWorld();
  expect(sim.configure('r', [
    'access-list 101 permit tcp 192.168.10.0 0.0.0.255 any eq www',
    `ip nat inside source list 101 interface ${ACL_OUT} overload`,
    `interface ${ACL_IN}`, 'ip nat inside', 'exit', `interface ${ACL_OUT}`, 'ip nat outside',
  ]).ok).toBe(true);
  const frame = (proto: 'tcp' | 'udp', port: number, dscp = 0): LayerSpec[] => [
    { proto: 'ethernet', fields: { src: sim.device('inj')!.port(ACL_HOST)!.mac, dst: sim.device('r')!.port(ACL_IN)!.mac, type: ETHERTYPE_IPV4 } },
    { proto: 'ipv4', fields: { src: '192.168.10.10', dst: '192.168.20.100', protocol: proto === 'tcp' ? 6 : 17, ttl: 64, dscp } },
    { proto, fields: { srcPort: 40000 + port, dstPort: port, ...(proto === 'tcp' ? { flags: 'S' } : {}) } },
  ];
  const from = sim.trace(0).next;
  injectFrames(sim, { from: 'inj', port: ACL_HOST, frames: [frame('tcp', 80), frame('tcp', 22), frame('udp', 80)], spacingNs: SEC });
  sim.runFor(5 * SEC);
  const tx = ofKind(sim.trace(from).events, 'frameTx').filter((e) => e.from.device === 'r' && e.from.port === ACL_OUT)
    .map((e) => sim.pdu(e.pdu.id)!).filter((p) => p.meta.tag === 'injected');
  expect(tx.map((p) => [p.get('ipv4.protocol'), p.get('tcp.dstPort') ?? p.get('udp.dstPort'), p.get('ipv4.src')])).toEqual([
    [6, 80, '192.168.20.1'], [6, 22, '192.168.10.10'], [17, 80, '192.168.10.10'],
  ]);
  expect(sim.configure('r', ['ip access-list extended DENY-PING', 'deny icmp any any log-input', 'permit ip any any', 'exit', `interface ${ACL_IN}`, 'ip access-group DENY-PING in']).ok).toBe(true);
  const countErrors = (events: ReturnType<typeof sim.trace>['events']) => ofKind(events, 'pduCreated')
    .filter((e) => sim.pdu(e.pdu.id)!.get('icmpv4.type') === 3 && sim.pdu(e.pdu.id)!.get('icmpv4.code') === 13).length;
  const beforePing = sim.trace(0).next; ping(sim, 'pc1', '192.168.20.100');
  expect(countErrors(sim.trace(beforePing).events)).toBeGreaterThan(0);
  const logs = ofKind(sim.trace(beforePing).events, 'log').map((e) => e.message).join('\n');
  expect(logs).toContain(ACL_IN);
  expect(logs).toContain(sim.device('pc1')!.port(ACL_HOST)!.mac.replaceAll(':', '').match(/.{4}/g)!.join('.'));
  expect(sim.configure('r', [`interface ${ACL_IN}`, 'no ip unreachables']).ok).toBe(true);
  const silent = sim.trace(0).next; expect(ping(sim, 'pc1', '192.168.20.100').text).toContain('received 0');
  expect(countErrors(sim.trace(silent).events)).toBe(0);
  expect(sim.configure('r', ['ip access-list extended EF-ONLY', 'permit ip any any dscp ef', 'exit', `interface ${ACL_IN}`, 'ip access-group EF-ONLY in']).ok).toBe(true);
  const efStart = sim.trace(0).next;
  injectFrames(sim, { from: 'inj', port: ACL_HOST, frames: [frame('udp', 5000, 46), frame('udp', 5001, 0)], spacingNs: SEC }); sim.runFor(3 * SEC);
  const ef = ofKind(sim.trace(efStart).events, 'frameTx').filter((e) => e.from.device === 'r' && e.from.port === ACL_OUT)
    .map((e) => sim.pdu(e.pdu.id)!).filter((p) => p.meta.tag === 'injected');
  expect(ef.map((p) => p.get('ipv4.dscp'))).toEqual([46]);
});
