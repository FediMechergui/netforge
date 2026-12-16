/** ENARSI branch change. The partner never runs OSPF. */
import type { LabAssertion, ScenarioInfo } from '../../contracts/scenario.js';
import { MASK24, MASK30, PC, ROUTER, configText, device, link, section, topology } from './kit.js';
import { pcConfig } from './templates.js';

const seed = 520;
const first = 'GigabitEthernet0/0', second = 'GigabitEthernet0/1';
const area = '0.0.0.30', site = '192.0.2.0', partner = site + '/24', branch = '10.30.12.1';
// Pin the handoff. A recursive next hop alone could resolve back through the new branch default.
const route = 'ip route ' + site + ' ' + MASK24 + ' ' + second + ' 10.30.14.2';
const exportRoute = 'redistribute static subnets metric 35 metric-type 2 tag 230';
const borderDefault = 'area 30 nssa default-information-originate metric 8 metric-type 2';
const goals = ['Unite area 30', 'Publish only the partner network', 'Translate at the border', 'Provide a return path', 'Withdraw a failed route'];

function iface(port: string, address: string, transit = false, mask = MASK30) {
  return section('interface ' + port, ['ip address ' + address + ' ' + mask, ...(transit ? ['ip ospf network point-to-point'] : []), 'no shutdown']);
}

function build() {
  return topology(seed, [
    device('partner', PC, 'PARTNER', 70, 310, pcConfig('PARTNER', '192.0.2.10', MASK24, '192.0.2.1')),
    device('r4', ROUTER, 'R4', 70, 115, configText([
      ['hostname R4'], iface(first, '10.30.14.2'), iface(second, '192.0.2.1', false, MASK24),
      ['ip route 0.0.0.0 0.0.0.0 10.30.14.1'],
    ])),
    device('r1', ROUTER, 'R1', 285, 115, configText([
      ['hostname R1'], iface(first, branch, true), iface(second, '10.30.14.1'), [route],
      section('router ospf 1', ['router-id 1.1.1.1', 'network 10.30.12.0 0.0.0.3 area 30', 'area 30 stub']),
    ])),
    device('r2', ROUTER, 'R2', 505, 115, configText([
      ['hostname R2'], iface(first, '10.30.12.2', true), iface(second, '10.30.23.1', true),
      section('router ospf 1', ['router-id 2.2.2.2', 'network 10.30.12.0 0.0.0.3 area 30',
        'network 10.30.23.0 0.0.0.3 area 0', 'area 30 nssa translate type7 suppress-fa']),
    ])),
    device('r3', ROUTER, 'R3', 725, 115, configText([
      ['hostname R3'], iface(first, '10.30.23.2', true), iface(second, '198.51.100.1', false, MASK24),
      section('router ospf 1', ['router-id 3.3.3.3', 'network 10.30.23.0 0.0.0.3 area 0', 'default-information originate always']),
    ])),
    device('office', PC, 'OFFICE', 725, 310, pcConfig('OFFICE', '198.51.100.10', MASK24, '198.51.100.1')),
  ], [
    link('partner-edge', 'partner', 'GigabitEthernet0', 'r4', second),
    link('partner-handoff', 'r4', first, 'r1', second),
    link('branch', 'r1', first, 'r2', first),
    link('backbone', 'r2', second, 'r3', first),
    link('office-edge', 'r3', second, 'office', 'GigabitEthernet0'),
  ], goals, 'R1 owns the static partner route. R2 connects area 30 to the backbone. R3 provides the office exit.', { profile: 'P3' });
}

function database(device: string, where: Record<string, string | number | boolean>, exists = true): LabAssertion {
  return { kind: 'table', device, table: 'ospf-lsdb', where: { ...where, active: true }, exists };
}
const metadata = { lsid: site, mask: MASK24, metric: 35, 'external.e2': true, 'external.tag': 230, 'external.forward': branch };
const learned = (device: 'R2' | 'R3'): LabAssertion => ({ kind: 'route', device, source: 'O', destination: '192.0.2.10',
  network: partner, routeType: device === 'R2' ? 'N2' : 'E2', metric: 35, nextHop: device === 'R2' ? branch : '10.30.23.1' });
const exit: LabAssertion = { kind: 'route', device: 'R1', destination: '198.51.100.10', network: '0.0.0.0/0',
  source: 'O', routeType: 'N2', nextHop: '10.30.12.2', metric: 8 };
const withdrawn: LabAssertion[] = [
  database('R2', { type: 7, lsid: site }, false), database('R3', { type: 5, lsid: site }, false),
  ...['R2', 'R3'].map((device): LabAssertion => ({ kind: 'table', device, table: 'rib', where: { key: partner }, exists: false })),
  { kind: 'neighbor', device: 'R1', protocol: 'ospf', neighbor: 'R2', state: 'full' }, exit,
];

