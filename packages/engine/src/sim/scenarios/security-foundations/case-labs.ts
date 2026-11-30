import type { EndpointFixture } from '../../../contracts/security.js';
import type { LabAssertion, ScenarioInfo } from '../../../contracts/scenario.js';
import { device, topology } from '../kit.js';

interface CaseLab {
  readonly name: string;
  readonly title: string;
  readonly topic: string;
  readonly seed: number;
  readonly lesson: string;
  readonly objective: string;
  readonly evidence: string;
  readonly finding: string;
  readonly control: string;
  readonly proof: string;
  readonly worked: string;
  readonly artifacts?: { readonly files: Readonly<Record<string, string>>; readonly instruction: string };
}

const caseFixture = (evidence: string, artifacts: Readonly<Record<string, string>> = {}): EndpointFixture => ({
  format: 'netforge.endpoint/1',
  os: 'linux',
  hostname: 'security-case-01',
  groups: ['analysts'],
  users: [{ id: 'analyst', name: 'Security analyst', groups: ['analysts'], roles: ['analyst'], clearance: 1, administrator: true, disabled: false, attributes: { department: 'security', location: 'lab' } }],
  files: [
    { path: '/', kind: 'directory', owner: 'analyst', group: 'analysts', mode: 0o755, classification: 0, content: '', acl: [], quarantined: false },
    { path: '/home', kind: 'directory', owner: 'analyst', group: 'analysts', mode: 0o755, classification: 0, content: '', acl: [], quarantined: false },
    { path: '/home/analyst', kind: 'directory', owner: 'analyst', group: 'analysts', mode: 0o755, classification: 0, content: '', acl: [], quarantined: false },
    { path: '/home/analyst/case.txt', kind: 'file', owner: 'analyst', group: 'analysts', mode: 0o644, classification: 0, content: evidence, acl: [], quarantined: false },
    { path: '/home/analyst/answer.txt', kind: 'file', owner: 'analyst', group: 'analysts', mode: 0o600, classification: 0, content: '', acl: [], quarantined: false },
    ...Object.entries(artifacts).map(([name, content]) => ({ path: '/home/analyst/' + name, kind: 'file' as const, owner: 'analyst', group: 'analysts', mode: 0o444, classification: 0, content, acl: [], quarantined: false })),
  ],
  policy: {
    accessModels: ['dac'], roleRules: [], attributeRules: [],
    applicationAllowlist: { enabled: false, paths: [] },
    firewall: { enabled: false, defaultIn: 'deny', defaultOut: 'allow', rules: [] },
    protection: { enabled: false, quarantineOnExecute: true },
  },
  services: [],
  jobs: [],
});

const reportContains = (value: string): LabAssertion => ({
  kind: 'expression',
  source: `endpoint('HOST').fixture.files.find(file => file.path === '/home/analyst/answer.txt').content.includes(${JSON.stringify(value)})`,
});

