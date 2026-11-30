import { describe, expect, it } from 'vitest';
import { SEC } from '../src/contracts/time.js';
import { createStagedSimulation } from './staged.world.js';
import { startup } from './ospf.harness.js';

/** Jumbo ingress makes the oversized packet reach the forwarding router, where its smaller egress MTU applies. */
function path() {
  const sim = createStagedSimulation({ seed: 1717, stage: 'P3c' });
  sim.addDevice({ id: 'source', name: 'SOURCE', type: 'dcswitch.nfn9k-48', startupConfig: startup([
    ['ip routing'], ['interface Ethernet1/1', ' no switchport', ' ip address 10.1.0.1 255.255.255.0', ' no shutdown'],
    ['ip route 10.2.0.0 255.255.255.0 10.1.0.2'],
  ]) });
  sim.addDevice({ id: 'edge', name: 'EDGE', type: 'dcswitch.nfn9k-48', startupConfig: startup([
    ['ip routing'], ['interface Ethernet1/1', ' no switchport', ' ip address 10.1.0.2 255.255.255.0', ' no shutdown'],
    ['interface Ethernet1/2', ' no switchport', ' ip address 10.2.0.1 255.255.255.0', ' ip mtu 1500', ' no shutdown'],
  ]) });
  sim.addDevice({ id: 'target', name: 'TARGET', type: 'router.nf2911', startupConfig: startup([
    ['interface GigabitEthernet0/0', ' ip address 10.2.0.2 255.255.255.0', ' no shutdown'],
    ['ip route 10.1.0.0 255.255.255.0 10.2.0.1'],
  ]) });
  sim.addLink({ a: { device: 'source', port: 'Ethernet1/1' }, b: { device: 'edge', port: 'Ethernet1/1' } });
  sim.addLink({ a: { device: 'edge', port: 'Ethernet1/2' }, b: { device: 'target', port: 'GigabitEthernet0/0' } });
  sim.runFor(100 * SEC);
  const session = sim.cli.open('source', 'console');
  const ping = (size: number, df: boolean) => {
    const cursor = sim.trace(0).next;
    expect(sim.cli.exec(session, `ping 10.2.0.2 size ${size}${df ? ' df-bit' : ''} repeat 1`).error).toBeUndefined();
    sim.runFor(5 * SEC);
    const events = sim.trace(cursor).events;
    const request = events.find((e) => e.kind === 'pduCreated' && e.device === 'source' && sim.pdu(e.pdu.id)?.layer('icmpv4')?.fields.type === 8);
    expect(request?.kind).toBe('pduCreated');
    if (request?.kind !== 'pduCreated') throw new Error('The console did not originate its echo request.');
    return { events, request, errors: events.filter((e) => e.kind === 'pduCreated' && sim.pdu(e.pdu.id)?.layer('icmpv4')?.fields.type === 3).flatMap((e) => e.kind === 'pduCreated' ? [sim.pdu(e.pdu.id)!] : []) };
  };
  return { sim, ping };
}

describe('P3c MTU and DF acceptance [S17a]', () => {
  it('returns the egress MTU for transit DF traffic, distinguishes unsupported fragmentation, and accepts the exact limit', () => {
    const { sim, ping } = path();
    const oversized = ping(1600, true);
    expect(oversized.events.some((e) => e.kind === 'drop' && e.device === 'edge' && e.pdu.id === oversized.request.pdu.id && e.reason === 'mtu-exceeded')).toBe(true);
    expect(oversized.errors).toHaveLength(1);
    expect(oversized.errors[0]!.layer('icmpv4')?.fields).toMatchObject({ type: 3, code: 4 });
    expect(oversized.errors[0]!.get('icmpv4.unused')).toBe(1500);
    expect(oversized.errors[0]!.get('ipv4.dst')).toBe('10.1.0.1');
    expect(oversized.events.some((e) => e.kind === 'frameRx' && e.device === 'source' && e.pdu.id === oversized.errors[0]!.id)).toBe(true);
    const fragmented = ping(1600, false);
    expect(fragmented.errors).toEqual([]);
    expect(fragmented.events.some((e) => e.kind === 'drop' && e.reason === 'mtu-exceeded' && e.detail?.includes('fragmentation is not simulated'))).toBe(true);
    const fits = ping(1500, true);
    expect(fits.events.some((e) => e.kind === 'frameRx' && e.device === 'target' && e.pdu.id === fits.request.pdu.id)).toBe(true);
    expect(fits.events.filter((e) => e.kind === 'cliOutput').map((e) => e.text).join('')).toContain('!');
    expect(fits.errors).toEqual([]);
    expect(sim.configure('edge', ['interface Ethernet1/2', 'ip mtu 1400']).ok).toBe(true);
    const reduced = ping(1450, true);
    expect(reduced.errors).toHaveLength(1);
    expect(reduced.errors[0]!.get('icmpv4.unused')).toBe(1400);
  });
});
