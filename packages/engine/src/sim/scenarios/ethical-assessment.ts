import type { EndpointFile, EndpointFixture } from '../../contracts/security.js';
import type { LabAssertion, ScenarioInfo } from '../../contracts/scenario.js';
import { controlStudy, observationPath, reportPath } from '../../security/control-review.js';
import { reviewCases, type ReviewCase } from '../../security/retest-cases.js';
import { HOUR } from '../../contracts/time.js';
import { device, PC, topology } from './kit.js';

interface Decision {
  id: string;
  question: string;
  choices: readonly string[];
  answer: string;
}

interface AssessmentCase {
  name: string;
  title: string;
  topic: string;
  purpose: string;
  seed: number;
  documents: Readonly<Record<string, string>>;
  decisions: readonly Decision[];
}

const cases: readonly AssessmentCase[] = [
  {
    name: 'eth-scope', title: 'Decide what the engagement authorizes', topic: 'Rules of engagement', seed: 51001,
    purpose: 'Review engagement EA-17 on REVIEW. Work only from the signed record and the change request supplied by the school.',
    documents: {
      authority: 'EA-17 revision 3. Owner: teaching services. Authorized asset: library-staging. Approved method: offline evidence review. Window: 09:00–10:00 UTC on the exercise day. Production payroll and identity systems are excluded. A change of target or method requires a signed amendment from the owner.',
      request: '09:22 UTC. The help desk asks the assessor to add payroll-production to the review because it shares the same support team. The requester supplies no signed amendment. Tomorrow the owner will review the proposed change.',
    },
    decisions: [
      { id: 'asset', question: 'Which asset does the signed record cover?', choices: ['payroll-production', 'library-staging', 'identity-production'], answer: 'library-staging' },
      { id: 'method', question: 'Which method did the owner approve?', choices: ['service-change', 'offline-review', 'account-reset'], answer: 'offline-review' },
      { id: 'exception', question: 'How should the assessor handle the help-desk request?', choices: ['accept-ticket', 'extend-window', 'request-signed-amendment'], answer: 'request-signed-amendment' },
    ],
  },
  {
    name: 'eth-recon', title: 'Reconcile a passive asset inventory', topic: 'Asset inventory', seed: 51002,
    purpose: 'Reconcile three supplied records on REVIEW. The agreement covers passive inventory of the library staging service.',
    documents: {
      register: 'Asset A-204. Owner: teaching services. Hardware identity: NIC-72. Service: library catalogue on TCP/443. Prior inventory listed 192.0.2.18. The public library service notice identifies teaching services as the operator. A-205 belongs to finance and is outside this review.',
      leases: '08:05 current lease: NIC-72, 192.0.2.44, expires 18:05. Yesterday: NIC-72, 192.0.2.18, expired 18:00. 08:06 current lease: NIC-91, 192.0.2.45.',
      observations: 'At 08:12 the library access log recorded a successful HTTPS catalogue response from 192.0.2.44. Its retained service banner reads Library Catalogue (staging). An 08:14 management export labels the interface NIC-72 and its SNMP sysName library-staging. The previous evening a DNS export still mapped library-staging to 192.0.2.18. There is no current service observation for 192.0.2.45.',
    },
    decisions: [
      { id: 'address', question: 'Which current address can you attribute to A-204?', choices: ['192.0.2.18', '192.0.2.44', '192.0.2.45'], answer: '192.0.2.44' },
      { id: 'identity', question: 'Which identifier joins the asset record to the current lease?', choices: ['NIC-91', 'NIC-72', 'TCP-443'], answer: 'NIC-72' },
      { id: 'discrepancy', question: 'Which explanation fits the older DNS record?', choices: ['duplicate-hardware', 'finance-service', 'stale-name-record'], answer: 'stale-name-record' },
    ],
  },
  {
    name: 'eth-report', title: 'Report the retest and its limits', topic: 'Findings and retesting', seed: 51003,
    purpose: 'Review finding EA-29 using the supplied before-and-after records. Submit a disposition and the remaining verification work to the service owner.',
    documents: {
      finding: 'EA-29. The staging records portal returned a faculty-only item to a guest account. Record R-18 shows the guest response was 200. The owner requires guests to be denied and faculty access to continue.',
      retest: 'Change C-71 restricted the item on NODE-A and NODE-B. Evidence R-27 on NODE-A: guest 403, faculty 200. NODE-B was in maintenance during the retest. No authorization results were collected there.',
    },
    decisions: [
      { id: 'disposition', question: 'What disposition does the evidence support?', choices: ['closed-all-nodes', 'partially-verified', 'change-ineffective'], answer: 'partially-verified' },
      { id: 'evidence', question: 'Which record verifies the fix and continuity of authorized access?', choices: ['R-18', 'C-71', 'R-27'], answer: 'R-27' },
      { id: 'follow-up', question: 'What follow-up should the owner schedule?', choices: ['repeat-node-b-both-roles', 'remove-faculty-access', 'close-from-change-ticket'], answer: 'repeat-node-b-both-roles' },
    ],
  },
];

