/** ENCOR exercise on the two directions of an area border. */
import type { LabAssertion, LabFault, ScenarioInfo } from '../../contracts/scenario.js';
import { MASK24, MASK30, PC, ROUTER, cable, configText, device, link, section, topology } from './kit.js';
import { pcConfig } from './templates.js';

const seed = 518;
const serial = 'Serial0/0/0', first = 'GigabitEthernet0/0', second = 'GigabitEthernet0/1';
const goals = ['Agree on area type', 'Replace external and inter-area routes with a default', 'Summarize the two floors', 'Verify partial and complete withdrawal'];
const summary = '172.20.8.0/23', downstairs = '172.20.8.0/24', upstairs = '172.20.9.0/24';
const service = '172.22.20.0/24', transit = '10.1.12.0/30';
const cutLower: LabFault = { cut: { a: 'R1', aPort: first, b: 'LOWER' } };
const cutUpper: LabFault = { cut: { a: 'R1', aPort: second, b: 'UPPER' } };
const stubRoute = '0.0.0.0/0';

function iface(name: string, address: string, mask: string, cost: number, ...lines: string[]) {
  return section('interface ' + name, ['ip address ' + address + ' ' + mask, 'ip ospf cost ' + cost, ...lines, 'no shutdown']);
}
function host(name: string, x: number, y: number, base: string) {
  return device(name.toLowerCase(), PC, name, x, y, pcConfig(name, base + '.10', MASK24, base + '.1'));
}
function build() {
  return topology(seed, [
    host('LOWER', 60, 90, '172.20.8'), host('UPPER', 60, 340, '172.20.9'),
    device('r1', ROUTER, 'R1', 250, 215, configText([
      ['hostname R1'], iface(first, '172.20.8.1', MASK24, 4), iface(second, '172.20.9.1', MASK24, 8),
      iface(serial, '10.1.12.1', MASK30, 3, 'clock rate 64000'),
      section('router ospf 1', ['router-id 1.1.1.1', 'network 172.20.8.0 0.0.1.255 area 20',
        'network 10.1.12.0 0.0.0.3 area 20', 'passive-interface ' + first, 'passive-interface ' + second]),
    ])),
    device('r2', ROUTER, 'R2', 480, 215, configText([
      ['hostname R2'], iface(serial, '10.1.12.2', MASK30, 2),
      iface(first, '10.1.23.1', MASK30, 1, 'ip ospf network point-to-point'),
      section('router ospf 1', ['router-id 2.2.2.2', 'network 10.1.12.0 0.0.0.3 area 20', 'network 10.1.23.0 0.0.0.3 area 0']),
    ])),
    device('r3', ROUTER, 'R3', 710, 215, configText([
      ['hostname R3'], iface(first, '10.1.23.2', MASK30, 1, 'ip ospf network point-to-point'),
      iface(second, '172.22.20.1', MASK24, 1),
      section('router ospf 1', ['router-id 3.3.3.3', 'network 10.1.23.0 0.0.0.3 area 0',
        'network 172.22.20.0 0.0.0.255 area 0', 'passive-interface ' + second, 'default-information originate always']),
    ])),
    host('LIBRARY', 925, 215, '172.22.20'),
  ], [
    link('lower-r1', 'lower', 'GigabitEthernet0', 'r1', first), link('upper-r1', 'upper', 'GigabitEthernet0', 'r1', second),
    cable('r1-r2', 'r1', serial, 'r2', serial, 'serial-dce'), link('r2-r3', 'r2', first, 'r3', first),
    link('library-r3', 'library', 'GigabitEthernet0', 'r3', second),
  ], goals, 'Area 20 has two floors and a single exit at R2. The library and R3 are in area 0.', { profile: 'P3' });
}

const absent = (device: string, key: string): LabAssertion => ({ kind: 'table', device, table: 'rib', where: { key }, exists: false });
const fromBorder = (key: string, metric: number): LabAssertion =>
  ({ kind: 'table', device: 'R3', table: 'rib', where: { key, routeType: 'IA', source: 'O', nextHop: '10.1.23.1', metric }, exists: true });
const branchDefault: LabAssertion = { kind: 'table', device: 'R1', table: 'rib',
  where: { key: stubRoute, source: 'O', routeType: 'IA', nextHop: '10.1.12.2', metric: 15 }, exists: true };
const backboneExternal: LabAssertion = { kind: 'table', device: 'R2', table: 'ospf-lsdb',
  where: { type: 5, advRouter: '3.3.3.3', lsid: '0.0.0.0' }, exists: true };