function caseLab(item: CaseLab): ScenarioInfo {
  const rubric = [
    { id: 'interpret', title: 'Interpret the evidence', description: 'State the key finding supported by the case file.', expected: `finding: ${item.finding}`, points: 40, hint: 'Name the observed fact and its security meaning; do not claim an action that is not in the evidence.' },
    { id: 'control', title: 'Choose a proportionate control', description: 'Recommend a control that addresses the finding and preserves authorized work.', expected: `control: ${item.control}`, points: 30, hint: 'Choose a control that targets this risk and keeps the legitimate service or user need in scope.' },
    { id: 'evidence', title: 'Identify the verification evidence', description: 'Name the evidence that would show the control worked.', expected: `evidence: ${item.proof}`, points: 30, hint: 'Use a record or observable outcome that can be checked after the change.' },
  ] as const;
  return {
    name: item.name,
    title: item.title,
    description: item.objective,
    category: 'security-lab',
    labType: 'build',
    course: 'Security foundations',
    topic: item.topic,
    version: 1,
    difficulty: 1,
    estimatedMinutes: 18,
    seed: item.seed,
    tags: ['security-foundations', 'case-study', 'manual-rubric'],
    objectives: [item.objective],
    instructions: [
      '## Situation',
      '',
      item.objective,
      '',
      '## Examine the case',
      '',
      '1. Open HOST and use the simulated analyst account in the Endpoint desktop.',
      '2. Read `/home/analyst/case.txt` before making a decision.',
      ...(item.artifacts ? [item.artifacts.instruction] : []),
      '3. Record one supported finding, one proportionate control, and one way to verify it in `/home/analyst/answer.txt`.',
      '',
      'Use this exact response shape, replacing each bracketed value with your own words: `echo "finding: [finding]; control: [control]; evidence: [evidence]" > /home/analyst/answer.txt`.',
      'The report is a simulated exercise artifact. It does not contact a real service or execute a real attack.',
      '',
      '## Assessment',
      '',
      'The grader scores the supported finding, the control choice, and the verification evidence separately. A correct control with an unsupported finding does not receive a complete score.',
      '',
      '## Worked response',
      '',
      `echo "finding: ${item.finding}; control: ${item.control}; evidence: ${item.proof}" > /home/analyst/answer.txt`,
    ].join('\n'),
    build: () => {
      const host = device('d_security_case', 'pc.nfpc', 'HOST', 0, 0);
      host.endpoint = caseFixture(item.evidence, item.artifacts?.files);
      return topology(item.seed, [host], [], ['Read the case file and submit a structured response.'], `Security foundations case study: ${item.topic}.`, { profile: 'P3' });
    },
    tasks: rubric.map((task) => ({
      id: task.id,
      title: task.title,
      description: task.description,
      points: task.points,
      hint: task.hint,
      assertions: [reportContains(task.expected)],
    })),
  };
}

const accessMatrixPolicy: EndpointFixture['policy'] = {
  accessModels: ['dac', 'mac', 'rbac', 'abac'],
  roleRules: [
    { role: 'analyst', prefix: '/', rights: ['execute'] },
    { role: 'analyst', prefix: '/srv', rights: ['read', 'write', 'execute'] },
    { role: 'visitor', prefix: '/', rights: ['execute'] },
  ],
  attributeRules: [
    { id: 'lab-traversal', prefix: '/', rights: ['execute'], attributes: { location: 'lab' }, hours: [0, 0] },
    { id: 'security-lab', prefix: '/srv', rights: ['read', 'write', 'execute'], attributes: { department: 'security', location: 'lab' }, hours: [0, 0] },
  ],
  applicationAllowlist: { enabled: false, paths: [] },
  firewall: { enabled: false, defaultIn: 'deny', defaultOut: 'allow', rules: [] },
  protection: { enabled: false, quarantineOnExecute: true },
};

const accessMatrixFixture = (): EndpointFixture => ({
  format: 'netforge.endpoint/1', os: 'linux', hostname: 'access-matrix-01', groups: ['analysts'],
  users: [
    { id: 'analyst', name: 'Junior analyst', groups: ['analysts'], roles: ['analyst'], clearance: 1, administrator: true, disabled: false, attributes: { department: 'security', location: 'lab' } },
    { id: 'guest', name: 'Guest reviewer', groups: [], roles: ['visitor'], clearance: 1, administrator: false, disabled: false, attributes: { department: 'security', location: 'lab' } },
    { id: 'fieldtech', name: 'Field technician', groups: [], roles: ['analyst'], clearance: 1, administrator: false, disabled: false, attributes: { department: 'facilities', location: 'lab' } },
  ],
  files: [
    { path: '/', kind: 'directory', owner: 'analyst', group: 'analysts', mode: 0o755, classification: 0, content: '', acl: [], quarantined: false },
    { path: '/home', kind: 'directory', owner: 'analyst', group: 'analysts', mode: 0o755, classification: 0, content: '', acl: [], quarantined: false },
    { path: '/home/analyst', kind: 'directory', owner: 'analyst', group: 'analysts', mode: 0o755, classification: 0, content: '', acl: [], quarantined: false },
    { path: '/home/analyst/policy.json', kind: 'file', owner: 'analyst', group: 'analysts', mode: 0o600, classification: 0, content: JSON.stringify(accessMatrixPolicy), acl: [], quarantined: false },
    { path: '/srv', kind: 'directory', owner: 'analyst', group: 'analysts', mode: 0o755, classification: 0, content: '', acl: [], quarantined: false },
    { path: '/srv/secret.txt', kind: 'file', owner: 'analyst', group: 'analysts', mode: 0o644, classification: 3, content: 'Restricted planning notes.', acl: [], quarantined: false },
    { path: '/srv/public.txt', kind: 'file', owner: 'analyst', group: 'analysts', mode: 0o666, classification: 0, content: 'Approved public status.', acl: [], quarantined: false },
    { path: '/srv/role.txt', kind: 'file', owner: 'analyst', group: 'analysts', mode: 0o644, classification: 0, content: 'Analyst role reference.', acl: [], quarantined: false },
    { path: '/srv/attribute.txt', kind: 'file', owner: 'analyst', group: 'analysts', mode: 0o644, classification: 0, content: 'Security department reference.', acl: [], quarantined: false },
  ],
  policy: {
    accessModels: ['dac'], roleRules: [], attributeRules: [],
    applicationAllowlist: { enabled: false, paths: [] },
    firewall: { enabled: false, defaultIn: 'deny', defaultOut: 'allow', rules: [] },
    protection: { enabled: false, quarantineOnExecute: true },
  },
  services: [], jobs: [],
});

