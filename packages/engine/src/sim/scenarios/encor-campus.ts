import type { LabAssertion, ScenarioInfo } from '../../contracts/scenario.js';
import { ccna2HsrpGateway } from './ccna2/fhrp.js';
import { MASK24, PC, SWITCH, accessPort, configText, device, link, section, topology, trunkPort, vlanSections } from './kit.js';
import { pcConfig } from './templates.js';

const userPort = 'GigabitEthernet0/0';
const uplink = 'GigabitEthernet0/1';
const virtual = '192.168.10.1';
const gateway = (device: string, state: 'active' | 'standby'): LabAssertion =>
  ({ kind: 'fhrp', device, iface: userPort, group: 10, virtualIp: virtual, state });
const boundary = ['Preserve staff access', 'Separate the guest room', 'Survive loss of either router', 'Handle loss of the primary uplink'];

export const encorCampusDesign: ScenarioInfo = {
  name: 'encor-campus-design', title: 'Protect the campus service boundary', topic: 'Campus architecture', category: 'ccnp-lab',
  course: 'Enterprise core', labType: 'build', estimatedMinutes: 35, seed: 515, version: 1, difficulty: 3, objectives: boundary,
  description: 'Separate two classrooms sharing an address plan, then keep a staff service reachable through a router outage and an independent link failure.',
  instructions: [
    '## The campus plan',
    'The staff PC1 must reach SRV at 192.168.20.100. The training room uses two local PCs, PC2 and GUEST, with addresses from the same 192.168.10.0/24 plan as staff. Training users may reach each other only. Readdressing the hosts and adding a guest gateway are outside this change.',
    'On SW1 trace FastEthernet0/1 through 0/3. PC1 uses port 1. Put both training-room ports in access VLAN 30, named TRAINING. Leave the two router links and PC1 together in the existing staff VLAN. Verify that the two training PCs can communicate and that neither can reach PC1 or SRV.',
    '## Two failure domains',
    'PC1 already uses 192.168.10.1. Complete HSRP version 2 group 10 on R1 GigabitEthernet0/0. Set priority 110 and enable preemption. R2 has priority 100 and also needs preemption. The service network uses a separate, preconfigured group 20. Preserve it.',
    'A router can still answer gateway hellos while its service link is down. Track the line protocol of R1 GigabitEthernet0/1 using object 1. Lower group 10 priority by 30 on failure. Compare the normal state with the result of losing just this link. Inspect show standby brief and show track.',
    'Check my work tests independent copies of the network with either router powered off and the preferred uplink disconnected. It also checks the guest boundary after a failure. SW1 and SW2 remain shared dependencies in this design.',
  ].join('\n\n'),
  build() {
    const base = ccna2HsrpGateway.build();
    const devices = base.devices.map(item => {
      if (item.name === 'PC1') return { ...item, config: pcConfig('PC1', '192.168.10.10', MASK24, virtual) };
      if (item.name === 'PC2') return { ...item, config: pcConfig('PC2', '192.168.10.11', MASK24, virtual) };
      if (item.name === 'SW1') return { ...item, config: configText([
        ['hostname SW1'], ...vlanSections([{ id: 30, name: 'TRAINING' }]),
        ...['FastEthernet0/1', 'FastEthernet0/2', 'FastEthernet0/3', 'GigabitEthernet0/1', 'GigabitEthernet0/2']
          .map(port => accessPort(port, 1, { portfast: true })),
      ]) };
      return item;
    });
    devices.push(device('guest', PC, 'GUEST', 270, 490, pcConfig('GUEST', '192.168.10.12', MASK24, virtual)));
    return topology(515, devices, [...base.links, link('l_guest', 'guest', 'GigabitEthernet0', 'sw1', 'FastEthernet0/3')], boundary,
      'SW1 serves staff and an isolated training room. The two routed paths terminate on SW2. Only the staff segment has a gateway.', { profile: 'P3' });
  },
  tasks: [
    { id: 'staff', title: boundary[0]!, description: 'R1 owns the virtual address under normal conditions. PC1 uses that address to reach SRV.', points: 20,
      assertions: [gateway('R1', 'active'), gateway('R2', 'standby'),
        { kind: 'fhrp', device: 'R1', iface: userPort, group: 10, priority: 110, preempt: true },
        { kind: 'fhrp', device: 'R2', iface: userPort, group: 10, preempt: true },
        { kind: 'route', device: 'PC1', destination: '192.168.20.100', network: '0.0.0.0/0', nextHop: virtual },
        { kind: 'connectivity', from: 'PC1', to: 'SRV', expect: 'success' }] },
    { id: 'isolate', title: boundary[1]!, description: 'Use VLAN 30 for the training pair and preserve local connectivity without a path to staff or services.', points: 30,
      assertions: [
        { kind: 'vlan', device: 'SW1', vlan: 30, name: 'TRAINING', accessPorts: ['FastEthernet0/2', 'FastEthernet0/3'], match: 'exactly' },
        { kind: 'connectivity', from: 'PC2', to: 'GUEST', expect: 'success' },
        ...['PC2', 'GUEST'].flatMap(from => ['PC1', 'SRV'].map((to): LabAssertion => ({ kind: 'connectivity', from, to, expect: 'fail' }))),
      ], feedbackOnFail: 'Powering off a training PC also breaks its required local conversation. Check both access ports.' },
    { id: 'routers', title: boundary[2]!, description: 'Both independent router failures preserve service and the training boundary.', points: 25,
      assertions: ['R1', 'R2'].flatMap((lost): LabAssertion[] => [
        { kind: 'connectivity', from: 'PC1', to: 'SRV', expect: 'success', after: [{ powerOff: lost }], then: [gateway(lost === 'R1' ? 'R2' : 'R1', 'active')] },
        { kind: 'connectivity', from: 'PC2', to: 'SRV', expect: 'fail', after: [{ powerOff: lost }] },
      ]) },
    { id: 'path', title: boundary[3]!, description: 'R1 stays powered, reduces its priority to 80, and yields the client gateway to R2.', points: 25,
      assertions: [{ kind: 'connectivity', from: 'PC1', to: 'SRV', expect: 'success', after: [{ shutdown: { device: 'R1', port: uplink } }],
        then: [gateway('R2', 'active'), { kind: 'fhrp', device: 'R1', iface: userPort, group: 10, priority: 80 }] }],
      feedbackOnFail: 'Check that the decrement puts R1 below its peer and R2 can preempt the still-running gateway.' },
  ],
  solution: {
    SW1: ['interface range FastEthernet0/2 - 3', 'switchport access vlan 30', 'exit'],
    R1: [...ccna2HsrpGateway.solution!.R1!, 'track 1 interface GigabitEthernet0/1 line-protocol', 'interface ' + userPort, 'standby 10 track 1 decrement 30', 'exit'],
    R2: ['interface ' + userPort, 'standby 10 preempt', 'exit'],
  },
};