export const enarsiOspfNssa: ScenarioInfo = {
  name: 'enarsi-ospf-nssa', title: 'Recover a partner route across an NSSA',
  category: 'ccnp-lab', course: 'Advanced routing and services', topic: 'NSSA translation',
  version: 1, difficulty: 3, labType: 'troubleshoot', estimatedMinutes: 40, seed, objectives: goals, build,
  description: 'Repair a branch area mismatch, trace one static route across the border and check that the core forgets an unreachable partner.',
  instructions: [
    '## Change ticket', '',
    'OFFICE cannot reach PARTNER at 192.0.2.10. R4 belongs to the partner and uses a static default. R3 already serves the office. Change only OSPF process 1 on R1 and R2. Leave the static routes and addresses intact.',
    '',
    '1. Compare the two ends of area 30 with `show ip ospf interface gi0/0` and `show ip protocols`. Use a regular NSSA with summaries. Remove the conflicting stub setting first.',
    '2. On R1 verify the installed static /24. Redistribute static subnets with external metric 35, metric type 2 and tag 230. The default must remain separate. Keep the partner handoff outside OSPF.',
    '3. R2 must translate the partner advertisement automatically. Preserve its original forwarding address, 10.30.12.1. Inspect the existing translation setting and remove suppression. Compare `show ip ospf database nssa-external` on R2 with `show ip ospf database external` on R3.',
    '4. Let R2 originate a type 7 default into area 30 with metric 8 and metric type 2. R1 should still see the 10.30.23.0/30 summary. Keep type 5 advertisements out of the branch.',
    '5. Run to idle. Check both directions of traffic and predict the effect of losing the R1–R4 handoff. The checker disconnects that cable and separately removes the source route in grading copies.',
  ].join('\n'),
  tasks: [
    { id: 'area', title: goals[0]!, description: 'Form the area 30 adjacency and retain the backbone summary.', points: 15,
      assertions: [
        { kind: 'neighbor', device: 'R1', protocol: 'ospf', neighbor: 'R2', state: 'full' },
        { kind: 'table', device: 'R1', table: 'ospf-interfaces', exists: true, where: { port: first, area, areaType: 'nssa', adjacent: 1 } },
        { kind: 'table', device: 'R1', table: 'rib', exists: true, where: { key: '10.30.23.0/30', source: 'O', routeType: 'IA' } },
      ], feedbackOnFail: 'Both peers must agree on the N bit. Keep summary advertisements enabled.' },
    { id: 'export', title: goals[1]!, description: 'R2 learns the tagged route from the original source as O N2.', points: 20,
      assertions: [
        { kind: 'table', device: 'R1', table: 'rib', exists: true, where: { key: partner, source: 'S', nextHop: '10.30.14.2' } },
        database('R2', { type: 7, scope: area, advRouter: '1.1.1.1', options: 8, ...metadata }),
        database('R2', { type: 7, advRouter: '1.1.1.1', lsid: '0.0.0.0' }, false), learned('R2'),
      ], feedbackOnFail: 'Check the source, tag, metric type and propagation bit of the type 7 route.' },
    { id: 'translate', title: goals[2]!, description: 'The backbone receives an external route with the original forwarding address and tag.', points: 25,
      assertions: [
        { kind: 'table', device: 'R2', table: 'ospf-interfaces', exists: true, where: { port: first, nssaTranslator: 'elected' } },
        database('R3', { type: 5, scope: 'as', advRouter: '2.2.2.2', ...metadata }),
        database('R3', { type: 7 }, false), database('R1', { type: 5 }, false), learned('R3'),
      ], feedbackOnFail: 'The translator changes the advertising router. Check whether suppress-fa also changed the forwarding address.' },
    { id: 'return', title: goals[3]!, description: 'R1 uses a local type 7 default and both hosts can reply.', points: 20,
      assertions: [
        database('R1', { type: 7, scope: area, advRouter: '2.2.2.2', lsid: '0.0.0.0', mask: '0.0.0.0', options: 0, metric: 8 }),
        exit, { kind: 'connectivity', from: 'OFFICE', to: 'PARTNER', expect: 'success' },
        { kind: 'connectivity', from: 'PARTNER', to: 'OFFICE', expect: 'success' },
      ], feedbackOnFail: 'R3’s type 5 default cannot enter the NSSA. Originate a separate default at the border.' },
    { id: 'withdraw', title: goals[4]!, description: 'The partner route disappears when the source disappears. Area 30 stays connected.', points: 20,
      assertions: [learned('R2'), learned('R3'),
        { kind: 'connectivity', from: 'OFFICE', to: 'PARTNER', expect: 'fail', after: [{ cut: { a: 'R1', b: 'R4' } }], settleMs: 45_000, then: withdrawn },
        { kind: 'connectivity', from: 'OFFICE', to: 'PARTNER', expect: 'fail', after: [{ config: { device: 'R1', lines: ['no ' + route] } }], settleMs: 45_000, then: withdrawn },
      ], feedbackOnFail: 'Make the advertisement follow the installed static route, including when the handoff fails.' },
  ],
  solution: {
    R1: ['router ospf 1', 'no area 30 stub', 'area 30 nssa', exportRoute, 'exit'],
    R2: ['router ospf 1', 'no area 30 nssa translate type7', borderDefault, 'exit'],
  },
};