const securityFoundationsAccessMatrix: ScenarioInfo = {
  name: 'sec-access-matrix',
  title: 'Compare DAC, MAC, RBAC, and ABAC in one access decision',
  description: 'Load layered access policy and verify role, attribute, and classification decisions while discretionary permissions remain permissive.',
  category: 'security-lab', labType: 'build', course: 'Security foundations', topic: 'Identity and access control',
  version: 1, difficulty: 2, estimatedMinutes: 22, seed: 41013,
  tags: ['endpoint', 'dac', 'mac', 'rbac', 'abac', 'access-control', 'least-privilege'],
  objectives: ['Apply DAC, MAC, RBAC, and ABAC together.'],
  instructions: [
    '## Situation', '',
    'HOST has permissive discretionary access bits. The analyst has clearance 1; `secret.txt` is classified 3 and `public.txt` is classified 0. The guest shares the analyst attributes but has no analyst role. The field technician has the analyst role but a different department attribute.',
    '', '## Work', '',
    '1. Open HOST Endpoint desktop as `analyst` and inspect both files.',
    '2. Review `/home/analyst/policy.json` and load the complete policy with `policy load /home/analyst/policy.json`. The policy layers DAC, MAC, RBAC and ABAC.',
    '3. As `analyst`, read `/srv/role.txt` and `/srv/attribute.txt`; both operations should be allowed.',
    '4. As `guest`, read `/srv/role.txt`; then as `fieldtech`, read `/srv/attribute.txt`. Each operation should be denied by its specific model.',
    '5. As `analyst`, attempt `cat /srv/secret.txt` and `echo test > /srv/public.txt`. Inspect the event log and confirm MAC denies read-up and write-down even though the other gates allow the operations.',
    '',
    'The administrator flag bypasses DAC only; it does not bypass MAC, RBAC or ABAC. Every selected model must permit the operation. The file mode alone cannot explain a successful policy denial.',
    '', '## Worked response', '',
    'Load the four-model policy. Verify analyst grants, guest role denial, fieldtech attribute denial, analyst read-up denial and analyst write-down denial. Match each event reason to RBAC, ABAC or MAC.',
  ].join('\n'),
  build: () => {
    const host = device('d_security_access', 'pc.nfpc', 'HOST', 0, 0);
    host.endpoint = accessMatrixFixture();
    return topology(41013, [host], [], ['Apply access models; verify decisions in endpoint events.'], 'Security foundations: endpoint access model comparison.', { profile: 'P3' });
  },
  tasks: [
    { id: 'mac-policy', title: 'Load all four access gates', description: 'Configure DAC, MAC, RBAC and ABAC together with distinct subject and object rules.', points: 20, hint: 'Load `/home/analyst/policy.json`, then inspect the policy view.', assertions: [{ kind: 'expression', source: "endpoint('HOST').fixture.policy.accessModels.includes('dac') && endpoint('HOST').fixture.policy.accessModels.includes('mac') && endpoint('HOST').fixture.policy.accessModels.includes('rbac') && endpoint('HOST').fixture.policy.accessModels.includes('abac') && endpoint('HOST').fixture.policy.roleRules.length > 0 && endpoint('HOST').fixture.policy.attributeRules.length > 0" }] },
    { id: 'read-up-denied', title: 'Deny read-up through MAC', description: 'The clearance-1 analyst cannot read a classification-3 file, even when the other selected gates allow it.', points: 10, hint: 'Read `/srv/secret.txt` as analyst and inspect the event reason.', assertions: [{ kind: 'expression', source: "endpoint('HOST').events.some(event => event.actor === 'analyst' && event.action === 'file.read' && event.target === '/srv/secret.txt' && event.outcome === 'denied' && event.reason.includes('mandatory classification'))" }] },
    { id: 'write-down-denied', title: 'Deny write-down through MAC', description: 'The analyst cannot write a higher-classification subject into a classification-0 file.', points: 10, hint: 'Attempt a harmless write to `/srv/public.txt` and confirm the MAC reason.', assertions: [{ kind: 'expression', source: "endpoint('HOST').events.some(event => event.actor === 'analyst' && event.action === 'file.write' && event.target === '/srv/public.txt' && event.outcome === 'denied' && event.reason.includes('mandatory classification'))" }] },
    { id: 'role-allowed', title: 'Allow the assigned analyst role', description: 'The analyst role permits a read that the other selected gates also allow.', points: 15, hint: 'Read `/srv/role.txt` as analyst.', assertions: [{ kind: 'expression', source: "endpoint('HOST').events.some(event => event.actor === 'analyst' && event.action === 'file.read' && event.target === '/srv/role.txt' && event.outcome === 'allowed')" }] },
    { id: 'role-denied', title: 'Refuse an unassigned role', description: 'The guest has matching attributes and DAC access but lacks the required RBAC role.', points: 15, hint: 'Read `/srv/role.txt` as guest and inspect the denial reason.', assertions: [{ kind: 'expression', source: "endpoint('HOST').events.some(event => event.actor === 'guest' && event.action === 'file.read' && event.target === '/srv/role.txt' && event.outcome === 'denied' && event.reason.includes('No assigned role'))" }] },
    { id: 'attribute-allowed', title: 'Allow matching subject attributes', description: 'The security department and lab location satisfy the ABAC rule.', points: 15, hint: 'Read `/srv/attribute.txt` as analyst.', assertions: [{ kind: 'expression', source: "endpoint('HOST').events.some(event => event.actor === 'analyst' && event.action === 'file.read' && event.target === '/srv/attribute.txt' && event.outcome === 'allowed')" }] },
    { id: 'attribute-denied', title: 'Refuse mismatched attributes', description: 'The field technician has the required role but does not match the security department attribute.', points: 15, hint: 'Read `/srv/attribute.txt` as fieldtech and inspect the denial reason.', assertions: [{ kind: 'expression', source: "endpoint('HOST').events.some(event => event.actor === 'fieldtech' && event.action === 'file.read' && event.target === '/srv/attribute.txt' && event.outcome === 'denied' && event.reason.includes('attribute or simulated-time policy'))" }] },
  ],
};