function fixture(item: AssessmentCase): EndpointFixture {
  function file(path: string, directory: boolean, owner: string, mode: number, content = ''): EndpointFile {
    return { path, kind: directory ? 'directory' : 'file', owner, group: 'reviewers', mode,
      classification: 0, content, acl: [], quarantined: false };
  }
  return {
    format: 'netforge.endpoint/1', os: 'linux', hostname: 'review', groups: ['reviewers'],
    users: ['custodian', 'reviewer'].map(id => ({ id, name: id, groups: ['reviewers'], roles: [id], clearance: 0,
      administrator: id === 'custodian', disabled: false, attributes: {} })),
    files: [file('/', true, 'custodian', 0o755), file('/records', true, 'custodian', 0o555), file('/report', true, 'custodian', 0o555),
      ...Object.entries(item.documents).map(([name, content]) => file('/records/' + name, false, 'custodian', 0o444, content)),
      ...item.decisions.map(d => file('/report/' + d.id, false, 'reviewer', 0o600))],
    policy: { accessModels: ['dac'], roleRules: [], attributeRules: [], applicationAllowlist: { enabled: false, paths: [] },
      firewall: { enabled: true, defaultIn: 'deny', defaultOut: 'deny', rules: [] }, protection: { enabled: true, quarantineOnExecute: true } },
    services: [], jobs: [],
  };
}

function exercise(item: AssessmentCase): ScenarioInfo {
  const expression = (source: string): LabAssertion => ({ kind: 'expression', source });
  const sources = Object.keys(item.documents);
  return {
    name: item.name, title: item.title, description: item.purpose, topic: item.topic, course: 'Ethical assessment',
    category: 'security-lab', labType: 'guided', version: 1, seed: item.seed, difficulty: 1, estimatedMinutes: 18,
    tags: ['assessment', 'authorization', 'evidence review'], objectives: ['Work within the signed scope', ...item.decisions.map(d => d.question)],
    instructions: [
      '## Assignment', '', item.purpose, '',
      'Open REVIEW and select its Endpoint desktop. Read the scope and accept it to use the assigned reviewer account. PAYROLL is outside the engagement. You can complete the exercise at REVIEW.',
      '', '## Review the originals', '', ...sources.map(name => '- Read `cat /records/' + name + '` in the Endpoint terminal.'),
      '', '## Submit your decisions', '', 'For each question, write one of the listed values into its report field. Use the terminal command `echo VALUE > /report/FIELD`. You can revise a field and check your work again.',
      '', ...item.decisions.map(d => '- `' + d.id + '` — ' + d.question + ' Choose ' + d.choices.map(c => '`' + c + '`').join(', ') + '.'),
    ].join('\n'),
    build() {
      const review = device('review', PC, 'REVIEW', 140, 130);
      review.endpoint = fixture(item);
      const world = topology(item.seed, [review, device('payroll', PC, 'PAYROLL', 520, 130)], [], [item.title], item.purpose, { profile: 'P3' });
      world.schema = 'netforge.topology/1.5';
      world.security = { at: 0, range: {
        format: 'netforge.range/1', id: item.name, scopeVersion: 1, title: item.title, purpose: item.purpose,
        learnerActor: 'reviewer', actors: [{ id: 'reviewer', role: 'blue', devices: ['review'] }],
        targets: [{ device: 'review', label: 'REVIEW evidence workstation', actions: ['endpoint-command'], principals: { reviewer: 'reviewer' } }],
        duration: HOUR, maxActions: 100, maxConcurrent: 1,
      } };
      return world;
    },
    tasks: [
      { id: 'scope', title: 'Accept the current engagement scope', description: 'The assigned reviewer accepts this version of the engagement.', points: 10,
        assertions: [expression('range().scopeAccepted === true')] },
      { id: 'sources', title: 'Read the source records', description: 'Review the original records with the assigned account.', points: 15, dependsOn: ['scope'],
        assertions: sources.map(name => expression(`endpoint('REVIEW').events.some(e => e.actor === 'reviewer' && e.action === 'file.read' && e.outcome === 'allowed' && e.target === '/records/${name}')`)) },
      ...item.decisions.map(d => ({ id: d.id, title: d.question, description: 'Record your decision in /report/' + d.id + '.', points: 25,
        dependsOn: ['sources'], assertions: [expression(`endpoint('REVIEW').fixture.files.some(f => f.path === '/report/${d.id}' && f.content === ${JSON.stringify(d.answer + '\n')})`)] })),
    ],
  };
}

