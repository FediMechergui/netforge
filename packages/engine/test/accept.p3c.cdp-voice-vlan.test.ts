import { describe, expect, it } from 'vitest';
import { SEC } from '../src/contracts/time.js';
import { configText, section } from '../src/sim/scenarios/kit.js';
import { createStagedSimulation } from './staged.world.js';
import { ofKind } from './sim.harness.js';

const HOST = 'GigabitEthernet0';
function world(discovery: 'cdp' | 'lldp') {
  const sim = createStagedSimulation({ seed: 35, stage: 'P3c' });
  const global = discovery === 'lldp' ? [['no cdp run'], ['lldp run']] : [];
  sim.addDevice({ id: 'sw', name: 'SW', type: 'switch.nfc2960', startupConfig: configText([
    ['hostname SW'], ['vlan 10'], ['vlan 30'], ...global,
    section('interface FastEthernet0/1', ['switchport mode access', 'switchport access vlan 10', 'switchport voice vlan 30', 'spanning-tree portfast']),
    section('interface FastEthernet0/2', ['switchport mode trunk', 'switchport trunk allowed vlan 10,30']),
  ]) });
  sim.addDevice({ id: 'phone', name: 'PHONE', type: 'ipphone.nfphone', startupConfig: configText([
    ['hostname PHONE'], ...global, section('interface Vlan1', ['ip address dhcp']),
  ]) });
  sim.addDevice({ id: 'pc', name: 'PC', type: 'pc.nfpc', startupConfig: configText([
    ['hostname PC'], section(`interface ${HOST}`, ['ip address dhcp']),
  ]) });
  sim.addDevice({ id: 'r', name: 'R', type: 'router.nf2911', startupConfig: configText([
    ['hostname R'], section('interface GigabitEthernet0/0', ['no shutdown']),
    ...[10, 30].flatMap((vlan) => [
      section(`interface GigabitEthernet0/0.${vlan}`, [`encapsulation dot1Q ${vlan}`, `ip address 10.0.${vlan}.1 255.255.255.0`]),
      [`ip dhcp excluded-address 10.0.${vlan}.1`],
      section(`ip dhcp pool VLAN${vlan}`, [`network 10.0.${vlan}.0 255.255.255.0`, `default-router 10.0.${vlan}.1`]),
    ]),
  ]) });
  sim.addLink({ id: 'voice', a: { device: 'phone', port: 'FastEthernet0' }, b: { device: 'sw', port: 'FastEthernet0/1' } });
  sim.addLink({ id: 'data', a: { device: 'pc', port: HOST }, b: { device: 'phone', port: 'FastEthernet1' } });
  sim.addLink({ id: 'trunk', a: { device: 'sw', port: 'FastEthernet0/2' }, b: { device: 'r', port: 'GigabitEthernet0/0' } });
  // The router boots after the phone; its trunk completes STP after the phone's first DHCP cycle.
  // Allow the bounded APIPA retry to obtain the lease once the path is forwarding.
  sim.runFor(180 * SEC);
  return sim;
}

describe('learned voice VLAN with real DHCP leases', () => {
  it.each(['cdp', 'lldp'] as const)('%s learns voice VLAN 30, isolates discovery and leases the PC in data VLAN 10', (by) => {
    const sim = world(by);
    expect(sim.device('phone')!.port('Vlan1')!.l3.ipv4?.address).toMatch(/^10\.0\.30\./);
    expect(sim.device('pc')!.port(HOST)!.l3.ipv4?.address).toMatch(/^10\.0\.10\./);
    const frames = ofKind(sim.trace(0).events, 'frameTx').filter((e) => e.from.device === 'phone');
    const dhcp = frames.filter((e) => sim.pdu(e.pdu.id)!.layer('dhcp') !== undefined);
    expect(dhcp.some((e) => e.pdu.vlan === 30)).toBe(true);
    expect(dhcp.some((e) => e.pdu.vlan === undefined)).toBe(true);
    const discovery = ofKind(sim.trace(0).events, 'frameRx').filter((e) => sim.pdu(e.pdu.id)!.layer(by) !== undefined);
    expect(discovery.some((e) => e.device === 'phone')).toBe(true);
    expect(discovery.some((e) => e.device === 'pc')).toBe(false);
    expect(sim.configure('phone', ['voice vlan 20']).ok).toBe(true);
    const cursor = sim.trace(0).next;
    const session = sim.cli.open('phone', 'console'); sim.cli.exec(session, 'ping 10.0.30.1'); sim.runFor(15 * SEC);
    const ownMac = sim.device('phone')!.port('Vlan1')!.mac;
    const own = ofKind(sim.trace(cursor).events, 'frameTx').filter((e) => e.from.device === 'phone' && e.from.port === 'FastEthernet0'
      && sim.pdu(e.pdu.id)!.get('ethernet.src') === ownMac);
    expect(own.length).toBeGreaterThan(0);
    expect(own.every((e) => e.pdu.vlan === 20)).toBe(true);
  });

  it('keeps an unconfigured P2 phone silent even beside an advertising switch', () => {
    const sim = createStagedSimulation({ seed: 35, stage: 'P3c', profile: 'P2' });
    sim.addDevice({ id: 'phone', name: 'PHONE', type: 'ipphone.nfphone' });
    sim.addDevice({ id: 'sw', name: 'SW', type: 'switch.nfc2960' });
    sim.addLink({ a: { device: 'phone', port: 'FastEthernet0' }, b: { device: 'sw', port: 'FastEthernet0/1' } });
    sim.runFor(600 * SEC);
    expect(sim.trace(0).events.filter((e) => e.kind === 'frameTx' && e.from.device === 'phone')).toEqual([]);
  });
});
