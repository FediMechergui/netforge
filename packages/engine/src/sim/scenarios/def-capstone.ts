import type { LabAssertion, ScenarioInfo } from '../../contracts/scenario.js';
import type { EndpointFile, EndpointFixture } from '../../contracts/security.js';
import { HOUR } from '../../contracts/time.js';
import { MASK24, PC, SERVER, SWITCH, configText, device, link, section, topology } from './kit.js';
import { pcConfig } from './templates.js';

const seed = 44116;
const model = 'firewall.nfngfw1120';
const portal = '10.72.2.20';
const marker = 'Inert returns queue sample 041. Retain for review.';
const gateway = configText([
  ['hostname EDGE'], ['zone security BRANCH'], ['zone security SERVICES'],
  section('class-map type inspect match-any WEB', ['match protocol http']),
  section('policy-map type inspect TRACK', ['class type inspect WEB', ' inspect', 'class class-default', ' drop log']),
  section('application-policy LIBRARY', ['rule 5 permit application web-read host ' + portal + ' path /']),
  section('zone-pair security READERS source BRANCH destination SERVICES', [
    'service-policy type inspect TRACK', 'service-policy type application LIBRARY',
    'sensor mode monitor', 'sensor signature 10 block method GET path /loans/import tag any',
  ]),
  section('interface GigabitEthernet1/1', ['ip address 10.72.1.1 ' + MASK24, 'zone-member security BRANCH', 'no shutdown']),
  section('interface GigabitEthernet1/2', ['ip address 10.72.2.1 ' + MASK24, 'zone-member security SERVICES', 'no shutdown']),
]);
const pages = configText([
  ['hostname BOOKS'], section('interface GigabitEthernet0', ['ip address ' + portal + ' ' + MASK24]),
  ['ip default-gateway 10.72.2.1', 'ip http server',
    'ip http page /loans Current loans', 'ip http page /loans/import Returns queue',
    'ip http page /loans/import/help Returns instructions', 'ip http page /status Branch online',
    'ip http page /loans/internal Staff notes', 'ip http page /loans/internal/weekly Weekly summary'],
]);

function workstation(): EndpointFixture {
  const file = (path: string, contents?: string): EndpointFile => ({
    path, kind: contents === undefined ? 'directory' : 'file', owner: 'operator', group: 'library',
    mode: 0o755, classification: 0, acl: [], content: contents ?? '', quarantined: false,
  });
  return {
    format: 'netforge.endpoint/1', os: 'linux', hostname: 'ops', groups: ['library'],
    users: [{id: 'operator', name: 'Branch responder', groups: ['library'], roles: ['security-admin'],
      clearance: 3, administrator: true, disabled: false, attributes: {department: 'library'}}],
    files: [file('/'), file('/bin'), file('/bin/audit', 'Local activity log'), file('/bin/sync', 'Returns synchronizer'),
      file('/queue'), {...file('/queue/041', marker), threat: 'training-indicator', mode: 0o600}],
    policy: {
      accessModels: ['dac'], roleRules: [], attributeRules: [],
      applicationAllowlist: {enabled: false, paths: []},
      firewall: {enabled: false, defaultIn: 'deny', defaultOut: 'allow', rules: []},
      protection: {enabled: false, quarantineOnExecute: true},
    },
    services: [
      {id: 'audit', executable: '/bin/audit', user: 'operator', arguments: [], enabled: true, listen: {protocol: 'tcp', port: 8080}},
      {id: 'sync', executable: '/bin/sync', user: 'operator', arguments: [], enabled: false, listen: {protocol: 'tcp', port: 8443}},
    ],
    jobs: [],
  };
}

type Web = Extract<LabAssertion, {kind: 'webRequest'}>;
function request(path: string, sequence: number, body?: string, sensor?: Web['sensor']): Web {
  return {
    kind: 'webRequest', workload: body ? 'service' : 'red', from: body ? 'OPS' : 'DRILL', server: 'BOOKS',
    firewall: 'EDGE', application: 'web-read', profile: 'LIBRARY', method: 'GET', sequence, path,
    expect: body ? 'permit' : 'deny', ...(body && {responseContains: body}), ...(sensor && {sensor}),
  };
}
const expr = (source: string): LabAssertion => ({kind: 'expression', source});
const host = "endpoint('OPS')";
const last = (action: string, target: string) => '(' + host + ".events.filter(e => e.actor === 'operator' && e.outcome === 'allowed' && e.action === '"
  + action + "' && e.target === '" + target + "').map(e => e.sequence).at(-1) ?? 0)";