const members = ['GigabitEthernet0/1', 'GigabitEthernet0/2'];
const trunk = 'Port-channel1';
const towardA = 'FastEthernet0/23';
const towardB = 'FastEthernet0/24';
const segments = [{ id: 10, name: 'OFFICE' }, { id: 20, name: 'LAB' }];
const goals = ['Restore both channel members', 'Carry both VLANs end to end', 'Place each VLAN root and alternate', 'Prove recovery at two failure scales'];

function distribution(name: 'DS1' | 'DS2') {
  const active = name === 'DS1';
  return configText([
    ['hostname ' + name], ...vlanSections(segments),
    accessPort('FastEthernet0/1', active ? 20 : 10, { portfast: true }),
    trunkPort(towardA, { allowed: '10,20' }),
    trunkPort(trunk, { allowed: '10,20' }),
    ...members.map((member, index) => section('interface ' + member, [
      !active && index === 1 ? 'switchport mode access' : 'switchport mode trunk',
      'switchport trunk allowed vlan 10,20', 'channel-group 1 mode ' + (active ? 'active' : 'passive'),
    ])),
  ]);
}
const permitBoth = (device: string, port: string): LabAssertion => ({ kind: 'switchport', device, port, mode: 'trunk', allowedVlans: [10, 20] });
const bundle = (device: string, bundled = members): LabAssertion => ({ kind: 'etherchannel', device, group: 1, protocol: 'lacp', up: true, bundled });

