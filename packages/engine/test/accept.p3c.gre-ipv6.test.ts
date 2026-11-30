import { describe, expect, it } from 'vitest';
import { ETHERTYPE_IPV6, type LayerSpec } from '../src/contracts/pdu.js';
import type { NdRow, TunnelRow } from '../src/contracts/tables.js';
import type { TraceEvent } from '../src/contracts/trace.js';
import { SEC } from '../src/contracts/time.js';
import { INJECTOR_HOST_TYPE, injectFrames, withInjector } from './inject.js';
import { createStagedSimulation } from './staged.world.js';
import { addRouter, GI0, GI1, startup } from './ospf.harness.js';
import { tunnelWorld } from './tunnel.world.js';

const TUN = 'Tunnel0', HOST = 'GigabitEthernet0';
function world(key?: number) {
  const sim = createStagedSimulation({ seed: 3636, stage: 'P3c', factories: withInjector() });
  sim.addDevice({ id: 'sw', name: 'SW', type: 'switch.nfc2960' });
  for (const n of [1, 2]) {
    const other = n === 1 ? 2 : 1;
    addRouter(sim, `r${n}`, `R${n}`, [
      ['ipv6 unicast-routing'],
      [`interface ${GI0}`, ` ip address 10.0.${n}.1 255.255.255.252`, ' no shutdown'],
      [`interface ${GI1}`, ` ipv6 address 2001:db8:${n}::1/64`, ' no shutdown'],
      [`interface ${TUN}`, ` tunnel source ${GI0}`, ` tunnel destination 10.0.${other}.1`, ` ipv6 address 2001:db8:12::${n}/64`, ...(key === undefined ? [] : [` tunnel key ${key}`])],
      [`ip route 0.0.0.0 0.0.0.0 10.0.${n}.2`], [`ipv6 route 2001:db8:${other}::/64 ${TUN}`],
    ]);
    sim.addDevice({ id: `pc${n}`, name: `PC${n}`, type: 'pc.nfpc', startupConfig: startup([[`interface ${HOST}`, ` ipv6 address 2001:db8:${n}::10/64`], [`ipv6 route ::/0 2001:db8:${n}::1`]]) });
    if (n === 1) {
      sim.addLink({ a: { device: 'r1', port: GI1 }, b: { device: 'sw', port: 'FastEthernet0/1' } });
      sim.addLink({ a: { device: 'pc1', port: HOST }, b: { device: 'sw', port: 'FastEthernet0/2' } });
    } else sim.addLink({ a: { device: `r${n}`, port: GI1 }, b: { device: `pc${n}`, port: HOST } });
  }
  addRouter(sim, 'isp', 'ISP', [[`interface ${GI0}`, ' ip address 10.0.1.2 255.255.255.252', ' no shutdown'], [`interface ${GI1}`, ' ip address 10.0.2.2 255.255.255.252', ' no shutdown']]);
  sim.addLink({ a: { device: 'r1', port: GI0 }, b: { device: 'isp', port: GI0 } });
  sim.addLink({ a: { device: 'r2', port: GI0 }, b: { device: 'isp', port: GI1 } });
  sim.addDevice({ id: 'inj', name: 'INJ', type: INJECTOR_HOST_TYPE });
  sim.addLink({ a: { device: 'inj', port: HOST }, b: { device: 'sw', port: 'FastEthernet0/3' } });
  sim.runFor(100 * SEC);
  return sim;
}
const created = (e: TraceEvent): e is Extract<TraceEvent, { kind: 'pduCreated' }> => e.kind === 'pduCreated';

