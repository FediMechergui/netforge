import type { LabAssertion, ScenarioInfo } from '../../contracts/scenario.js';
import { MASK24, PC, SERVER, SWITCH, configText, device, link, section, topology } from './kit.js';
import { pcConfig } from './templates.js';

const seed = 44110;
const NGFW = 'firewall.nfngfw1120';
const profile = 'STAFF-WEB';
const portal = '10.0.2.20';
const archive = '10.0.2.30';
const gateway = configText([
  ['hostname EDGE'],
  ['zone security STAFF'], ['zone security SERVICES'],
  section('class-map type inspect match-any PORTAL', ['match protocol http', 'match protocol icmp']),
  section('policy-map type inspect VISITS', ['class type inspect PORTAL', ' inspect', 'class class-default', ' drop log']),
  section('zone-pair security OUTBOUND source STAFF destination SERVICES', ['service-policy type inspect VISITS']),
  section('interface GigabitEthernet1/1', ['ip address 10.0.1.1 ' + MASK24, 'zone-member security STAFF', 'no shutdown']),
  section('interface GigabitEthernet1/2', ['ip address 10.0.2.1 ' + MASK24, 'zone-member security SERVICES', 'no shutdown']),
]);
const server = (name: string, ip: string, pages: string[]) => configText([
  ['hostname ' + name],
  section('interface GigabitEthernet0', ['ip address ' + ip + ' ' + MASK24]),
  ['ip default-gateway 10.0.2.1', 'ip http server', ...pages.map(p => 'ip http page ' + p)],
]);

type Request = Extract<LabAssertion, {kind: 'webRequest'}>;
function request(sequence: number | 'implicit', path: string, options: Partial<Request> = {}): Request {
  return {
    kind: 'webRequest', from: 'DESK', server: 'WEB', firewall: 'EDGE', method: 'GET', application: 'web-read',
    expect: 'deny', profile, sequence, path, ...options,
  };
}

export const applicationSolution = [
  'application-policy STAFF-WEB',
  'rule 10 deny application any host 10.0.2.20 path /catalog/drafts',
  'rule 20 permit application web-read host 10.0.2.20 path /catalog',
  'rule 30 deny application web-change host any path any',
  'rule 40 deny application restconf host any path any',
  'exit', 'zone-pair security OUTBOUND', 'service-policy type application STAFF-WEB', 'exit',
];