export const encorCampusSwitching: ScenarioInfo = {
  name: 'encor-campus-switching', title: 'Repair the distribution triangle', topic: 'Campus switching', category: 'ccnp-lab',
  course: 'Enterprise core', labType: 'troubleshoot', estimatedMinutes: 38, seed: 516, version: 1, difficulty: 3, objectives: goals,
  description: 'Repair a suspended link and a pruned VLAN, then verify the different recovery paths for a lost member and a lost distribution bundle.',
  instructions: [
    '## Distribution change window',
    'DS1 and DS2 form LACP Port-channel1 using both GigabitEthernet ports. The access switch AS1 reaches DS1 on FastEthernet0/23 and DS2 on FastEthernet0/24. Both distribution switches use FastEthernet0/23 toward AS1. The only VLANs permitted on the trunks are 10 and 20.',
    'One passive member on DS2 has incompatible switchport settings. Compare show etherchannel summary with the logical trunk and correct the member. Find the pruned VLAN on the AS1 trunk toward DS2. Confirm PC1 reaches PC3 in VLAN 10 and PC2 reaches PC4 in VLAN 20.',
    '## Traffic engineering',
    'Make DS1 primary root for VLAN 10 and secondary for 20. Make DS2 primary for 20 and secondary for 10. Use show spanning-tree vlan 10 and repeat for 20. AS1 should forward directly to each root and block its other path in that VLAN. Keep all cables connected.',
    '## Test the failure boundary',
    'Predict the remaining channel member after DS1 GigabitEthernet0/1 fails. Then consider the loss of the full channel. In that case AS1 must forward both uplinks after spanning tree converges. Check my work tests both outages on separate copies and leaves your network intact.',
  ].join('\n\n'),
  build: () => topology(516, [
    device('ds1', SWITCH, 'DS1', 245, 115, distribution('DS1')),
    device('ds2', SWITCH, 'DS2', 600, 115, distribution('DS2')),
    device('as1', SWITCH, 'AS1', 420, 300, configText([
      ['hostname AS1'], ...vlanSections(segments), trunkPort(towardA, { allowed: '10,20' }), trunkPort(towardB, { allowed: '10' }),
      accessPort('FastEthernet0/1', 10, { portfast: true }), accessPort('FastEthernet0/2', 20, { portfast: true }),
    ])),
    device('pc1', PC, 'PC1', 260, 440, pcConfig('PC1', '192.168.10.11', MASK24)),
    device('pc2', PC, 'PC2', 580, 440, pcConfig('PC2', '192.168.20.12', MASK24)),
    device('pc3', PC, 'PC3', 780, 115, pcConfig('PC3', '192.168.10.13', MASK24)),
    device('pc4', PC, 'PC4', 65, 115, pcConfig('PC4', '192.168.20.14', MASK24)),
  ], [
    ...members.map((port, i) => link('bundle-' + i, 'ds1', port, 'ds2', port)),
    link('access-a', 'as1', towardA, 'ds1', towardA), link('access-b', 'as1', towardB, 'ds2', towardA),
    link('office-a', 'pc1', 'GigabitEthernet0', 'as1', 'FastEthernet0/1'), link('lab-a', 'pc2', 'GigabitEthernet0', 'as1', 'FastEthernet0/2'),
    link('office-b', 'pc3', 'GigabitEthernet0', 'ds2', 'FastEthernet0/1'), link('lab-b', 'pc4', 'GigabitEthernet0', 'ds1', 'FastEthernet0/1'),
  ], goals, 'A dual-homed access switch and two distribution switches joined by an LACP trunk. OFFICE and LAB use different roots.', { profile: 'P3' }),
  tasks: [
    { id: 'bundle', title: goals[0]!, description: 'Both ends negotiate LACP with two trunk members and a forwarding logical port.', points: 25,
      assertions: ['DS1', 'DS2'].flatMap((name): LabAssertion[] => [bundle(name), ...members.map(port => permitBoth(name, port)),
        { kind: 'stp', device: name, vlan: 10, port: trunk, state: 'forwarding' }]),
      feedbackOnFail: 'Compare member modes and allowed VLANs with the logical interface at both ends.' },
    { id: 'transport', title: goals[1]!, description: 'Admit exactly VLANs 10 and 20 on both access uplinks and reach each peer.', points: 20,
      assertions: [permitBoth('AS1', towardA), permitBoth('AS1', towardB), permitBoth('DS1', towardA), permitBoth('DS2', towardA),
        { kind: 'connectivity', from: 'PC1', to: 'PC3', expect: 'success' }, { kind: 'connectivity', from: 'PC2', to: 'PC4', expect: 'success' }] },
    { id: 'trees', title: goals[2]!, description: 'AS1 uses the direct root-facing uplink per VLAN and blocks the opposite uplink.', points: 25,
      assertions: [10, 20].flatMap((vlan): LabAssertion[] => [
        { kind: 'stp', device: 'AS1', vlan, rootBridge: vlan === 10 ? 'DS1' : 'DS2', port: vlan === 10 ? towardA : towardB, role: 'root', state: 'forwarding' },
        { kind: 'stp', device: 'AS1', vlan, port: vlan === 10 ? towardB : towardA, role: 'alternate', state: 'blocking' },
      ]) },
    { id: 'outages', title: goals[3]!, description: 'Retain one working member immediately and restore transit through AS1 after both members are lost.', points: 30,
      assertions: [
        { kind: 'connectivity', from: 'PC1', to: 'PC3', expect: 'success', after: [{ shutdown: { device: 'DS1', port: members[0]! } }], settleMs: 1000,
          then: [bundle('DS1', [members[1]!]), bundle('DS2', [members[1]!])] },
        ...[10, 20].map((vlan): LabAssertion => ({
          kind: 'connectivity', from: vlan === 10 ? 'PC1' : 'PC2', to: vlan === 10 ? 'PC3' : 'PC4', expect: 'success',
          after: members.map(port => ({ shutdown: { device: 'DS1', port } })), settleMs: 55000,
          then: [towardA, towardB].map((port): LabAssertion => ({ kind: 'stp', device: 'AS1', vlan, port, state: 'forwarding' })),
        })),
      ], feedbackOnFail: 'A healthy single member carries the channel without a new tree. After total channel loss, each VLAN needs both AS1 trunks.' },
  ],
  solution: {
    DS1: ['spanning-tree vlan 10 priority 4096', 'spanning-tree vlan 20 priority 8192'],
    DS2: ['interface GigabitEthernet0/2', 'switchport mode trunk', 'exit', 'spanning-tree vlan 20 priority 4096', 'spanning-tree vlan 10 priority 8192'],
    AS1: ['interface FastEthernet0/24', 'switchport trunk allowed vlan 10,20', 'exit'],
  },
};
