import type { LabAssertion, ScenarioInfo } from '../../contracts/scenario.js';
import { hashSecret, secretTokens } from '../../cli/secrets.js';
import { MASK24, PC, ROUTER, SWITCH, accessPort, configText, device, link, section, topology } from './kit.js';
import { pcConfig } from './templates.js';

const inside = '10.52.1.1', outside = '10.52.2.1', directory = '10.52.1.2';
const desk = '10.52.1.10', spare = '10.52.1.11', portal = '10.52.1.40';
const seed = 525;
const hosts = ['desk', 'reserve', 'auth', 'portal'];
const port = (n: number) => 'GigabitEthernet0/' + n;
const address = (n: number, ip: string) => section('interface ' + port(n), ['ip address ' + ip + ' ' + MASK24, 'no shutdown']);
const guide = ['Use the directory', 'Restrict remote lines', 'Recover during quiet mode', 'Protect the router', 'Keep the service reachable'];

function build() {
  const edge = configText([
    ['hostname EDGE', 'ip domain-name campus.lab', 'crypto key generate rsa modulus 1024', 'ip ssh version 2',
      'ip ssh authentication-retries 1'],
    address(0, inside), address(1, outside),
    section('line vty 0 4', ['transport input ssh', 'login local', 'exec-timeout 2 0']),
  ]);
  const auth = configText([
    ['hostname AUTH', 'radius-server client ' + inside + ' key School52',
      'username manager privilege 15 secret ' + secretTokens(hashSecret('auth', 'Shift52')).join(' ')],
    address(0, directory), ['ip route 10.52.2.0 ' + MASK24 + ' ' + inside],
  ]);
  const sw = configText([['hostname SW'], ...hosts.map((_, i) => accessPort('FastEthernet0/' + (i + 1), 1, {portfast: true})),
    accessPort('GigabitEthernet0/1', 1, {portfast: true})]);
  return topology(seed, [
    device('guest', PC, 'GUEST', 95, 255, pcConfig('GUEST', '10.52.2.10', MASK24, outside)),
    device('edge', ROUTER, 'EDGE', 310, 255, edge), device('sw', SWITCH, 'SW', 540, 255, sw),
    device('desk', PC, 'DESK', 580, 80, pcConfig('DESK', desk, MASK24, inside)),
    device('reserve', PC, 'RESERVE', 800, 100, pcConfig('RESERVE', spare, MASK24, inside)),
    device('auth', ROUTER, 'AUTH', 800, 275, auth),
    device('portal', PC, 'PORTAL', 665, 435, pcConfig('PORTAL', portal, MASK24, inside)),
  ], [
    link('visitor', 'guest', 'GigabitEthernet0', 'edge', port(1)),
    link('staff', 'edge', port(0), 'sw', 'GigabitEthernet0/1'),
    ...hosts.map((id, i) => link('lan-' + id, 'sw', 'FastEthernet0/' + (i + 1), id, id === 'auth' ? port(0) : 'GigabitEthernet0')),
  ], guide, 'GUEST can use PORTAL. Only the two management desks may sign in to EDGE. During quiet mode only RESERVE may try.', {profile: 'P3'});
}

type Service = Extract<LabAssertion, {kind: 'service'}>;
const signIn: Service = {kind: 'service', from: 'DESK', to: 'EDGE', service: 'ssh', expect: 'success',
  user: 'manager', password: 'Shift52', aaa: {source: 'radius', role: 'admin', accountingAt: 'AUTH'}, timeoutMs: 6500};

function burst(portNumber: number, count: number, pace: number, conform: number, exceed: number): LabAssertion {
  return {kind: 'traffic', runMs: 2300,
    flows: [{id: 'probe', from: 'GUEST', to: 'EDGE', dst: outside, dstPort: portNumber, sizeBytes: 500, count, pps: pace}],
    expect: [{receiver: 'EDGE', flow: 'probe', controlPlane: {
      className: portNumber === 17052 ? 'STATUS' : 'class-default', conform, exceed, dropped: exceed}}]};
}
const through: LabAssertion = {kind: 'traffic', runMs: 1600, flows: [
  {id: 'records', from: 'GUEST', to: 'PORTAL', dst: portal, dstPort: 17052, sizeBytes: 500, pps: 20, count: 10},
], expect: [{receiver: 'PORTAL', flow: 'records', maxLossPct: 0}]};
export const SECURITY_ACTIVITY = [{from: 'GUEST', lines: [
  'flow start 10.52.2.1 pps 20 size 500 port 17052 count 10',
  'flow start 10.52.1.40 pps 20 size 500 port 17052 count 10',
]}] as const;

