import type { LabAssertion, ScenarioInfo } from '../../contracts/scenario.js';
import type { EndpointFile, EndpointFixture, PersistedEndpoint } from '../../contracts/security.js';
import { logReceipt, searchObservations, type Observation } from '../../security/log-search.js';
import { device, PC, topology } from './kit.js';

export const log = '/logs/school.jsonl';
const savedSearch = '/work/refusals.search';
const time = (clock: string) => '2026-02-03T' + clock + 'Z';
export const stamp = (id: string, at: string, observed = at) => ({ id, time: time(at), observed: time(observed) });

export function login(id: string, at: string, machine: string, user: string, logon: string, result: 'allowed' | 'denied', observed = at): Observation {
  return { ...stamp(id, at, observed), source: 'identity', machine, user, logon, result };
}

const morning: Observation[] = [
  login('I-10', '08:59:59', 'catalog-2', 'mira', 's-30', 'denied'),
  login('I-11', '09:00:01', 'catalog-1', 'mira', 's-31', 'denied'),
  login('I-15', '09:04:59', 'catalog-2', 'mira', 's-35', 'denied'),
  login('I-13', '09:01:20', 'catalog-2', 'mira', 's-33', 'allowed'),
  login('I-14', '09:02:36', 'catalog-2', 'lee', 's-34', 'allowed'),
  login('I-12', '09:00:00', 'catalog-2', 'mira', 's-32', 'denied', '09:05:17'),
  login('I-16', '09:05:00', 'catalog-2', 'mira', 's-36', 'denied'),
  { ...stamp('F-18', '09:01:19'), source: 'flow', exporterHost: 'catalog-2', destination: '192.0.2.60', port: 443, bytes: 5440 },
];
const afternoon: Observation[] = [
  login('L-12', '13:01:00', 'desk-4', 'mira', 's-22', 'allowed'),
  login('L-14', '13:01:08', 'desk-7', 'mira', 's-42', 'allowed', '13:01:30'),
  { ...stamp('P-50', '13:01:08'), source: 'process', computer: 'desk-4', user: 'mira', logon: 's-22', guid: 'p-31', image: 'calendar' },
  { ...stamp('P-51', '13:01:11'), source: 'process', computer: 'desk-7', user: 'mira', logon: 's-42', guid: 'p-8d', image: 'sync-agent' },
  { ...stamp('F-23', '13:01:16'), source: 'flow', exporterHost: 'desk-7', destination: '192.0.2.45', port: 443, bytes: 4160 },
  { ...stamp('D-17', '13:01:15'), source: 'dns', client: 'desk-4', guid: 'p-31', question: 'calendar.school.test', answer: '192.0.2.45' },
  { ...stamp('D-16', '13:01:12', '13:01:35'), source: 'dns', client: 'desk-7', guid: 'p-8d', question: 'sync.school.test', answer: '192.0.2.45' },
  { ...stamp('F-24', '13:01:17'), source: 'flow', exporterHost: 'desk-4', destination: '192.0.2.45', port: 443, bytes: 4160 },
  { ...stamp('F-25', '13:01:18'), source: 'flow', exporterHost: 'desk-7', destination: '192.0.2.60', port: 443, bytes: 608 },
];
export const jsonLines = (items: readonly Observation[]) => items.map(item => JSON.stringify(item)).join('\n');

export function caseTopology(seed: number, items: readonly Observation[], configure?: (fixture: EndpointFixture) => PersistedEndpoint) {
  const file = (path: string, kind: EndpointFile['kind'], mode: number, content = ''): EndpointFile => ({
    path, kind, mode, content, owner: 'records', group: 'operations', classification: 0, acl: [], quarantined: false,
  });
  const fixture: EndpointFixture = {
    format: 'netforge.endpoint/1', os: 'linux', hostname: 'review', groups: ['operations'],
    users: ['analyst', 'records'].map(id => ({ id, name: id, groups: ['operations'], roles: [id], clearance: 0,
      administrator: id === 'records', disabled: false, attributes: {} })),
    files: [file('/', 'directory', 0o755), file('/logs', 'directory', 0o555), file('/work', 'directory', 0o770), file(log, 'file', 0o444, jsonLines(items))],
    services: [], jobs: [], policy: { accessModels: ['dac'], roleRules: [], attributeRules: [],
      applicationAllowlist: { enabled: false, paths: [] }, firewall: { enabled: true, defaultIn: 'deny', defaultOut: 'deny', rules: [] },
      protection: { enabled: true, quarantineOnExecute: true } },
  };
  const review = device('review', PC, 'REVIEW', 180, 150);
  review.endpoint = configure ? configure(fixture) : fixture;
  const world = topology(seed, [review], [], ['REVIEW · school log archive'], 'Investigate the supplied observations on REVIEW.', { profile: 'P3' });
  world.schema = 'netforge.topology/1.5';
  return world;
}

const expression = (source: string): LabAssertion => ({ kind: 'expression', source });
const analystEvents = "endpoint('REVIEW').events.filter(e => e.actor === 'analyst' && e.outcome === 'allowed')";
function receiptFor(records: Observation[], ids: string[]): string {
  const original = jsonLines(records);
  return JSON.stringify(logReceipt(log, original, searchObservations(original, []).filter(hit => ids.includes(hit.id))));
}
function searchProof(action: 'find' | 'save' | 'run', target: string, records: Observation[], ids: string[]): LabAssertion {
  const receipt = receiptFor(records, ids);
  return expression(`${analystEvents}.some(e => e.action === 'siem.${action}' && e.target === '${target}' && e.reason === ${receipt})`);
}
function answer(path: string, text: string): LabAssertion {
  return expression(`endpoint('REVIEW').fixture.files.some(f => f.path === '/work/${path}' && (f.content === ${JSON.stringify(text)} || f.content === ${JSON.stringify(text + '\n')}))`);
}

