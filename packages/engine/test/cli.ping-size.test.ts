import { describe, expect, it } from 'vitest';
import type { PduView } from '../src/contracts/pdu.js';
import { SEC } from '../src/contracts/time.js';
import { IPV4_FLAG_DF } from '../src/protocols/arp.js';
import { createStagedSimulation } from './staged.world.js';

function world() {
  const sim = createStagedSimulation({ seed: 17, stage: 'P3c' });
  sim.addDevice({ id: 'r', type: 'router.nf2911', name: 'R1', startupConfig: 'interface GigabitEthernet0/0\n ip address 10.0.0.1 255.255.255.0\n no shutdown\n' });
  sim.addDevice({ id: 'h', type: 'pc.nfpc', name: 'PC', startupConfig: 'interface GigabitEthernet0\n ip address 10.0.0.2 255.255.255.0\n' });
  sim.addLink({ a: { device: 'r', port: 'GigabitEthernet0/0' }, b: { device: 'h', port: 'GigabitEthernet0' } }); sim.runFor(60 * SEC);
  const router = sim.cli.open('r', 'console'), host = sim.cli.open('h', 'console');
  const run = (line: string, session = router): PduView[] => {
    const cursor = sim.trace(0).next, result = sim.cli.exec(session, line);
    expect(result.error, `${line}: ${result.output}`).toBeUndefined(); sim.runFor(12 * SEC);
    expect(sim.cli.session(session)!.busy).toBe(false);
    return sim.trace(cursor).events.flatMap((e) => {
      if (e.kind !== 'pduCreated' || e.process !== 'icmpv4') return [];
      const pdu = sim.pdu(e.pdu.id);
      return pdu?.get('icmpv4.type') === 8 ? [pdu] : [];
    });
  };
  return { sim, router, host, run };
}

describe('sized IPv4 ping commands', () => {
  it('uses datagram bytes and repeat on NF-OS, in either option order, and sets DF on the wire', () => {
    const w = world();
    for (const line of ['ping 10.0.0.2 size 1200 df-bit repeat 2', 'ping 10.0.0.2 repeat 2 df-bit size 1200']) {
      const packets = w.run(line);
      expect(packets).toHaveLength(2);
      for (const pdu of packets) { expect(pdu.get('ipv4.totalLength')).toBe(1200); expect(pdu.get('ipv4.flags')).toBe(IPV4_FLAG_DF); }
    }
  });
  it('uses payload bytes for host -l and supports -f before or after it', () => {
    const w = world();
    for (const line of ['ping -l 1000 -f 10.0.0.1', 'ping -f -l 1000 10.0.0.1']) {
      const packets = w.run(line, w.host);
      expect(packets).toHaveLength(5);
      for (const pdu of packets) { expect(pdu.get('ipv4.totalLength')).toBe(1028); expect(pdu.get('ipv4.flags')).toBe(IPV4_FLAG_DF); }
    }
    for (const pdu of w.run('ping -l 0 10.0.0.1', w.host)) { expect(pdu.get('ipv4.totalLength')).toBe(28); expect(pdu.get('ipv4.flags')).toBe(0); }
  });
  it('resolves names with the same sized datagrams and repeat count', () => {
    const w = world();
    expect(w.sim.configure('r', ['ip host partner.test 10.0.0.2']).ok).toBe(true);
    const packets = w.run('ping partner.test repeat 2 size 900 df-bit');
    expect(packets).toHaveLength(2);
    for (const pdu of packets) {
      expect(pdu.get('ipv4.dst')).toBe('10.0.0.2');
      expect(pdu.get('ipv4.totalLength')).toBe(900);
      expect(pdu.get('ipv4.flags')).toBe(IPV4_FLAG_DF);
    }
  });
  it('refuses invalid sizes, duplicate options and IPv6 targets without starting a job', () => {
    const w = world();
    for (const line of ['ping 10.0.0.2 size 35', 'ping 10.0.0.2 size 18025', 'ping 10.0.0.2 repeat 0', 'ping 10.0.0.2 repeat 1001', 'ping 10.0.0.2 size 100 size 200', 'ping 2001:db8::2 size 100']) {
      expect(w.sim.cli.exec(w.router, line).error, line).toBeDefined(); expect(w.sim.cli.session(w.router)!.busy).toBe(false);
    }
    expect(w.sim.cli.exec(w.host, 'ping -l 17997 10.0.0.1').error).toBeDefined();
  });

  it('rejects a hostname on a switch without a DNS client before blocking its terminal', () => {
    const sim = createStagedSimulation({ seed: 17, stage: 'P3c' });
    sim.addDevice({ id: 'sw', type: 'switch.nfc2960', name: 'SW' }); sim.runFor(60 * SEC);
    const session = sim.cli.open('sw', 'console');
    expect(sim.cli.exec(session, 'ping example.test size 100').error?.message).toContain('IPv4 address');
    expect(sim.cli.session(session)!.busy).toBe(false);
    expect(sim.cli.exec(session, 'ping 10.0.0.1 size 100').error).toBeUndefined();
  });
});
