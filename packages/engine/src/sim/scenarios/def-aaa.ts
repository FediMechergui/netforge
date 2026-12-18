import type { LabAssertion, ScenarioInfo } from '../../contracts/scenario.js';
import { hashSecret, secretTokens } from '../../cli/secrets.js';
import { MASK24, PC, ROUTER, configText, device, link, section, topology } from './kit.js';
import { pcConfig } from './templates.js';

const seed = 44112;
const login = (device: string, name: string, privilege: number, password: string) =>
  'username ' + name + ' privilege ' + privilege + ' secret ' + secretTokens(hashSecret(device, password)).join(' ');
const edge = configText([
  ['hostname EDGE', 'ip domain-name access.lab', 'crypto key generate rsa modulus 1024', 'ip ssh version 2',
    'ip ssh authentication-retries 1', login('edge', 'recovery', 15, 'Rescue41'), login('edge', 'observer', 15, 'Local41')],
  section('interface GigabitEthernet0/0', ['ip address 10.41.1.1 ' + MASK24, 'no shutdown']),
  section('interface GigabitEthernet0/1', ['ip address 10.41.2.1 ' + MASK24, 'no shutdown']),
  section('line vty 0 4', ['transport input ssh', 'login local', 'exec-timeout 1 0']),
]);
const directory = configText([
  ['hostname AUTH', login('auth', 'lead', 15, 'Lead41'), login('auth', 'observer', 1, 'Read41')],
  section('interface GigabitEthernet0/0', ['ip address 10.41.2.2 ' + MASK24, 'no shutdown']),
]);

type Probe = Extract<LabAssertion, {kind: 'service'}>;
function probe(user: string, password: string, aaa: NonNullable<Probe['aaa']>, outage = false): Probe {
  return {kind: 'service', from: 'DESK', to: 'EDGE', service: 'ssh', user, password, aaa,
    expect: aaa.role ? 'success' : 'fail', timeoutMs: 8000, ...(outage ? {after: [{powerOff: 'AUTH'}]} : {})};
}

export const defAaa: ScenarioInfo = {
  name: 'def-aaa', category: 'security-lab', labType: 'build', course: 'Network defense',
  topic: 'Device identity', title: 'Keep recovery access without overriding a rejection',
  description: 'Move SSH logins to a central directory. Verify who decides, which role is assigned and where session records arrive.',
  seed, version: 1, requires: [PC, ROUTER], difficulty: 3, estimatedMinutes: 34,
  tags: ['security', 'AAA', 'RADIUS', 'SSH', 'accounting'],
  objectives: [
    'Set up a shared RADIUS trust relationship and remote login policy.',
    'Keep central authorization separate from local access during an outage.',
    'Match a start and stop record by session ID on the accounting server.',
  ],
  instructions: [
    '## Management change', '',
    'DESK reaches EDGE by SSH at `10.41.1.1`. EDGE uses `10.41.2.1` toward AUTH at `10.41.2.2`. AUTH is a simulated router running the directory service. Use only the disposable training values below. Keep the EDGE console open while testing.', '',
    '1. On AUTH allow the address EDGE uses toward the directory with `radius-server client ADDRESS key Campus41`.',
    '2. On EDGE configure `radius-server host ADDRESS key Campus41`, set `radius-server timeout 2` and enable `aaa new-model`.',
    '3. Use `aaa authentication login default group radius local`. Keep SSH as the only remote transport. Use `show aaa servers` to check the order.',
    '4. Enable `aaa accounting exec default start-stop group radius` on EDGE.', '',
    '## Test a decision', '',
    'On DESK run `ssh -l observer 10.41.1.1` and enter `Read41`. Expect an operator prompt. Try `enable`, then `exit`. On EDGE compare `show aaa sessions` with `show aaa accounting` on AUTH. Match both records by session ID.', '',
    'Repeat with `lead` and `Lead41` for an administrator prompt. The local password `Local41` for observer must fail while AUTH answers. So must the local-only account `recovery` with `Rescue41`.', '',
    '## Outage drill', '',
    'Temporarily shut down the AUTH interface. Try recovery again. Wait for the reply deadline, then verify the fallback entry in `show aaa history` on EDGE. Restore the interface before grading. Check my work repeats the outage on a separate simulation and compares the accounting records for a new session.',
  ].join('\n'),
  build: () => topology(seed, [
    device('desk', PC, 'DESK', 150, 240, pcConfig('DESK', '10.41.1.10', MASK24, '10.41.1.1')),
    device('edge', ROUTER, 'EDGE', 460, 240, edge),
    device('auth', ROUTER, 'AUTH', 770, 240, directory),
  ], [
    link('management', 'desk', 'GigabitEthernet0', 'edge', 'GigabitEthernet0/0'),
    link('directory', 'edge', 'GigabitEthernet0/1', 'auth', 'GigabitEthernet0/0'),
  ], ['SSH from DESK', 'RADIUS from EDGE', 'Session audit on AUTH'],
  'Keep the directory authoritative while it is available. Retain local recovery for outages.', {profile: 'P3'}),
  tasks: [
    {id: 'access', title: 'Authenticate a directory administrator', points: 20,
      description: 'Admit lead centrally over SSH and retain SSH-only transport.',
      assertions: [{kind: 'fact', device: 'EDGE', fact: 'vty.transport', equals: 'ssh'},
        probe('lead', 'Lead41', {source: 'radius', role: 'admin'})],
      feedbackOnFail: 'Check the client address on AUTH, the shared lab key and the EDGE login list.'},
    {id: 'role', title: 'Honor the directory role', points: 20,
      description: 'Grant observer the operator role despite the privileged local account.',
      assertions: [probe('observer', 'Read41', {source: 'radius', role: 'operator'})],
      feedbackOnFail: 'Use the central role supplied by AUTH. Keep the observer account unprivileged there.'},
    {id: 'reject', title: 'Respect an explicit rejection', points: 20,
      description: 'Reject local-only credentials when the directory answers.',
      assertions: [probe('observer', 'Local41', {source: 'radius'}), probe('recovery', 'Rescue41', {source: 'radius'})],
      feedbackOnFail: 'A negative reply is conclusive. A timeout cannot provide this evidence.'},
    {id: 'outage', title: 'Recover during a server outage', points: 20,
      description: 'When AUTH is offline, accept only the correct recovery secret using fallback.',
      assertions: [probe('recovery', 'Rescue41', {source: 'fallback', role: 'admin'}, true),
        probe('recovery', 'Old41', {source: 'fallback'}, true)],
      feedbackOnFail: 'Keep local after group radius and set a deadline shorter than the eight-second test.'},
    {id: 'audit', title: 'Close the accounting record', points: 20,
      description: 'Confirm that AUTH received Start and Stop for the same new observer session.',
      assertions: [probe('observer', 'Read41', {source: 'radius', role: 'operator', accountingAt: 'AUTH'})],
      feedbackOnFail: 'Check session accounting and UDP delivery to the directory on port 1813.'},
  ],
  solution: {
    AUTH: ['radius-server client 10.41.2.1 key Campus41'],
    EDGE: ['radius-server host 10.41.2.2 key Campus41', 'radius-server timeout 2', 'aaa new-model',
      'aaa authentication login default group radius local', 'aaa accounting exec default start-stop group radius'],
  },
};
