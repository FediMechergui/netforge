import type { EndpointFixture } from '../../contracts/security.js';
import type { LabAssertion, ScenarioInfo } from '../../contracts/scenario.js';
import { device, topology } from './kit.js';
import { SECURITY_FOUNDATIONS_CASE_LABS } from './security-foundations/case-labs.js';

const hostFixture: EndpointFixture = {
  format: 'netforge.endpoint/1',
  os: 'linux',
  hostname: 'training-web-01',
  groups: ['admins', 'users'],
  users: [
    { id: 'admin', name: 'Lab administrator', groups: ['admins', 'users'], roles: ['security-admin'], clearance: 3, administrator: true, disabled: false, attributes: { department: 'training' } },
    { id: 'analyst', name: 'Analyst', groups: ['users'], roles: ['analyst'], clearance: 1, administrator: false, disabled: false, attributes: { department: 'training' } },
  ],
  files: [
    { path: '/', kind: 'directory', owner: 'admin', group: 'admins', mode: 0o755, classification: 0, content: '', acl: [], quarantined: false },
    { path: '/opt', kind: 'directory', owner: 'admin', group: 'admins', mode: 0o755, classification: 0, content: '', acl: [], quarantined: false },
    { path: '/opt/netforge', kind: 'directory', owner: 'admin', group: 'admins', mode: 0o755, classification: 0, content: '', acl: [], quarantined: false },
    { path: '/opt/netforge/bin', kind: 'directory', owner: 'admin', group: 'admins', mode: 0o755, classification: 0, content: '', acl: [], quarantined: false },
    { path: '/opt/netforge/bin/web', kind: 'file', owner: 'admin', group: 'admins', mode: 0o755, classification: 0, content: 'Simulated business web service.', acl: [], quarantined: false },
    { path: '/var', kind: 'directory', owner: 'admin', group: 'admins', mode: 0o755, classification: 0, content: '', acl: [], quarantined: false },
    { path: '/var/www', kind: 'directory', owner: 'admin', group: 'admins', mode: 0o755, classification: 0, content: '', acl: [], quarantined: false },
    { path: '/var/www/index.html', kind: 'file', owner: 'admin', group: 'admins', mode: 0o644, classification: 0, content: 'Training portal is available.', acl: [], quarantined: false },
    { path: '/tmp', kind: 'directory', owner: 'admin', group: 'admins', mode: 0o777, classification: 0, content: '', acl: [], quarantined: false },
    { path: '/tmp/fixture-ransom', kind: 'file', owner: 'admin', group: 'admins', mode: 0o755, classification: 0, content: 'Inert authored indicator; never executable outside this simulator.', acl: [], threat: 'fixture-ransomware', quarantined: false },
  ],
  policy: {
    accessModels: ['dac'], roleRules: [], attributeRules: [],
    applicationAllowlist: { enabled: false, paths: [] },
    firewall: { enabled: false, defaultIn: 'deny', defaultOut: 'allow', rules: [] },
    protection: { enabled: false, quarantineOnExecute: true },
  },
  services: [{ id: 'web', executable: '/opt/netforge/bin/web', user: 'admin', arguments: [], enabled: true, listen: { protocol: 'tcp', port: 8080 } }],
  jobs: [],
};

const check = (path: string, equals: string | number | boolean): LabAssertion => ({ kind: 'expression', source: `endpoint('HOST').${path} === ${typeof equals === 'string' ? JSON.stringify(equals) : String(equals)}` });

