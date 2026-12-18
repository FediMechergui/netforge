import type { LabAssertion, ScenarioInfo } from '../../contracts/scenario.js';
import { MASK24, PC, SERVER, configText, device, link, section, topology } from './kit.js';
import { pcConfig } from './templates.js';

const seed = 44111;
const firewall = 'firewall.nfngfw1120';
const edge = configText([
  ['hostname EDGE'], ['zone security STAFF'], ['zone security SERVICES'],
  section('class-map type inspect match-any WEB', ['match protocol http']),
  section('policy-map type inspect STATEFUL', ['class type inspect WEB', ' inspect', 'class class-default', ' drop log']),
  section('application-policy PAGES', ['rule 5 permit application web-read host 10.7.2.20 path /']),
  section('zone-pair security PUBLISH source STAFF destination SERVICES', [
    'service-policy type inspect STATEFUL', 'service-policy type application PAGES',
    'sensor mode monitor', 'sensor signature 10 block method GET path /imports tag any',
  ]),
  section('interface GigabitEthernet1/1', ['ip address 10.7.1.1 ' + MASK24, 'zone-member security STAFF', 'no shutdown']),
  section('interface GigabitEthernet1/2', ['ip address 10.7.2.1 ' + MASK24, 'zone-member security SERVICES', 'no shutdown']),
]);
const server = configText([
  ['hostname STOCK'],
  section('interface GigabitEthernet0', ['ip address 10.7.2.20 ' + MASK24]),
  ['ip default-gateway 10.7.2.1', 'ip http server', 'ip http page /imports Import queue',
    'ip http page /imports/help Import instructions', 'ip http page /status Service online'],
]);

type Probe = Extract<LabAssertion, {kind: 'webRequest'}>;
function probe(path: string, sensor: NonNullable<Probe['sensor']>, responseContains?: string): Probe {
  return {
    kind: 'webRequest', from: 'DESK', server: 'STOCK', firewall: 'EDGE', method: 'GET',
    path, application: 'web-read', profile: 'PAGES', sequence: 5, sensor,
    expect: sensor.decision === 'block' ? 'deny' : 'permit',
    ...(responseContains ? {responseContains} : {}),
  };
}

export const ipsSolution = [
  'zone-pair security PUBLISH',
  'sensor signature 10 block method GET path /imports tag drill',
  'sensor signature 20 alert method GET path /imports tag review',
  'sensor mode inline', 'exit',
];

export const defIps: ScenarioInfo = {
  name: 'def-ips', category: 'security-lab', labType: 'build', course: 'Network defense',
  topic: 'Stateful access control', title: 'Tune a sensor for the import queue',
  description: 'Keep the stock service available while blocking a marked training request. Retain a separate alert for the review team.',
  seed, version: 1, requires: [PC, firewall, SERVER], difficulty: 3, estimatedMinutes: 26,
  tags: ['security', 'intrusion prevention', 'signature tuning', 'HTTP'],
  objectives: [
    'Distinguish observation from inline prevention using replies and recorded decisions.',
    'Tune an overbroad signature without losing evidence or disrupting routine requests.',
    'Verify the service, the matched signature and the unaffected requests independently.',
  ],
  instructions: [
    '## Investigate',
    '',
    'A monitor on EDGE raises a warning for every visit to the import queue. The only request to prevent is a GET to /imports marked with the training label drill. These labels are inert. They carry no executable data.',
    '',
    'On DESK send `rest GET http://10.7.2.20/imports -H "Accept: text/plain" -H "X-Lab-Tag: drill"`. Run to idle. Repeat without the second header. Both requests currently return Import queue. Compare the alerts on EDGE using `show zone-pair security alerts`.',
    '',
    '## Tune PUBLISH on EDGE',
    '',
    '1. Keep STATEFUL and PAGES attached. In `zone-pair security PUBLISH` replace signature 10. Use `sensor signature NUMBER ACTION method GET path PATH tag LABEL`. Block only the drill label on the exact /imports path.',
    '2. Add signature 20 for the review label on that same method and path. Use alert so the review request reaches STOCK.',
    '3. Apply `sensor mode inline`. Repeat the two requests and try the review label. Inspect the Alerts filter in Processes. The drill request must stop at EDGE. The review request must arrive and leave an alert.',
    '',
    '## Check for false positives',
    '',
    'Untagged visits and the routine label on /imports need a response without any alert. The drill label on /imports/help and /status should also pass quietly. Compare these results with the starting policy. The grader uses fresh transactions, and checks what reached STOCK.',
  ].join('\n'),
  build: () => topology(seed, [
    device('desk', PC, 'DESK', 160, 260, pcConfig('DESK', '10.7.1.10', MASK24, '10.7.1.1')),
    device('edge', firewall, 'EDGE', 460, 260, edge),
    device('stock', SERVER, 'STOCK', 760, 260, server),
  ], [
    link('staff', 'desk', 'GigabitEthernet0', 'edge', 'GigabitEthernet1/1'),
    link('service', 'stock', 'GigabitEthernet0', 'edge', 'GigabitEthernet1/2'),
  ], ['Review the false positive', 'Preserve routine imports', 'Block only the training label'],
  'A monitored service has a rule that matches every visit. Narrow it before enabling prevention.', {profile: 'P3'}),
  tasks: [
    {
      id: 'mode', title: 'Inspect the correct direction', points: 15,
      description: 'Keep the inspection and page policies on PUBLISH and activate inline prevention.',
      assertions: [{kind: 'expression', source: 'device("EDGE").processes.some(p => p.name === "ipv4" && p.state.zones && p.state.zones.pairs.some(z => z.name === "PUBLISH" && z.source === "STAFF" && z.destination === "SERVICES" && z.policy === "STATEFUL" && z.profile === "PAGES" && z.sensor === "inline"))'}],
      feedbackOnFail: 'Inspect the PUBLISH direction and sensor mode on EDGE.',
    },
    {
      id: 'prevention', title: 'Stop the marked training request', points: 30,
      description: 'The drill visit must be logged and blocked by signature 10 before it reaches STOCK.',
      assertions: [probe('/imports', {tag: 'drill', decision: 'block', sequence: 10})],
      feedbackOnFail: 'Use a blocking signature in inline mode. An alert by itself still permits delivery.',
    },
    {
      id: 'review', title: 'Retain a review alert', points: 15,
      description: 'Let the review request reach the queue with a signature 20 alert.',
      assertions: [probe('/imports', {tag: 'review', decision: 'alert', sequence: 20}, 'Import queue')],
      feedbackOnFail: 'Set the action to alert and check for an earlier match on every label.',
    },
    {
      id: 'routine', title: 'Clear the false positives', points: 20,
      description: 'Deliver both an untagged request and a routine request without alerting.',
      assertions: [probe('/imports', {decision: 'clear'}, 'Import queue'),
        probe('/imports', {tag: 'routine', decision: 'clear'}, 'Import queue')],
      feedbackOnFail: 'Replace tag any with the specific training label. Check for extra signatures.',
    },
    {
      id: 'scope', title: 'Limit prevention to the exact resource', points: 20,
      description: 'The drill label must be harmless on both the help and status pages.',
      assertions: [probe('/imports/help', {tag: 'drill', decision: 'clear'}, 'Import instructions'),
        probe('/status', {tag: 'drill', decision: 'clear'}, 'Service online')],
      feedbackOnFail: 'Use the exact /imports path. A label alone does not identify this exercise.',
    },
  ],
  solution: {EDGE: ipsSolution},
};
