import type { ScenarioInfo } from '../../contracts/scenario.js';
import { MASK24, PC, ROUTER, SERVER, configText, device, link, section, topology } from './kit.js';
import { pcConfig, routerConfig } from './templates.js';

const seed = 44109;
const desk = '10.0.1.10', web = '10.0.2.20';
const inside = 'GigabitEthernet0/0', outside = 'GigabitEthernet0/1';
const state = (test: string) => ({
  kind: 'expression' as const,
  source: `device("EDGE").processes.some(p => p.name === "ipv4" && p.state.zones && ${test})`,
});

export const zoneSolution = [
  'zone security STAFF', 'exit',
  'zone security SERVICES', 'exit',
  'class-map type inspect match-any PORTAL',
  'match protocol http', 'match protocol icmp', 'exit',
  'policy-map type inspect VISITS',
  'class type inspect PORTAL', 'inspect', 'exit',
  'class class-default', 'drop log', 'exit', 'exit',
  'zone-pair security OUTBOUND source STAFF destination SERVICES',
  'service-policy type inspect VISITS', 'exit',
  'interface ' + inside, 'zone-member security STAFF', 'exit',
  'interface ' + outside, 'zone-member security SERVICES', 'exit',
];

export const defZones: ScenarioInfo = {
  name: 'def-zones', category: 'security-lab', labType: 'build', course: 'Network defense',
  topic: 'Stateful access control', title: 'Open the staff portal and protect the return path',
  description: 'Place the staff desk and a web server in separate security zones. Allow staff web visits and echo checks, then prove that the server cannot start a new conversation.',
  objectives: [
    'Assign both routed interfaces to the correct zones and attach a directional policy.',
    'Inspect staff HTTP and ICMP while preserving their return traffic.',
    'Block unapproved services and new connections toward the staff desk.',
  ],
  tags: ['security', 'firewall', 'zone pair', 'stateful inspection'], difficulty: 3,
  estimatedMinutes: 30, requires: [PC, ROUTER, SERVER], seed, version: 1,
  instructions: [
    '## Service request',
    '',
    'DESK (10.0.1.10) needs the portal on WEB (10.0.2.20) and a ping check. Both directions are currently open. Routing and the HTTP service are already configured.',
    '',
    '## Set the boundary on EDGE',
    '',
    '1. Create security zones STAFF and SERVICES. Define an inspection class named PORTAL that matches either HTTP or ICMP.',
    '2. In the VISITS inspection policy, inspect PORTAL. Set class-default to drop and log everything else.',
    '3. Create the OUTBOUND zone pair from STAFF to SERVICES. Attach VISITS. Leave the opposite direction without a zone pair.',
    '4. Assign GigabitEthernet0/0 to STAFF and GigabitEthernet0/1 to SERVICES. Adding the first member can interrupt transit until the second is in place.',
    '',
    '## Verify before closing the ticket',
    '',
    'From DESK run `ping 10.0.2.20`. At EDGE run `show policy-map type inspect zone-pair sessions` or open Processes and look for a matching reply. The ICMP entry ages out after ten simulated seconds. Repeat the ping if needed.',
    '',
    'From WEB run `ping 10.0.1.10`. Check the last denial with `show policy-map type inspect zone-pair`. Explain why the first reply could return even though WEB cannot initiate this second ping.',
    '',
    'The grader also opens the HTTP service and tests a different TCP port. It checks where each refused packet stopped and which firewall rule handled it. Grading uses independent copies of the network.',
  ].join('\n'),
  build: () => topology(seed, [
    device('desk', PC, 'DESK', 160, 320, pcConfig('DESK', desk, MASK24, '10.0.1.1')),
    device('edge', ROUTER, 'EDGE', 500, 170, routerConfig('EDGE', [
      {port: inside, address: '10.0.1.1', mask: MASK24}, {port: outside, address: '10.0.2.1', mask: MASK24},
    ], [])),
    device('web', SERVER, 'WEB', 840, 320, configText([
      ['hostname WEB'], section('interface GigabitEthernet0', ['ip address ' + web + ' ' + MASK24]),
      ['ip default-gateway 10.0.2.1', 'ip http server'],
    ])),
  ], [
    link('staff', 'desk', 'GigabitEthernet0', 'edge', inside),
    link('services', 'edge', outside, 'web', 'GigabitEthernet0'),
  ], ['Allow HTTP and echo replies', 'Reject new inbound traffic', 'Read the firewall decision'],
  'EDGE routes between two directly connected networks. Keep addressing and the portal intact.', {profile: 'P3'}),
  tasks: [
    {
      id: 'boundary', points: 20, title: 'Assign the two zones and direction',
      description: 'Bind both EDGE interfaces and attach VISITS to OUTBOUND from STAFF to SERVICES.',
      assertions: [
        state('p.state.zones.members.some(m => m.port === "GigabitEthernet0/0" && m.zone === "STAFF") && p.state.zones.members.some(m => m.port === "GigabitEthernet0/1" && m.zone === "SERVICES")'),
        state('p.state.zones.pairs.some(z => z.name === "OUTBOUND" && z.source === "STAFF" && z.destination === "SERVICES" && z.policy === "VISITS")'),
      ],
      feedbackOnFail: 'Use show zone security and show zone-pair security to check memberships, direction and attachment.',
    },
    {
      id: 'inspect', points: 35, title: 'Admit both types of reply',
      description: 'DESK must receive an echo reply and establish TCP on port 80 through PORTAL inspection.',
      assertions: [
        {kind: 'connectivity', from: 'DESK', to: 'WEB', expect: 'success', then: [
          state('p.state.zones.recent.some(e => e.action === "return" && e.pair === "OUTBOUND" && e.rule === "PORTAL" && e.service === "ICMP 0")'),
        ]},
        {kind: 'connectivity', from: 'DESK', to: 'WEB', proto: 'tcp', port: 80, expect: 'success', then: [
          state('p.state.zones.recent.some(e => e.action === "inspect" && e.rule === "PORTAL" && e.service === "TCP 80") && p.state.zones.recent.some(e => e.action === "return" && e.rule === "PORTAL" && e.src === "10.0.2.20")'),
        ]},
      ],
      hint: 'Match either protocol. A stateless pass leaves the reply without a matching session.',
      feedbackOnFail: 'Check the first matching class in VISITS and inspect both protocols. A successful ping alone does not verify the web service.',
    },
    {
      id: 'limit', points: 20, title: 'Log out-of-scope traffic',
      description: 'An attempt from DESK to reach WEB on port 22 must meet a logged default drop at EDGE.',
      assertions: [
        {kind: 'connectivity', from: 'DESK', to: 'WEB', proto: 'tcp', port: 22, expect: 'fail', droppedAt: 'EDGE', dropReason: 'zone-deny', then: [
          state('p.state.zones.recent.some(e => e.action === "drop" && e.service === "TCP 22" && e.pair === "OUTBOUND" && e.rule === "class-default" && e.logged)'),
        ]},
      ],
      feedbackOnFail: 'Match HTTP precisely. Set drop log on class-default so the denial is visible at EDGE.',
    },
    {
      id: 'inbound', points: 25, title: 'Refuse a new conversation from WEB',
      description: 'Block both an unsolicited echo and a new TCP session at the firewall with no reverse pair.',
      assertions: [
        state('p.state.zones.pairs.some(z => z.name === "OUTBOUND") && !p.state.zones.pairs.some(z => z.source === "SERVICES" && z.destination === "STAFF")'),
        {kind: 'connectivity', from: 'WEB', to: 'DESK', expect: 'fail', droppedAt: 'EDGE', dropReason: 'zone-deny'},
        {kind: 'connectivity', from: 'WEB', to: 'DESK', proto: 'tcp', port: 80, expect: 'fail', droppedAt: 'EDGE', dropReason: 'zone-deny'},
      ],
      feedbackOnFail: 'Return traffic uses the session table. Remove a reverse zone pair and verify that EDGE itself denies both new requests.',
    },
  ],
  solution: {EDGE: zoneSolution},
};