export const defApplicationPolicy: ScenarioInfo = {
  name: 'def-application-policy', category: 'security-lab', labType: 'build', course: 'Network defense',
  topic: 'Stateful access control', title: 'Publish a catalog without exposing drafts',
  description: 'Give staff read access to published pages while protecting draft material and a separate archive on the same service network.',
  seed, version: 1, requires: [PC, NGFW, SERVER, SWITCH], difficulty: 3, estimatedMinutes: 28,
  tags: ['security', 'application identification', 'URL filtering', 'firewall', 'HTTP'],
  objectives: [
    'Attach a request policy to an existing zone pair without weakening inspection.',
    'Identify reads, changes and management requests on the same TCP service.',
    'Order exceptions before broader permissions and account for the implicit denial.',
  ],
  instructions: [
    '## Publishing request',
    '',
    'Staff need the current catalog on WEB (10.0.2.20). ARCHIVE (10.0.2.30) has a copy under the same path. Only published WEB pages should be available. The NF-NGFW-1120 at EDGE already tracks traffic from STAFF to SERVICES. Keep its VISITS policy in place.',
    '',
    '## Configure EDGE',
    '',
    'Create an application policy named STAFF-WEB. Each rule uses the form `rule NUMBER ACTION application TYPE host HOST path PATH`. The first matching number wins. Use `any` for an unrestricted field.',
    '',
    '1. At 10, deny every application under /catalog/drafts on 10.0.2.20.',
    '2. At 20, permit web-read for /catalog and its children on 10.0.2.20.',
    '3. At 30, deny web-change on every host and path. At 40, deny restconf on every host and path.',
    '4. Leave unmatched requests to the implicit denial. Under `zone-pair security OUTBOUND`, attach `service-policy type application STAFF-WEB`.',
    '',
    '## Verify the boundary',
    '',
    'On DESK, use `rest GET http://10.0.2.20/catalog/today -H "Accept: text/plain"` to read the stock list. Try the same command for /catalog/drafts and run the simulation until the attempt ends. Removing the Accept override makes this client request management data instead. On EDGE, compare `show application-policy` and `show application-policy decisions`. In Processes, filter the firewall history to application requests.',
    '',
    'Explain why changing the permit host to any would expose a second catalog. The grader sends fresh simulated requests and checks both the firewall decision and what reached each server.',
  ].join('\n'),
  build: () => topology(seed, [
    device('desk', PC, 'DESK', 125, 285, pcConfig('DESK', '10.0.1.10', MASK24, '10.0.1.1')),
    device('edge', NGFW, 'EDGE', 375, 285, gateway),
    device('sw', SWITCH, 'SW', 650, 285, configText([
      ['hostname SW'], ...[1, 2, 3].map(i => section('interface FastEthernet0/' + i, ['spanning-tree portfast'])),
    ])),
    device('web', SERVER, 'WEB', 930, 125, server('WEB', portal, [
      '/catalog Published catalog', '/catalog/today Stock list', '/catalog/drafts Draft list',
      '/catalog/drafts/april April preview', '/catalogue Legacy directory',
    ])),
    device('archive', SERVER, 'ARCHIVE', 930, 435, server('ARCHIVE', archive, ['/catalog Historical inventory'])),
  ], [
    link('staff', 'desk', 'GigabitEthernet0', 'edge', 'GigabitEthernet1/1'),
    link('services', 'edge', 'GigabitEthernet1/2', 'sw', 'FastEthernet0/1'),
    link('current', 'sw', 'FastEthernet0/2', 'web', 'GigabitEthernet0'),
    link('old', 'sw', 'FastEthernet0/3', 'archive', 'GigabitEthernet0'),
  ], ['Read the published catalog', 'Protect draft pages', 'Keep archive access closed'],
  'Two HTTP servers share one service zone. Preserve the existing stateful boundary.', {profile: 'P3'}),
  tasks: [
    {
      id: 'profile', title: 'Attach the application policy', points: 15,
      description: 'Apply STAFF-WEB to OUTBOUND and retain the VISITS inspection policy on EDGE.',
      assertions: [{
        kind: 'expression', source: 'device("EDGE").processes.some(p => p.name === "ipv4" && p.state.zones && p.state.zones.pairs.some(z => z.name === "OUTBOUND" && z.policy === "VISITS" && z.profile === "STAFF-WEB" && z.source === "STAFF" && z.destination === "SERVICES"))',
      }],
      feedbackOnFail: 'Check show zone-pair security. Both service policies belong to the same direction.',
    },
    {
      id: 'read', title: 'Deliver the published pages', points: 25,
      description: 'The catalog and today’s stock list must both return their original content through rule 20.',
      assertions: [
        request(20, '/catalog', {expect: 'permit', responseContains: 'Published catalog'}),
        request(20, '/catalog/today', {expect: 'permit', responseContains: 'Stock list'}),
      ],
      feedbackOnFail: 'Check the permit class, host and path. The grader expects the correct page body and HTTP 200.',
    },
    {
      id: 'drafts', title: 'Protect unpublished material', points: 20,
      description: 'Rule 10 must block the draft folder and the April preview before either reaches WEB.',
      assertions: [request(10, '/catalog/drafts'), request(10, '/catalog/drafts/april')],
      feedbackOnFail: 'Place the narrower denial before the catalog permission and include all applications.',
    },
    {
      id: 'application', title: 'Separate browsing from changes and management', points: 20,
      description: 'Deny a POST and a management-format request to the very same catalog URL.',
      assertions: [
        request(30, '/catalog', {method: 'POST', application: 'web-change'}),
        request(40, '/catalog', {yang: true, application: 'restconf'}),
      ],
      feedbackOnFail: 'Rule 20 should only admit web-read. Rules 30 and 40 should each identify a different application.',
    },
    {
      id: 'scope', title: 'Keep the host and path boundaries intact', points: 20,
      description: 'The archive copy and similarly spelled /catalogue on WEB must fall through to implicit denial.',
      assertions: [request('implicit', '/catalog', {server: 'ARCHIVE'}), request('implicit', '/catalogue')],
      feedbackOnFail: 'Use the exact WEB address and the /catalog path. Leave unrelated requests to the implicit denial.',
    },
  ],
  solution: {EDGE: applicationSolution},
};
