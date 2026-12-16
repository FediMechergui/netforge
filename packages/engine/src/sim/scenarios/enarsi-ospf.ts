/** ENARSI area boundary. The two real access links fail independently in the grader. */
import type { LabAssertion, LabFault, ScenarioInfo } from '../../contracts/scenario.js';
import { MASK24, MASK30, PC, ROUTER, cable, configText, device, link, section, topology } from './kit.js';
import { pcConfig } from './templates.js';

const objectives = ['Bound type 3 visibility with a source prefix list', 'Cover both access networks with one summary',
  'Retain specific routes and discard unused space', 'Verify metric changes and withdrawal'];
const seed = 517;
const serial = 'Serial0/0/0', left = 'GigabitEthernet0/0', right = 'GigabitEthernet0/1';
const transit = '10.0.12.0/30', admin = '10.50.0.0/24', aggregate = '10.44.0.0/22';
const west = '10.44.0.0/24', east = '10.44.1.0/24';
const westDown: LabFault = { cut: { a: 'R1', aPort: left, b: 'WEST' } };
const eastDown: LabFault = { cut: { a: 'R1', aPort: right, b: 'EAST' } };

function port(name: string, ip: string, mask: string, ...extra: string[]) {
  return section('interface ' + name, ['ip address ' + ip + ' ' + mask, ...extra, 'no shutdown']);
}
function access(name: string, x: number, y: number, base: string) {
  return device(name.toLowerCase(), PC, name, x, y, pcConfig(name, base + '.10', MASK24, base + '.1'));
}
function build() {
  return topology(seed, [
    device('r1', ROUTER, 'R1', 260, 230, configText([
      ['hostname R1'], port(left, '10.44.0.1', MASK24, 'ip ospf cost 3'), port(right, '10.44.1.1', MASK24, 'ip ospf cost 7'),
      port(serial, '10.0.12.1', MASK30, 'clock rate 64000', 'ip ospf cost 2'),
      section('router ospf 1', ['router-id 1.1.1.1', 'network 10.0.12.0 0.0.0.3 area 10', 'network 10.44.0.0 0.0.3.255 area 10',
        'passive-interface ' + left, 'passive-interface ' + right]),
    ])),
    device('r2', ROUTER, 'R2', 490, 230, configText([
      ['hostname R2'], port(serial, '10.0.12.2', MASK30, 'ip ospf cost 2'),
      port(left, '10.0.23.1', MASK30, 'ip ospf network point-to-point'), port(right, '10.50.0.1', MASK24),
      ['ip prefix-list BRANCH seq 5 deny 10.44.1.0/24'], ['ip prefix-list BRANCH seq 10 permit 0.0.0.0/0 le 32'],
      section('router ospf 1', ['router-id 2.2.2.2', 'network 10.0.12.0 0.0.0.3 area 10', 'network 10.50.0.0 0.0.0.255 area 10',
        'network 10.0.23.0 0.0.0.3 area 0', 'passive-interface ' + right,
        'area 0.0.0.10 range 10.44.0.0 255.255.255.0 cost 44', 'area 0.0.0.10 filter-list prefix BRANCH out']),
    ])),
    device('r3', ROUTER, 'R3', 720, 230, configText([
      ['hostname R3'], port(left, '10.0.23.2', MASK30, 'ip ospf network point-to-point'), port(right, '192.0.2.1', MASK24),
      section('router ospf 1', ['router-id 3.3.3.3', 'network 10.0.23.0 0.0.0.3 area 0', 'network 192.0.2.0 0.0.0.255 area 0',
        'passive-interface ' + right]),
    ])),
    access('WEST', 65, 110, '10.44.0'), access('EAST', 65, 350, '10.44.1'),
    access('ADMIN', 490, 40, '10.50.0'), access('CORE', 925, 230, '192.0.2'),
  ], [
    link('west-r1', 'west', 'GigabitEthernet0', 'r1', left), link('east-r1', 'east', 'GigabitEthernet0', 'r1', right),
    cable('r1-r2', 'r1', serial, 'r2', serial, 'serial-dce'), link('r2-r3', 'r2', left, 'r3', left),
    link('admin-r2', 'admin', 'GigabitEthernet0', 'r2', right), link('core-r3', 'core', 'GigabitEthernet0', 'r3', right),
  ], objectives, 'R2 connects area 10 to the backbone. Inspect BRANCH and the area range before changing either.', { profile: 'P3' });
}

function absent(device: string, key: string): LabAssertion {
  return { kind: 'table', device, table: 'rib', where: { key }, exists: false };
}
function discard(metric: number): LabAssertion {
  return { kind: 'table', device: 'R2', table: 'rib', where: { key: aggregate, source: 'O', discard: true, metric }, exists: true };
}
function learned(key: string, metric: number): LabAssertion {
  return { kind: 'table', device: 'R3', table: 'rib', where: { key, source: 'O', routeType: 'IA', nextHop: '10.0.23.1', metric }, exists: true };
}
function component(key: string, metric: number): LabAssertion {
  return { kind: 'table', device: 'R2', table: 'rib', where: { key, source: 'O', nextHop: '10.0.12.1', metric }, exists: true };
}