describe('IPv6 over GRE with an IPv4-only provider', () => {
  it('rejects IPv6 on an IPv4 IPsec VTI with an explicit dataplane reason', () => {
    const sim = tunnelWorld({ mode: 'ipsec', stage: 'P3c' });
    for (const n of [1, 2]) {
      expect(sim.configure(`r${n}`, ['ipv6 unicast-routing', `interface ${GI0}`, `ipv6 address 2001:db8:${n}::1/64`, 'exit', `interface ${TUN}`, `ipv6 address 2001:db8:12::${n}/64`, 'exit', `ipv6 route 2001:db8:${3 - n}::/64 ${TUN}`]).ok).toBe(true);
      sim.removeDevice(`pc${n}`);
      sim.addDevice({ id: `pc${n}`, name: `PC${n}`, type: 'pc.nfpc', startupConfig: startup([
        [`interface ${HOST}`, ` ipv6 address 2001:db8:${n}::10/64`], [`ipv6 route ::/0 2001:db8:${n}::1`],
      ]) });
      sim.addLink({ a: { device: `pc${n}`, port: HOST }, b: { device: `r${n}`, port: GI0 } });
    }
    sim.runFor(100 * SEC);
    const session = sim.cli.open('pc1', 'console'), cursor = sim.trace(0).next;
    expect(sim.cli.exec(session, 'ping 2001:db8:2::10').error).toBeUndefined(); sim.runFor(12 * SEC);
    const events = sim.trace(cursor).events;
    expect(events.filter((e) => e.kind === 'cliOutput').map((e) => e.text).join('')).toContain('Sent 5, received 0, lost 5');
    const denied = events.filter((e) => e.kind === 'drop' && e.reason === 'unsupported-ethertype' && e.detail === 'Tunnel0 carries IPv4 only');
    expect(denied).toHaveLength(5);
    expect(events.some((e) => e.kind === 'frameRx' && e.device === 'pc2' && sim.pdu(e.pdu.id)?.get('icmpv6.type') === 128)).toBe(false);
  });
  it('carries IPv4 and IPv6 simultaneously on the same GRE tunnel', () => {
    const sim = world();
    for (const n of [1, 2]) {
      expect(sim.configure(`r${n}`, [`interface ${GI1}`, `ip address 192.168.${n}.1 255.255.255.0`, 'exit', `interface ${TUN}`, `ip address 172.16.12.${n} 255.255.255.252`, 'exit', `ip route 192.168.${3 - n}.0 255.255.255.0 ${TUN}`]).ok).toBe(true);
      expect(sim.configure(`pc${n}`, [`ip address 192.168.${n}.10 255.255.255.0 192.168.${n}.1`]).ok).toBe(true);
    }
    sim.runFor(2 * SEC);
    const protocols = new Set<number>();
    const off = sim.onTrace((event) => {
      if (event.kind !== 'frameTx' || event.from.port !== GI0 || !['r1', 'r2'].includes(event.from.device)) return;
      const protocol = sim.pdu(event.pdu.id)?.layer('gre')?.fields.protocolType;
      if (typeof protocol === 'number') protocols.add(protocol);
    });
    const cursor = sim.trace(0).next;
    for (const [id, target] of [['pc1', '192.168.2.10'], ['pc2', '2001:db8:1::10']]) {
      const session = sim.cli.open(id!, 'console');
      expect(sim.cli.exec(session, `ping ${target}`).error).toBeUndefined();
    }
    sim.runFor(12 * SEC); off();
    const output = sim.trace(cursor).events.filter((e) => e.kind === 'cliOutput').map((e) => e.text).join('');
    expect(output.match(/Sent 5, received 5, lost 0/g)).toHaveLength(2);
    expect([...protocols].sort((a, b) => a - b)).toEqual([0x0800, 0x86dd]);
  });

  it('carries real host ping, bare IPv6 ingress, and DAD without Ethernet neighbor resolution on the tunnel', () => {
    const sim = world();
    expect(sim.device('r1')!.tables.get<TunnelRow>('tunnels')!.get(TUN)).toMatchObject({ state: 'up', ipMtu: 1476 });
    const session = sim.cli.open('pc1', 'console'), cursor = sim.trace(0).next;
    expect(sim.cli.exec(session, 'ping 2001:db8:2::10').error).toBeUndefined(); sim.runFor(12 * SEC);
    const events = sim.trace(cursor).events;
    expect(events.filter((e) => e.kind === 'cliOutput').map((e) => e.text).join('')).toContain('Sent 5, received 5, lost 0');
    const request = events.filter(created).find((e) => e.device === 'pc1' && e.pdu.summary.includes('echo request'))!;
    const packet = sim.pdu(request.pdu.id)!;
    expect(packet.layer('ipv6')?.fields).toMatchObject({ src: '2001:db8:1::10', dst: '2001:db8:2::10', hopLimit: 62 });
    expect(packet.provenance.filter((m) => m.reason === 'TtlDecrement').map((m) => [m.device, m.field])).toEqual([['r1', 'ipv6.hopLimit'], ['isp', 'ipv4.ttl'], ['r2', 'ipv6.hopLimit']]);
    expect(packet.provenance.filter((m) => m.field === 'gre' && m.reason === 'Encapsulate')).toHaveLength(1);
    expect(sim.device('r1')!.tables.get<NdRow>('nd')?.rows().some((r) => r.iface === TUN)).not.toBe(true);
  });
  it('includes the GRE key in the payload MTU and sends ICMPv6 Packet Too Big to the original host', () => {
    const sim = world(7);
    expect(sim.device('r1')!.tables.get<TunnelRow>('tunnels')!.get(TUN)?.ipMtu).toBe(1472);
    const frame = (size: number, seq: number): LayerSpec[] => [
      { proto: 'ethernet', fields: { src: sim.device('inj')!.port(HOST)!.mac, dst: sim.device('r1')!.port(GI1)!.mac, type: ETHERTYPE_IPV6 } },
      { proto: 'ipv6', fields: { src: '2001:db8:1::10', dst: '2001:db8:2::10', hopLimit: 64, nextHeader: 58, trafficClass: 184 } },
      { proto: 'icmpv6', fields: { type: 128, code: 0, id: 7, seq } },
      { proto: 'payload', fields: { data: new Uint8Array(size - 48) } },
    ];
    const cursor = sim.trace(0).next;
    injectFrames(sim, { from: 'inj', port: HOST, frames: [frame(1472, 1), frame(1473, 2), frame(1500, 3)], spacingNs: SEC }); sim.runFor(8 * SEC);
    const events = sim.trace(cursor).events, sent = events.filter(created).filter((e) => e.device === 'inj');
    expect(sent).toHaveLength(3);
    expect(events.some((e) => e.kind === 'frameRx' && e.device === 'pc2' && e.pdu.id === sent[0]!.pdu.id)).toBe(true);
    for (const original of sent.slice(1)) {
      expect(events.filter((e) => e.kind === 'drop' && e.pdu.id === original.pdu.id).map((e) => e.kind === 'drop' ? [e.reason, e.detail] : []), `packet ${original.pdu.id}`).toContainEqual(['mtu-exceeded', 'larger than the tunnel can carry (1472 bytes); fragmentation is not simulated']);
      const error = events.filter(created).map((e) => sim.pdu(e.pdu.id)!).find((p) => p.meta.triggeredBy === original.pdu.id && p.layer('icmpv6')?.fields.type === 2);
      expect(error?.layer('icmpv6')?.fields).toMatchObject({ type: 2, code: 0, mtu: 1472 });
      expect(error?.layer('ipv6')?.fields.dst).toBe('2001:db8:1::10');
    }
  });
  it('deactivates an IPv6 tunnel below 1280 bytes and recovers when its MTU is restored', () => {
    const sim = world();
    expect(sim.configure('r1', [`interface ${TUN}`, 'ip mtu 1279']).ok).toBe(true); sim.runFor(SEC);
    expect(sim.device('r1')!.tables.get<TunnelRow>('tunnels')!.get(TUN)).toMatchObject({ state: 'down', reason: 'ipv6-mtu-too-small' });
    expect(sim.device('r1')!.port(TUN)!.operUp).toBe(false);
    expect(sim.configure('r1', [`interface ${TUN}`, 'ip mtu 1400']).ok).toBe(true); sim.runFor(3 * SEC);
    expect(sim.device('r1')!.tables.get<TunnelRow>('tunnels')!.get(TUN)).toMatchObject({ state: 'up', ipMtu: 1400 });
  });
});