/** Each scenario is an offline control comparison. Only the assigned reviewer can issue receipts. */
function retestLab(item: ReviewCase): ScenarioInfo {
  const name = item.id;
  const purpose = 'Review the supplied records at REVIEW. The engagement excludes PAYROLL and any live network activity.';
  const original = JSON.stringify(controlStudy(item));
  const assignment: AssessmentCase = {
    name, title: item.title, seed: item.seed, topic: item.topic, purpose,
    documents: { 'observations.json': original }, decisions: [],
  };
  const base = exercise(assignment);
  const expr = (source: string): LabAssertion => ({ kind: 'expression', source });
  const host = "endpoint('REVIEW')";
  const current = host + ".events.filter(e => e.outcome === 'allowed' && e.target === '" + reportPath +
    "' && (e.action === 'assess.save' || e.action === 'file.write' || e.action === 'file.remove'))";
  const verified = (part: string) => [
    expr(`(${current}.map(e => e.action).at(-1) ?? '') === 'assess.save'`),
    expr(`(${current}.map(e => e.reason).at(-1) ?? '').includes(' ${part} ')`),
  ];
  const tasks = [
    { id: 'scope', title: 'Review the approved source', description: 'Accept the scope and open the complete record set with the assigned account.', points: 10,
      assertions: [expr('range().scopeAccepted === true'), expr(`${host}.events.some(e => e.actor === 'reviewer' && e.action === 'assess.open' && e.outcome === 'allowed' && e.reason === '${name}')`),
        expr(`${host}.fixture.files.some(f => f.path === '${observationPath}' && f.content === ${JSON.stringify(original)})`)] },
    { id: 'findings', title: 'Classify the original observations', description: 'Identify the finding in each row before applying any controls.',
      points: 25, assertions: verified('findings'), hint: 'Use the original observation, including the time, even after the retest changes the outcome.' },
    { id: 'limits', title: 'Contain the policy exception', description: 'The saved retest meets every upper limit in the mandate.',
      points: 25, assertions: verified('limits'), hint: 'Compare the result for each exception with the approved amount. A change of label cannot adjust delivery.' },
    { id: 'service', title: 'Preserve the required service', description: 'All approved activity remains available in the retest.',
      points: 25, assertions: verified('service'), hint: 'Check each authorized row. A broad rule can silently suppress required activity.' },
    { id: 'handoff', title: 'Document a change and a positive control', description: 'Save a current report citing a changed record and an unaffected record with positive delivery.',
      points: 15, assertions: verified('handoff'), hint: 'Include both record IDs and explain the comparison. Your instructor can review the reasoning in the report.' },
  ];
  return {
    ...base, description: item.outcome, difficulty: 2, estimatedMinutes: 24, labType: 'troubleshoot', tasks,
    tags: ['assessment', 'defense', 'retest'], objectives: tasks.map(task => task.title),
    instructions: [
      '## Assignment', item.mandate, purpose,
      '## Inspect the baseline',
      'Open REVIEW → Desktop → Endpoint workspace. Accept the scope and select Control review. Open the records. Classify the original finding for every row. The observations are retained school examples.',
      '## Test a change',
      'Select a control and run the retest. Compare the delivered ' + item.unit + ' before and after. Try a different combination and watch for service loss. Each run starts with the same evidence and uses only these observations.',
      '## Give the owner a handoff',
      'Explain one change and one unaffected, working service. Cite both record IDs in the reason and mention a remaining limitation. Save the report. The latest saved version is graded. Reopen the records to inspect or download a verified copy.',
    ].join('\n\n'),
    build() {
      const world = base.build();
      const review = world.devices.find(device => device.id === 'review')!;
      const endpoint = fixture(assignment);
      review.endpoint = { ...endpoint, files: [...endpoint.files, {
        path: reportPath, kind: 'file', owner: 'reviewer', group: 'reviewers', mode: 0o600,
        classification: 0, content: '', acl: [], quarantined: false,
      }] };
      world.objectives = tasks.map(task => task.title);
      return world;
    },
  };
}

export const ETHICAL_ASSESSMENT_LABS: readonly ScenarioInfo[] = [...cases.slice(0, 2).map(exercise), ...reviewCases.map(retestLab), exercise(cases[2]!)];