export const encorSecurity: ScenarioInfo = {
  name: 'encor-security', title: 'Protect the router and keep the portal open', topic: 'Management security',
  course: 'Enterprise core', category: 'ccnp-lab', labType: 'build', version: 1, seed, difficulty: 3, estimatedMinutes: 42,
  tags: ['CoPP', 'RADIUS', 'SSH', 'quiet mode', 'segmentation'], requires: [PC, ROUTER, SWITCH], build, objectives: guide,
  description: 'Keep management access recoverable during a login block. Limit a status burst at the router without slowing the same traffic to a campus service.',
  instructions: [
    '## Change request', '',
    'Configure EDGE from its console. The staff interface Gi0/0 is 10.52.1.1. AUTH at 10.52.1.2 trusts that address. DESK is .10, RESERVE is .11 and PORTAL is .40. GUEST reaches Gi0/1 at 10.52.2.1. Use the disposable values only.', '',
    '1. Use RADIUS host 10.52.1.2 with key `School52`. Enable AAA, use the default RADIUS login group and send start and stop records. Keep SSH only. From DESK try `ssh -l manager 10.52.1.1` with `Shift52` and then exit.',
    '2. Apply standard list 10 to VTY 0 through 4. Permit DESK and RESERVE only. A valid account on GUEST must be refused before authentication.',
    '3. After two failed logins within 20 seconds, block new remote logins for 20 seconds. Use list 11 to let only RESERVE authenticate during the pause. Inspect `show login`. The grader exercises recovery and expiry on a separate network.',
    '4. In list 115 select UDP destination port 17052. Match that list in class STATUS. In policy GUARD police the class at 8000 bits/s with 1500 bytes of burst. Attach to control-plane input. Keep other traffic unmetered.',
    '5. Filter the guest interface inbound with list 114. Deny guest IP traffic to AUTH and allow the remaining traffic. Confirm GUEST can still reach PORTAL.', '',
    '## Test the boundary', '',
    'Run these commands on GUEST, letting the clock advance after each.', '',
    ...SECURITY_ACTIVITY[0].lines.map(line => '`' + line + '`'), '',
    'Compare `show policy-map control-plane input` on EDGE before and after each run. The first burst adds ten matches and seven drops. The second adds no matches. Check the received flow on PORTAL. If both bursts lose packets, inspect the interface attachments.',
  ].join('\n'),
  tasks: [
    {id: 'central', title: guide[0]!, points: 20, description: 'Open a privileged SSH session and close its accounting record on AUTH.',
      assertions: [signIn, {kind: 'fact', device: 'EDGE', fact: 'vty.transport', equals: 'ssh'}],
      feedbackOnFail: 'Check the shared key and both AAA lists. A local session cannot prove directory access.'},
    {id: 'sources', title: guide[1]!, points: 15, description: 'Let RESERVE sign in and refuse GUEST even with the right password.',
      assertions: [{...signIn, from: 'RESERVE'}, {kind: 'fact', device: 'EDGE', fact: 'vty.accessClass', equals: '10'},
        ...['GUEST', 'PORTAL'].map((from): Service => ({kind: 'service', from, to: 'EDGE', service: 'ssh',
          user: 'manager', password: 'Shift52', expect: 'refused'}))],
      feedbackOnFail: 'Apply list 10 to the remote lines. A failed password and a source refusal are different decisions.'},
    {id: 'quiet', title: guide[2]!, points: 20, description: 'Pause DESK, admit RESERVE through the directory, then admit DESK again.',
      assertions: [{...signIn, quiet: {attempts: 2, window: 20, block: 20, recoveryFrom: 'RESERVE'}}],
      feedbackOnFail: 'The quiet-mode list must exclude DESK even though the ordinary VTY list admits it.'},
    {id: 'limit', title: guide[3]!, points: 25, description: 'Police local status packets. Allow a slower stream and leave the neighboring port alone.',
      assertions: [{kind: 'process', device: 'EDGE', process: 'ipv4', path: 'controlPlane.classes.name=STATUS.rateBps', equals: 8000},
        {kind: 'process', device: 'EDGE', process: 'ipv4', path: 'controlPlane.classes.name=STATUS.burstBytes', equals: 1500},
        burst(17052, 10, 20, 3, 7), burst(17052, 4, 2, 4, 0), burst(17053, 10, 20, 0, 0)],
      feedbackOnFail: 'Use a local input policy. Check both the destination port and the action for excess packets.'},
    {id: 'boundary', title: guide[4]!, points: 20, description: 'Block guest traffic to AUTH without dropping any of the ten forwarded portal datagrams.',
      assertions: [{kind: 'acl', device: 'EDGE', list: '114', type: 'extended', applied: [{iface: port(1), dir: 'in'}]},
        {kind: 'aclDecision', device: 'EDGE', list: '114', packet: {proto: 'udp', src: 'GUEST', dst: 'AUTH', dstPort: 1812}, expect: 'deny'},
        {kind: 'aclDecision', device: 'EDGE', list: '114', packet: {proto: 'tcp', src: 'GUEST', dst: 'AUTH', dstPort: 22}, expect: 'deny'},
        {kind: 'connectivity', from: 'GUEST', to: 'AUTH', expect: 'fail'},
        {kind: 'connectivity', from: 'DESK', to: 'AUTH', expect: 'success'},
        {kind: 'connectivity', from: 'GUEST', to: 'PORTAL', expect: 'success'}, through],
      feedbackOnFail: 'Check the destination of the guest denial and make sure the status policer is off the guest interface.'},
  ],
  solution: {EDGE: [
    'radius-server host 10.52.1.2 key School52', 'aaa new-model', 'aaa authentication login default group radius',
    'aaa accounting exec default start-stop group radius',
    'access-list 10 permit host 10.52.1.10', 'access-list 10 permit host 10.52.1.11',
    'line vty 0 4', 'access-class 10 in', 'exit', 'access-list 11 permit host 10.52.1.11',
    'login block-for 20 attempts 2 within 20', 'login quiet-mode access-class 11',
    'access-list 115 permit udp any any eq 17052', 'class-map match-all STATUS', 'match access-group 115', 'exit',
    'policy-map GUARD', 'class STATUS', 'police 8000 1500', 'exit', 'exit',
    'control-plane', 'service-policy input GUARD', 'exit',
    'access-list 114 deny ip 10.52.2.0 0.0.0.255 host 10.52.1.2', 'access-list 114 permit ip any any',
    'interface GigabitEthernet0/1', 'ip access-group 114 in', 'exit',
  ]},
};