export const securityFoundationsHostBaseline: ScenarioInfo = {
  name: 'sec-host-baseline',
  title: 'Harden a host without stopping its service',
  description: 'Enable application controls and endpoint protection, quarantine a safe fixture indicator, and preserve the simulated web service.',
  category: 'security-lab',
  labType: 'build',
  course: 'Security foundations',
  topic: 'Host hardening',
  objectives: [
    'Enable protection and an application allowlist with least disruption.',
    'Quarantine an authored indicator without executing it.',
    'Verify that the allowed business service remains running.',
  ],
  tags: ['endpoint', 'allowlist', 'protection', 'quarantine'],
  difficulty: 1,
  estimatedMinutes: 20,
  seed: 41004,
  version: 1,
  instructions: [
    '## Situation',
    '',
    'This Linux host runs the training web service. A harmless simulator fixture is marked as a ransomware indicator. It is inert data: do not try to run it.',
    '',
    '## Work',
    '',
    '1. Open HOST’s **Endpoint desktop** and select `admin`.',
    '2. In Terminal, enable endpoint protection with `policy protection on`.',
    '3. Add `/opt/netforge/bin/web` to the application allowlist, then enable it with `policy allowlist add /opt/netforge/bin/web` and `policy allowlist on`.',
    '4. Run `scan` to detect and quarantine the authored indicator. Do not delete the file or disable the service.',
    '5. Check **Files** and **Services & protection**. The indicator should be quarantined, while the web process and its simulated listening socket remain present.',
    '',
    '## Check',
    '',
    'The grader reads the endpoint’s structured state. It checks the active controls, the quarantine record, and the service process and listener.',
  ].join('\n'),
  build: () => {
    const host = device('d_security_host', 'pc.nfpc', 'HOST', 0, 0);
    host.endpoint = structuredClone(hostFixture);
    return topology(41004, [host], [], ['Harden the simulated host while preserving its known service.'], 'Security foundations: endpoint policy and safe indicator handling.', { profile: 'P3' });
  },
  tasks: [
    {
      id: 'prevention', title: 'Enable prevention controls', description: 'Turn on protection and allow only the known web executable.', points: 40,
      hint: 'Add the web executable before enabling the allowlist. Protection and allowlisting solve different problems.',
      assertions: [
        check('fixture.policy.protection.enabled', true),
        check('fixture.policy.applicationAllowlist.enabled', true),
        { kind: 'expression', source: "endpoint('HOST').fixture.policy.applicationAllowlist.paths.includes('/opt/netforge/bin/web')" },
      ],
    },
    {
      id: 'contain-indicator', title: 'Contain the indicator safely', description: 'Use the protection scan to quarantine the authored indicator without executing it.', points: 30,
      dependsOn: ['prevention'], hint: 'Run `scan`; the fixture is detected from its authored indicator.',
      assertions: [check('fixture.files[9].quarantined', true)],
    },
    {
      id: 'preserve-service', title: 'Preserve the business service', description: 'Keep the approved service enabled, running, and listening after the controls are enabled.', points: 30,
      dependsOn: ['prevention'], hint: 'Inspect the Services & protection pane. Do not stop or quarantine the web executable.',
      assertions: [
        check('fixture.services[0].enabled', true),
        check('processes[0].state', 'running'),
        check('sockets[0].state', 'listening'),
        check('sockets[0].localPort', 8080),
      ],
    },
  ],
};

const caseLabByName = (name: string): ScenarioInfo => {
  const lab = SECURITY_FOUNDATIONS_CASE_LABS.find((candidate) => candidate.name === name);
  if (lab === undefined) throw new Error(`Security Foundations is missing its authored lab ${name}.`);
  return lab;
};

/** Keep the scenario menu in the same order as the lesson sequence. */
export const SECURITY_FOUNDATIONS_LABS: readonly ScenarioInfo[] = [
  caseLabByName('sec-assets'),
  caseLabByName('sec-threat-model'),
  caseLabByName('sec-access-matrix'),
  securityFoundationsHostBaseline,
  caseLabByName('sec-malware-patterns'),
  caseLabByName('sec-social-engineering'),
  caseLabByName('sec-integrity'),
  caseLabByName('sec-key-exchange'),
  caseLabByName('sec-certificate-chain'),
  caseLabByName('sec-tls-handshake'),
  caseLabByName('sec-recover-workstation'),
  caseLabByName('sec-first-incident'),
];
