import { describe, expect, it } from 'vitest';
import { SEC, createPduFactory, tupleOf, tupleOf6 } from '@netforge/engine';
import type { AclRow, LayerSpec, Simulation } from '@netforge/engine';
import { createStagedSimulation } from '../../../packages/engine/test/staged.world';
import { createWorkerAcl } from '../src/bridge/worker/acl';

function world() {
  const sim = createStagedSimulation({ seed: 29, stage: 'P3c' });
  sim.addDevice({ id: 'r', type: 'router.nf2911', name: 'R' });
  sim.runFor(sim.device('r')!.model.bootNs + SEC);
  const result = sim.configure('r', [
    'ip access-list extended EDGE', '10 deny tcp any any eq 443', '20 permit icmp any any', 'exit',
    'ipv6 access-list EDGE', 'deny tcp any any eq 443', 'exit',
    'ipv6 access-list EMPTY', 'exit', 'ip access-list extended EMPTY', 'exit',
    'interface GigabitEthernet0/0', 'ip access-group EDGE in', 'ipv6 traffic-filter EDGE in', 'exit',
  ]);
  expect(result.ok, JSON.stringify(result.lines)).toBe(true);
  return sim;
}

describe('the worker ACL evaluator and live daemon agree', () => {
  it('uses the displayed device clock for scheduled IPv4 and IPv6 entries without changing state', () => {
    const sim = world(), dev = sim.device('r')!, api = createWorkerAcl(() => sim);
    expect(sim.configure('r', ['time-range OFFICE', 'periodic weekdays 08:00 to 09:00', 'exit', 'ip access-list extended TIMED', 'permit ip any any time-range OFFICE', 'exit', 'ipv6 access-list TIMED', 'permit ipv6 any any time-range OFFICE', 'deny ipv6 any any', 'exit', 'interface GigabitEthernet0/0', 'ip access-group TIMED in', 'ipv6 traffic-filter TIMED in']).ok).toBe(true);
    const session = sim.cli.open('r', 'console'); sim.cli.exec(session, 'enable');
    for (const [time, action] of [['08:30:00', 'permit'], ['09:00:00', 'deny']] as const) {
      expect(sim.cli.exec(session, `clock set ${time} 6 Jan 2025`).error).toBeUndefined(); sim.runFor(1_000_000);
      for (const family of [4, 6] as const) {
        const pdu = createPduFactory({ firstId: time === '08:30:00' ? 20000 + family : 30000 + family }).build([
          { proto: family === 4 ? 'ipv4' : 'ipv6', fields: family === 4 ? { src: '192.0.2.10', dst: '198.51.100.20', protocol: 6, ttl: 64 } : { src: '2001:db8::10', dst: '2001:db8:1::20', nextHeader: 6, hopLimit: 64 } },
          { proto: 'tcp', fields: { srcPort: 49152, dstPort: 443, flags: 'S' } },
        ], { born: sim.now, origin: 'r' });
        const tuple = family === 4 ? tupleOf(pdu)! : tupleOf6(pdu)!, before = JSON.stringify([sim.journal(), sim.trace(0), sim.snapshot()]);
        const decision = api.evaluate('r', 'TIMED', tuple).decision;
        expect(decision.action).toBe(action); expect(JSON.stringify([sim.journal(), sim.trace(0), sim.snapshot()])).toBe(before);
        dev.applyActions('cli', [{ type: 'request', to: 'acl', req: { kind: 'acl.filter', family, iface: 'GigabitEthernet0/0', dir: 'in', pdu, onPermit: { type: 'consume', pdu } } }], sim.now);
        expect(dev.tables.get<AclRow>('acl')!.rows().find(row => row.lastPdu === pdu.id)).toMatchObject({ action, seq: decision.seq });
      }
    }
  });
  it.each([['TCP deny', 4, 6, 443], ['TCP implicit deny', 4, 6, 80], ['ICMP permit', 4, 1, 8], ['IPv6 explicit deny', 6, 6, 443], ['IPv6 implicit deny', 6, 6, 80], ['ND solicitation', 6, 58, 135], ['ND advertisement', 6, 58, 136]] as const)('%s', (_label, family, protocol, value) => {
    const sim = world(), dev = sim.device('r')!;
    const layers: LayerSpec[] = [{ proto: family === 4 ? 'ipv4' : 'ipv6', fields: family === 4
      ? { src: '192.0.2.10', dst: '198.51.100.20', protocol, ttl: 64 }
      : { src: '2001:db8::10', dst: '2001:db8:1::20', nextHeader: protocol, hopLimit: 255 } },
    { proto: protocol === 6 ? 'tcp' : family === 4 ? 'icmpv4' : 'icmpv6', fields: protocol === 6
      ? { srcPort: 49152, dstPort: value, flags: 'S' } : { type: value, code: 0, target: '2001:db8:1::20' } }];
    const pdu = createPduFactory({ firstId: 10000 }).build(layers, { born: sim.now, origin: 'r' });
    const tuple = family === 4 ? tupleOf(pdu)! : tupleOf6(pdu)!;
    const api = createWorkerAcl(() => sim);
    const before = JSON.stringify([sim.journal(), sim.trace(0), sim.snapshot()]);
    const decision = api.evaluate('r', 'EDGE', tuple).decision;
    expect(JSON.stringify([sim.journal(), sim.trace(0), sim.snapshot()])).toBe(before);
    dev.applyActions('cli', [{ type: 'request', to: 'acl', req: { kind: 'acl.filter', family, iface: 'GigabitEthernet0/0', dir: 'in', pdu, onPermit: { type: 'consume', pdu } } }], sim.now);
    const counted = dev.tables.get<AclRow>('acl')!.rows().filter((row) => row.lastPdu === pdu.id);
    expect(counted).toHaveLength(1);
    expect(counted[0]).toMatchObject({ family, list: 'EDGE', action: decision.action, seq: decision.seq, matches: 1 });
    expect(counted[0]!.implicit).toBe(decision.implicit);
  });

  it('permits missing and empty lists, keeps namespaces separate and refuses malformed tuples', () => {
    const sim = world(), api = createWorkerAcl(() => sim);
    for (const family of [4, 6] as const) for (const list of ['EMPTY', 'MISSING']) {
      const tuple = { family, proto: 6, src: family === 4 ? '192.0.2.1' : '2001:db8::1', dst: family === 4 ? '192.0.2.2' : '2001:db8::2' };
      expect(api.evaluate('r', list, tuple).decision).toEqual({ action: 'permit', seq: null, trail: [] });
      expect(() => api.evaluate('r', list, { ...tuple, proto: -1 })).toThrow('protocol');
      expect(() => api.evaluate('r', list, { ...tuple, src: 'invalid' })).toThrow('addresses');
    }
    expect(() => api.lists('missing')).toThrow('device');
  });

  it('reads the supplied displayed world on each call, never a cached live configuration', () => {
    const live = world(), past = world();
    expect(live.configure('r', ['no ip access-list extended EDGE']).ok).toBe(true);
    let displayed: Simulation = live;
    const api = createWorkerAcl(() => displayed), tuple = { family: 4 as const, src: '192.0.2.1', dst: '198.51.100.1', proto: 6, dstPort: 443 };
    expect(api.evaluate('r', 'EDGE', tuple).decision.action).toBe('permit');
    displayed = past;
    expect(api.evaluate('r', 'EDGE', tuple).decision.action).toBe('deny');
    expect(api.lists('r').lists.some((list) => list.name === 'EDGE' && list.family === 4)).toBe(true);
  });
});