const isolated = last('file.quarantine', '/queue/041');
const restored = last('service.start', 'sync');

export const defCapstone: ScenarioInfo = {
  name: 'def-capstone', category: 'security-lab', course: 'Network defense', topic: 'Defense capstone',
  labType: 'troubleshoot', difficulty: 3, version: 1, seed, estimatedMinutes: 55,
  title: 'Reopen the library returns desk',
  description: 'Recover the branch workstation and stop three simulated red-team visits while keeping five normal transactions working.',
  tags: ['capstone', 'defense', 'service recovery', 'inline prevention', 'application policy'],
  requires: [PC, SWITCH, model, SERVER],
  objectives: ['Contain the marked queue item and restore returns processing.', 'Enforce the page boundary and tune inline inspection.',
    'Prove that the service and the audit trail survived the response.'],
  instructions: [
    '## Branch incident',
    'The returns desk has stopped synchronizing. A training indicator is in its queue and the branch firewall admits more pages than it should. Keep the audit process running. Do not remove evidence.',
    '',
    '## 1. Record the baseline',
    'Choose **Check my work**. The scripted DRILL station makes three harmless requests. OPS makes five normal visits. Each request runs on a fresh copy. A red point means the request reached BOOKS. A missing route or service proves no protection.',
    '',
    '## 2. Recover OPS',
    'Select OPS, then Desktop and Endpoint workspace. Read and accept the scope. In Terminal, enable protection, allow only /bin/audit and /bin/sync, and enable the allowlist. Scan to quarantine /queue/041. Only after containment, start sync. Use ps and netstat to check the audit and sync listeners on 8080 and 8443. These local processes are separate from the BOOKS web server.',
    '',
    '## 3. Restrict the library catalog',
    'Use the EDGE console. Keep TRACK and LIBRARY attached to READERS. In application-policy LIBRARY remove rule 5. On host 10.72.2.20 deny any application under /loans/internal at 10. Permit web-read under /loans at 20 and /status at 30. Leave other requests to the implicit denial.',
    '',
    '## 4. Tune the returns queue',
    'In zone-pair security READERS use inline mode. On GET /loans/import set signature 10 to block the drill label and 20 to alert on review. Routine visits and the help page should have no alert. The drill label on the help page is harmless.',
    '',
    '## 5. Retest and hand off',
    'Run to idle and check your work again. Compare the result with the baseline. Export the traffic report and explain why the two internal pages need a different control from the marked import. A correct score also needs the recovered services and the retained queue sample.',
  ].join('\n'),
  build() {
    const ops = device('ops', PC, 'OPS', 110, 130, pcConfig('OPS', '10.72.1.10', MASK24, '10.72.1.1'));
    ops.endpoint = workstation();
    const world = topology(seed, [
      ops, device('drill', PC, 'DRILL', 110, 405, pcConfig('DRILL', '10.72.1.11', MASK24, '10.72.1.1')),
      device('access', SWITCH, 'ACCESS', 370, 265, configText([['hostname ACCESS'],
        ...[1, 2, 3].map(i => section('interface FastEthernet0/' + i, ['spanning-tree portfast']))])),
      device('edge', model, 'EDGE', 640, 265, gateway), device('books', SERVER, 'BOOKS', 910, 265, pages),
    ], [
      link('desk', 'ops', 'GigabitEthernet0', 'access', 'FastEthernet0/1'),
      link('test', 'drill', 'GigabitEthernet0', 'access', 'FastEthernet0/2'),
      link('lan', 'access', 'FastEthernet0/3', 'edge', 'GigabitEthernet1/1'),
      link('shelf', 'edge', 'GigabitEthernet1/2', 'books', 'GigabitEthernet0'),
    ], ['Protect the branch without interrupting normal visits.'], 'Library returns incident', {profile: 'P3'});
    world.security = {at: 0, range: {
      format: 'netforge.range/1', id: 'def-capstone', scopeVersion: 1, title: 'Library returns incident',
      purpose: 'Use the operator account on OPS only. Keep audit available and preserve the inert sample. DRILL traffic runs automatically during grading.',
      learnerActor: 'responder', actors: [{id: 'responder', role: 'blue', devices: ['ops']}, {id: 'exercise', role: 'red', devices: ['drill']}],
      targets: [{device: 'ops', label: 'Branch returns desk', actions: ['endpoint-command'], principals: {responder: 'operator'}}],
      duration: HOUR, maxActions: 128, maxConcurrent: 1,
    }};
    return world;
  },
  solution: {EDGE: [
    'application-policy LIBRARY', 'no rule 5',
    'rule 10 deny application any host 10.72.2.20 path /loans/internal',
    'rule 20 permit application web-read host 10.72.2.20 path /loans',
    'rule 30 permit application web-read host 10.72.2.20 path /status',
    'exit', 'zone-pair security READERS',
    'sensor signature 10 block method GET path /loans/import tag drill',
    'sensor signature 20 alert method GET path /loans/import tag review',
    'sensor mode inline', 'exit',
  ]},
  tasks: [
    {
      id: 'isolate', points: 15, title: 'Preserve the queue sample',
      description: 'Accept the OPS scope and quarantine the original item with protection enabled.',
      assertions: [expr('range().scopeAccepted === true'), expr(host + '.fixture.policy.protection.enabled'),
        expr(host + ".fixture.files.some(f => f.path === '/queue/041' && f.quarantined && f.content === '" + marker + "')"),
        expr(isolated + ' > 0')],
      feedbackOnFail: 'Enable endpoint protection and run a scan. Keep the original queue item.',
    },
    {
      id: 'recover', points: 20, title: 'Restore returns without losing audit',
      description: 'Allow only the two approved programs. Start sync after quarantine and preserve the original audit listener.',
      assertions: [
        expr(isolated + ' > 0 && ' + restored + ' > ' + isolated),
        expr(host + '.fixture.policy.applicationAllowlist.enabled && ' + host + '.fixture.policy.applicationAllowlist.paths.length === 2'),
        ...['audit', 'sync'].map(name => expr(host + ".fixture.policy.applicationAllowlist.paths.includes('/bin/" + name + "')")),
        expr(host + ".processes.some(p => p.service === 'audit' && p.pid === 1 && p.state === 'running')"),
        expr(host + ".sockets.some(s => s.pid === 1 && s.state === 'listening' && s.localPort === 8080)"),
        expr(host + ".processes.some(p => p.service === 'sync' && p.state === 'running')"),
        expr(host + ".sockets.some(s => s.state === 'listening' && s.localPort === 8443)"),
      ],
      feedbackOnFail: 'Inspect the allowed programs and both listeners. If sync started too soon, restart it after quarantine.',
    },
    {
      id: 'private', points: 15, title: 'Protect internal records',
      description: 'Log and deny the internal page and its child before the public permit.',
      assertions: [request('/loans/internal', 10), request('/loans/internal/weekly', 10)],
      feedbackOnFail: 'Remove the broad first rule and check that the internal path precedes /loans.',
    },
    {
      id: 'prevent', points: 20, title: 'Stop the marked import',
      description: 'The inline sensor must stop the drill at the exact import path before BOOKS handles the visit.',
      assertions: [request('/loans/import', 20, undefined, {decision: 'block', tag: 'drill', sequence: 10})],
      feedbackOnFail: 'Inspect the drill label in signature 10 and check the sensor mode on READERS.',
    },
    {
      id: 'review', points: 10, title: 'Flag the review visit',
      description: 'Let the review visit complete with an alert from signature 20.',
      assertions: [request('/loans/import', 20, 'Returns queue', {decision: 'alert', tag: 'review', sequence: 20})],
      feedbackOnFail: 'Keep the review request available and alert on its specific label.',
    },
    {
      id: 'continuity', points: 20, title: 'Keep routine work available',
      description: 'OPS receives the catalog, routine import, help and status pages without generating alerts.',
      assertions: [request('/loans', 20, 'Current loans', {decision: 'clear'}),
        request('/loans/import', 20, 'Returns queue', {decision: 'clear', tag: 'routine'}),
        request('/loans/import/help', 20, 'Returns instructions', {decision: 'clear', tag: 'drill'}),
        request('/status', 30, 'Branch online', {decision: 'clear'})],
      feedbackOnFail: 'Use a narrow sensor signature and keep both public read rules in place.',
    },
  ],
};