export const enarsiOspfSummary: ScenarioInfo = {
  name: 'enarsi-ospf-summary', title: 'Repair a branch summary that hides the wrong network',
  category: 'ccnp-lab', course: 'Advanced routing and services', topic: 'OSPF areas and type 3 filtering',
  labType: 'troubleshoot', version: 1, difficulty: 3, estimatedMinutes: 35, seed, objectives, build,
  description: 'Restore two branch LANs, keep the management prefix inside area 10 and withdraw the aggregate when its final component disappears.',
  instructions: [
    '## Change request', '',
    'R1 serves WEST and EAST in area 10. R2 is the area border router. R3 serves CORE in area 0. Only change the route policy on R2. Keep both adjacencies and all interface costs.',
    '', '## Inspect before editing', '',
    '1. Let routing settle. Compare `show ip route ospf` on R2 and R3. On R2 inspect `show ip protocols` and `show ip prefix-list BRANCH`. Test EAST using `show ip prefix-list BRANCH 10.44.1.0/24`. Which entry wins?',
    '2. Repair the BRANCH outbound filter on area 10. Permit both access prefixes and the serial transit network. Withhold 10.50.0.0/24 from the backbone. ADMIN must still work from the branch. The checker removes the filter in a copy to verify that it alone controls the announcement.',
    '3. Replace the narrow range and its fixed cost. Advertise exactly 10.44.0.0/22 with an automatic cost. R2 must keep both /24 routes and discard uncovered space. Inspect `show ip route 10.44.2.10` on R2.',
    '4. On R3 compare the type 3 metric in `show ip ospf database summary` with the installed cost. Ping both branch hosts from CORE.',
    '5. Predict each single access-link failure and the loss of both. The checker tests these in separate copies. Keep all cables connected for submission.',
  ].join('\n'),
  tasks: [
    { id: 'export', title: 'Keep management inside area 10', points: 20,
      description: 'The serial link stays visible from the backbone. Management stays reachable inside the branch.',
      assertions: [learned(transit, 3), absent('R3', admin),
        { kind: 'connectivity', from: 'WEST', to: 'ADMIN', expect: 'success' },
        { kind: 'connectivity', from: 'CORE', to: 'ADMIN', expect: 'fail' },
        { kind: 'connectivity', from: 'CORE', to: 'ADMIN', expect: 'success', settleMs: 45_000,
          after: [{ config: { device: 'R2', lines: ['router ospf 1', ' no area 10 filter-list prefix BRANCH out'] } }],
          then: [learned(admin, 2)], feedback: 'The BRANCH filter should be the only reason the management route is absent.' }] },
    { id: 'coverage', title: 'Advertise one inter-area route', points: 25,
      description: 'The backbone has the exact aggregate at cost 10 and no component announcements. Both hosts reply.',
      assertions: [learned(aggregate, 10), absent('R3', west), absent('R3', east),
        { kind: 'connectivity', from: 'CORE', to: 'WEST', expect: 'success' },
        { kind: 'connectivity', from: 'CORE', to: 'EAST', expect: 'success' }] },
    { id: 'discard', title: 'Protect unused addresses at the border', points: 15,
      description: 'Both intra-area paths beat the local /22 discard. The discard belongs to OSPF.',
      assertions: [component(west, 5), component(east, 9), discard(9)] },
    { id: 'survive', title: 'Follow the surviving component', points: 25, dependsOn: ['coverage', 'discard'],
      description: 'The cost falls when EAST disappears. The prefix survives if only EAST remains.',
      assertions: [
        { kind: 'connectivity', from: 'CORE', to: 'WEST', expect: 'success', after: [eastDown], settleMs: 45_000,
          then: [learned(aggregate, 6), discard(5), absent('R2', east), absent('R3', west)] },
        { kind: 'connectivity', from: 'CORE', to: 'EAST', expect: 'success', after: [westDown], settleMs: 45_000,
          then: [learned(aggregate, 10), discard(9), absent('R2', west), absent('R3', east)] },
      ] },
    { id: 'withdraw', title: 'Withdraw the final summary and discard', points: 15, dependsOn: ['survive', 'export'],
      description: 'When both access links fail, the serial route remains. Neither an aggregate nor a discard remains.',
      assertions: [{ kind: 'connectivity', from: 'R3', to: 'R2', expect: 'success', after: [westDown, eastDown], settleMs: 45_000,
        then: [learned(transit, 3), absent('R2', aggregate), absent('R3', aggregate), absent('R3', admin)] }] },
  ],
  solution: {
    R2: ['no ip prefix-list BRANCH seq 5', 'ip prefix-list BRANCH seq 5 deny 10.50.0.0/24', 'router ospf 1',
      'no area 10 range 10.44.0.0 255.255.255.0', 'area 10 range 10.44.0.0 255.255.252.0', 'exit'],
  },
};