export const encorOspfAreas: ScenarioInfo = {
  name: 'encor-ospf-areas', title: 'Give two floors one exit to the library',
  category: 'ccnp-lab', course: 'Enterprise core', topic: 'OSPF area types',
  labType: 'build', version: 1, difficulty: 3, estimatedMinutes: 30, seed, objectives: goals, build,
  description: 'Turn area 20 into a totally stubby area and summarize both floor networks toward the backbone.',
  instructions: [
    '## A single way out', '',
    'The two floors already reach LIBRARY at 172.22.20.10. The school wants fewer routing entries on R1 and one return route on R3. Change OSPF process 1 on R1 and R2 only. Preserve addresses, link costs, R3’s external default and the backbone.',
    '',
    '1. Compare `show ip ospf database` with `show ip route ospf` on R1. Find the external default and the library network before changing anything.',
    '2. Make area 20 a stub on R1 and R2. Inspect the neighbor state between the two edits. After both edits, look for an inter-area default and a separate route to the library.',
    '3. On R2 suppress the other summaries sent into area 20. Set the advertised default cost to 12. R1 pays 3 to reach R2, so its installed default should cost 15.',
    '4. On R2 summarize the two floors into 172.20.8.0/23 with a metric that follows the remaining networks. R3 must still see the serial network separately.',
    '5. From each floor ping LIBRARY. Predict the effects of losing UPPER, then losing both floors. Leave the cables connected. The checker performs those changes in disposable copies.',
  ].join('\n'),
  tasks: [
    { id: 'boundary', title: 'Agree on a stub area', points: 20,
      description: 'Both adjacencies are full. R2 retains R3’s external LSA while area 20 has neither type 4 nor type 5.',
      assertions: [
        { kind: 'neighbor', device: 'R1', protocol: 'ospf', neighbor: 'R2', state: 'full' },
        { kind: 'neighbor', device: 'R2', protocol: 'ospf', neighbor: 'R3', state: 'full' },
        { kind: 'fact', device: 'R1', fact: 'ospf.lsdbSynced', subject: '20', equals: true },
        { kind: 'table', device: 'R1', table: 'ospf-lsdb', where: { type: 1, advRouter: '2.2.2.2', scope: '0.0.0.20', options: 0 }, exists: true },
        { kind: 'table', device: 'R1', table: 'ospf-lsdb', where: { type: 4 }, exists: false },
        { kind: 'table', device: 'R1', table: 'ospf-lsdb', where: { type: 5 }, exists: false }, backboneExternal,
      ] },
    { id: 'default', title: 'Use the border default', points: 25, dependsOn: ['boundary'],
      description: 'R1 has an inter-area default at cost 15 and no specific library or backbone route. Both floors reach the library.',
      assertions: [
        branchDefault, absent('R1', service), absent('R1', '10.1.23.0/30'),
        { kind: 'table', device: 'R1', table: 'ospf-lsdb',
          where: { type: 3, lsid: '0.0.0.0', mask: '0.0.0.0', metric: 12, advRouter: '2.2.2.2' }, exists: true },
        { kind: 'connectivity', from: 'LOWER', to: 'LIBRARY', expect: 'success' },
        { kind: 'connectivity', from: 'UPPER', to: 'LIBRARY', expect: 'success' },
        { kind: 'connectivity', from: 'LOWER', to: 'LIBRARY', expect: 'success', settleMs: 45_000,
          after: [{ config: { device: 'R2', lines: ['router ospf 1', ' no area 20 stub no-summary'] } }],
          then: [branchDefault, { kind: 'table', device: 'R1', table: 'rib', where: { key: service, source: 'O', routeType: 'IA', metric: 5 }, exists: true }],
          feedback: 'Reverting just no-summary on R2 should restore an inter-area route to the library.' },
      ] },
    { id: 'return', title: 'Combine the return routes', points: 25,
      description: 'R3 has one /23 at cost 11, the serial route and no floor specifics. R2 has the local discard.',
      assertions: [fromBorder(summary, 11), fromBorder(transit, 3), absent('R3', downstairs), absent('R3', upstairs),
        { kind: 'table', device: 'R2', table: 'rib', where: { key: summary, source: 'O', discard: true, metric: 10 }, exists: true },
        { kind: 'connectivity', from: 'LIBRARY', to: 'UPPER', expect: 'success' }] },
    { id: 'outage', title: 'Track the last reachable floor', points: 30, dependsOn: ['return', 'default'],
      description: 'Losing UPPER changes the cost to 7. Losing both floors removes the aggregate. The stub still has its exit.',
      assertions: [
        { kind: 'connectivity', from: 'LIBRARY', to: 'LOWER', expect: 'success', after: [cutUpper], settleMs: 45_000,
          then: [fromBorder(summary, 7), absent('R2', upstairs), branchDefault] },
        { kind: 'connectivity', from: 'R1', to: 'LIBRARY', expect: 'success', after: [cutUpper, cutLower], settleMs: 45_000,
          then: [absent('R3', summary), absent('R2', summary), fromBorder(transit, 3), branchDefault, backboneExternal] },
      ] },
  ],
  solution: {
    R1: ['router ospf 1', 'area 20 stub', 'exit'],
    R2: ['router ospf 1', 'area 20 stub no-summary', 'area 20 default-cost 12', 'area 20 range 172.20.8.0 255.255.254.0', 'exit'],
  },
};