export const SECURITY_FOUNDATIONS_CASE_LABS: readonly ScenarioInfo[] = [
  securityFoundationsAccessMatrix,
  caseLab({
    name: 'sec-assets', title: 'Map an asset and its trust boundary', topic: 'Asset and impact analysis', seed: 41011,
    lesson: 'security-foundations-01-assets', objective: 'Identify the valuable asset, its trust boundary, and the impact of an unauthorized copy.',
    evidence: 'Portal incident note: the training portal stores customer contact records. A scheduled export is readable by every local account. No external transfer or account compromise is recorded.',
    finding: 'customer contact records are exposed to every local account', control: 'restrict export reads to the portal service identity', proof: 'a denied read by an ordinary local user and a successful portal service read',
    worked: 'Asset: customer contact records. Boundary: the portal host and its service identity. Impact: unauthorized disclosure. Control: restrict export reads to the service identity.',
  }),
  caseLab({
    name: 'sec-threat-model', title: 'Separate a threat from a weakness', topic: 'Threat modeling', seed: 41012,
    lesson: 'security-foundations-02-threats', objective: 'Distinguish an actor, a weakness, a possible event, its impact, and a layered control.',
    evidence: 'Change review: a public status endpoint accepts requests without an account. The endpoint returns no customer data today. A service account key is stored separately with restricted permissions.',
    finding: 'unauthenticated status requests are the weakness and could enable resource exhaustion', control: 'apply a per-source request limit while preserving authorized status checks', proof: 'rate-limit counters and a successful ordinary status check',
    worked: 'Threat: an abusive client. Weakness: no request limit on a public endpoint. Event: excessive requests consume service capacity. Control: rate limit by source and keep ordinary status checks available.',
  }),
  caseLab({
    name: 'sec-malware-patterns', title: 'Recognize propagation and recovery clues', topic: 'Malware patterns', seed: 41015,
    lesson: 'security-foundations-05-malware', objective: 'Classify a harmless fixture indicator from its process and file evidence, then choose safe containment.',
    evidence: 'Fixture event sequence: an unknown scheduled job attempted to launch `/tmp/fixture-locker`; the protection service denied the launch; three files with the same authored indicator were found; the web process remained healthy. The indicator is inert simulator data.',
    finding: 'the scheduled job attempted a fixture ransomware launch and the protection control blocked it', control: 'disable the unknown scheduled job and quarantine the authored indicator without deleting evidence', proof: 'a disabled job, a retained quarantined file, and the healthy web process',
    worked: 'The job is a persistence clue and the repeated marker is a fixture ransomware indicator. The launch was blocked. Disable the job, quarantine rather than delete, and verify the service stayed healthy.',
  }),
  caseLab({
    name: 'sec-social-engineering', title: 'Respond to a suspicious request safely', topic: 'Social engineering', seed: 41016,
    lesson: 'security-foundations-06-people', objective: 'Verify an unusual credential request through a trusted channel and preserve the message for reporting.',
    evidence: 'Message received by the analyst: “I am the help desk. Send me your one-time code now or your account will be removed.” The sender address is an external lookalike and the ticketing system shows no matching request.',
    finding: 'the message requests a one-time code from an unverified lookalike sender', control: 'do not reply or share the code and verify through the published help-desk channel', proof: 'the preserved message headers and a report linked to the verified service desk ticket',
    worked: 'Do not disclose the code. Preserve the message and headers, then contact help desk using the known directory entry and report the lookalike sender.',
  }),
  caseLab({
    name: 'sec-integrity', title: 'Detect altered evidence', topic: 'Integrity and signatures', seed: 41017,
    lesson: 'security-foundations-07-hashing', objective: 'Use a trusted digest and signature result to distinguish an unchanged artifact from an altered copy.',
    evidence: 'Release manifest for library-staging revision 23. Approved SHA-256: 0b84ed99da6306c7c371fc404afc2067e69f062ae00fe4745aabf97e97de6904. The publisher supplied this verified manifest through the school release channel. The signature verification record identifies the training root as trusted. Compare collected.txt and reacquired.txt with the approved digest.',
    artifacts: {
      files: {
        'collected.txt': 'library-staging\nrevision=23\naccess=guest\n',
        'reacquired.txt': 'library-staging\nrevision=23\naccess=faculty\n',
      },
      instruction: '   Run `sha256sum /home/analyst/collected.txt` and `sha256sum /home/analyst/reacquired.txt`. Compare both results to the approved digest in the manifest.',
    },
    finding: 'the collected package differs from the signed approved manifest', control: 'reject the collected copy and reacquire it from the approved signed source', proof: 'matching recomputed digest and a valid signature on the reacquired package',
    worked: 'The digest mismatch shows the collected bytes do not match the signed manifest. Keep both copies, label the collected file untrusted, and reacquire and verify the approved package.',
  }),
  caseLab({
    name: 'sec-key-exchange', title: 'Reconstruct a safe key exchange', topic: 'Symmetric and asymmetric keys', seed: 41018,
    lesson: 'security-foundations-08-keys', objective: 'Explain how public-key authentication establishes a shared symmetric session key without sending the private key.',
    evidence: 'Protocol note: the client validates the server public-key identity, contributes ephemeral key material, and both sides derive the same session key. The server private key never appears on the wire.',
    finding: 'the shared session key is derived from authenticated ephemeral exchange material', control: 'validate the server identity and reject a mismatched public-key fingerprint', proof: 'matching session transcript hashes and a verified server fingerprint',
    worked: 'The private key is not exchanged. Check the certificate identity, authenticate the key exchange, derive the session key at both peers, and compare transcript evidence.',
  }),
  caseLab({
    name: 'sec-certificate-chain', title: 'Validate a certificate chain', topic: 'Certificates and trust', seed: 41019,
    lesson: 'security-foundations-09-certificates', objective: 'Validate issuer signatures, service identity, validity time, and revocation before trusting a certificate.',
    evidence: 'Service certificate chains to the training root and is within its validity dates. Its subject alternative name is `portal.training.invalid`; the requested name is `payroll.training.invalid`. Revocation status is good.',
    finding: 'the certificate identity does not match the requested payroll service name', control: 'issue a certificate with the correct service identity and keep chain and revocation checks enabled', proof: 'a valid chain, matching subject alternative name, valid dates, and good revocation status',
    worked: 'Reject the mismatched identity even though the issuer and dates are valid. Reissue for payroll.training.invalid and retest every chain, time, identity, and revocation check.',
  }),
  caseLab({
    name: 'sec-tls-handshake', title: 'Diagnose an authenticated TLS session', topic: 'TLS session security', seed: 41020,
    lesson: 'security-foundations-10-tls', objective: 'Separate protocol negotiation, peer identity, and encrypted application data when diagnosing a TLS failure.',
    evidence: 'Handshake record: client and server share TLS 1.3 and cipher support. The certificate chain is trusted, but the requested host name is absent from the certificate. No application request was sent.',
    finding: 'TLS stopped at identity validation before any application request was sent', control: 'correct the certificate name while retaining normal certificate validation', proof: 'a completed authenticated handshake followed by an application response',
    worked: 'The version and cipher overlap; the identity check fails. Correct the certificate name, keep validation enabled, then verify a completed handshake and an application response.',
  }),
  caseLab({
    name: 'sec-recover-workstation', title: 'Recover a workstation without losing evidence', topic: 'Resilience and recovery', seed: 41021,
    lesson: 'security-foundations-11-recovery', objective: 'Contain a compromised workstation, preserve its evidence, and restore service from a verified clean state.',
    evidence: 'Workstation report: an unauthorized process is running from a user-writable temporary directory; an approved backup from yesterday passes its integrity check; the business service can fail over to a healthy peer.',
    finding: 'the running process originated from a user-writable temporary path', control: 'isolate the workstation, preserve a forensic copy, and restore from the verified backup after review', proof: 'the preserved image hash, a clean restored service check, and documented return to production',
    worked: 'Isolate first, preserve memory and disk evidence under the case record, validate the backup, rebuild, and verify service and monitoring before reconnecting.',
  }),
  caseLab({
    name: 'sec-first-incident', title: 'Triage and report a small incident', topic: 'Incident triage', seed: 41022,
    lesson: 'security-foundations-12-triage', objective: 'Build a defensible incident timeline, contain proportionately, and state what remains uncertain.',
    evidence: 'Timeline: 09:02 analyst login succeeded from the office subnet; 09:06 a new scheduled job appeared; 09:07 the endpoint blocked an unknown executable; 09:09 the approved web service returned healthy checks. No evidence identifies who created the job.',
    finding: 'an unknown scheduled job preceded a blocked executable and the service remained healthy', control: 'disable the job, preserve its owner and file metadata, and review the account without claiming attribution', proof: 'ordered endpoint events, retained job metadata, and successful service health checks after containment',
    worked: 'Record the ordered times and source logs. Contain the job and preserve metadata. Report that the service stayed healthy and attribution is unknown; do not infer an actor from timing alone.',
  }),
];

export { securityFoundationsAccessMatrix };