export const socLogQuery: ScenarioInfo = {
  name: 'soc-log-query', title: 'Save a search for refused sign-ins', category: 'security-lab', labType: 'guided',
  course: 'Security operations', topic: 'Normalized logs and saved searches', seed: 42010, version: 1, difficulty: 2, estimatedMinutes: 24,
  description: 'Find sign-in refusals within an event-time window and leave a repeatable search for the next shift.',
  objectives: ['Filter identity records by host, outcome and time', 'Save and rerun a search', 'Report matching original record IDs'],
  instructions: [
    '## Shift handoff Q-12', '',
    'The identity lead needs every refused sign-in on catalog-2 from 09:00 UTC up to, and excluding, 09:05 UTC on 3 February 2026. One collector uploaded its batch late. Use the event time on the original record.',
    'On REVIEW open Desktop → Endpoint workspace → Log search. The source is /logs/school.jsonl. Use filters such as `source=identity`, `host=catalog-2`, `result=denied`, `from=2026-02-03T09:00:00Z` and `until=2026-02-03T09:05:00Z`. Run the search. Compare the rows with a search that omits the time limits.',
    'Save the filtered query as `/work/refusals.search`. Open it from Saved searches and run it again. The equivalent terminal commands are `siem find LOG FILTERS`, `siem save LOG SEARCH FILTERS` and `siem run SEARCH`.',
    'In Terminal use `echo VALUE > /work/account` to record the account. Write the matching record IDs in event-time order to `/work/records` as a comma-separated list without spaces.',
  ].join('\n\n'),
  build: () => caseTopology(42010, morning),
  tasks: [
    { id: 'filter', title: 'Find the refusals in the requested window', description: 'Match the original records on the requested host using event time.', points: 30,
      assertions: [searchProof('find', log, morning, ['I-12', 'I-15'])] },
    { id: 'repeat', title: 'Save and rerun the shift search', description: 'Keep a runnable search that reproduces the same result.', points: 40, dependsOn: ['filter'],
      assertions: [searchProof('save', savedSearch, morning, ['I-12', 'I-15']), searchProof('run', savedSearch, morning, ['I-12', 'I-15']),
        expression(`${analystEvents}.filter(e => e.target === '${savedSearch}' && (e.action === 'file.write' || e.action === 'file.remove' || e.action === 'siem.run')).at(-1).reason === ${receiptFor(morning, ['I-12', 'I-15'])}`),
        expression(`endpoint('REVIEW').fixture.files.some(f => f.path === '${savedSearch}' && f.content.includes('netforge.log-search/1') && f.content.includes('from=') && f.content.includes('until='))`)] },
    { id: 'report', title: 'Identify the account and original observations', description: 'Hand off the affected account and the ordered record IDs.', points: 30, dependsOn: ['repeat'],
      assertions: [answer('account', 'mira'), answer('records', 'I-12,I-15')] },
  ],
};

export const socCorrelate: ScenarioInfo = {
  name: 'soc-correlate', title: 'Reconstruct a four-source timeline', category: 'security-lab', labType: 'guided',
  course: 'Security operations', topic: 'Cross-source correlation', seed: 42011, version: 1, difficulty: 2, estimatedMinutes: 28,
  description: 'Link a sign-in, process, DNS answer and network flow while identifying the uncertainty in the last link.',
  objectives: ['Join identity to process', 'Link resolver and flow records', 'Distinguish observed evidence from inferred attribution'],
  instructions: [
    '## Afternoon review B-47', '',
    'The service owner asks which records support the connection from desk-7 after sign-in L-14. A second workstation uses the same account and destination. Reconstruct the chain from source records.',
    'In REVIEW → Desktop → Endpoint workspace → Log search, find `id=L-14` in /logs/school.jsonl. Use its session value as a filter to join the login and process records. Follow the process GUID in a second search to identify its DNS query and answer.',
    'Filter by both the workstation and the returned peer address to find its resolver answer and flow. Compare the event and observation times. Record the four IDs in event-time order in Terminal with `echo ID,ID,ID,ID > /work/timeline`.',
    'The receiver asks what the flow proves about application content. Choose `payload-confirmed`, `metadata-only` or `no-flow`. Write your conclusion with `echo CHOICE > /work/conclusion`.',
  ].join('\n\n'),
  build: () => caseTopology(42011, afternoon),
  tasks: [
    { id: 'identity', title: 'Join the login and process', description: 'Recover the matching identity and process records.', points: 25,
      assertions: [searchProof('find', log, afternoon, ['L-14', 'P-51'])] },
    { id: 'network', title: 'Trace the process to DNS and network metadata', description: 'Resolve both joins and exclude the other workstation.', points: 40, dependsOn: ['identity'],
      assertions: [searchProof('find', log, afternoon, ['P-51', 'D-16']), searchProof('find', log, afternoon, ['D-16', 'F-23'])] },
    { id: 'timeline', title: 'Report the sequence and the limit of attribution', description: 'Identify the four records and qualify what the observed flow establishes.', points: 35, dependsOn: ['network'],
      assertions: [answer('timeline', 'L-14,P-51,D-16,F-23'), answer('conclusion', 'metadata-only')] },
  ],
};
