/** ENT-12. Graded evidence comes from the learner's forwarding events, never the disposable grader's pings. */
import type { LabAssertion, ScenarioInfo } from '../../contracts/scenario.js';
import { SEC } from '../../contracts/time.js';
import { MASK24, MASK32, PC, ROUTER, configFragmentFault, configText, device, link, section, topology } from './kit.js';
import { pcConfig } from './templates.js';

const desk = '10.17.0.10', orders = '10.44.8.40', spare = '10.44.8.41', restricted = '10.44.80.40';
const lan = 'GigabitEthernet0/0', wan = 'GigabitEthernet0/1', peer = '10.17.12.2';
const wrong = 'ip route 10.44.80.0 ' + MASK24 + ' ' + peer;
const correct = 'ip route 10.44.8.0 ' + MASK24 + ' ' + peer;
const reference = 'flash:service.cfg';
const lookup = 'show ip route ' + orders;
const goals = ['Capture a route baseline', 'Locate the failed packet', 'Identify the incorrect prefix', 'Restore only the service network', 'Prove the path changed'];
const iface = (name: string, ip: string, mask = MASK24) =>
  section('interface ' + name, ['ip address ' + ip + ' ' + mask, 'no shutdown']);

function build() {
  const base = [['hostname EDGE'], iface(lan, '10.17.0.1'), iface(wan, '10.17.12.1')];
  const edge = device('edge', ROUTER, 'EDGE', 333, 185, configText([...base, [correct]]));
  edge.files = [{ fs: 'flash', path: 'service.cfg', content: configText([
    ['! NetForge NFOS configuration', 'version 1.0'],
    ['service timestamps debug datetime msec', 'service timestamps log datetime msec'], ['hostname EDGE'],
    section('interface ' + lan, ['ip address 10.17.0.1 ' + MASK24]),
    section('interface ' + wan, ['ip address 10.17.12.1 ' + MASK24]),
    section('interface Serial0/0/0', ['shutdown']), section('interface Serial0/0/1', ['shutdown']), [correct],
  ]) }];
  return topology(532, [
    device('desk', PC, 'DESK', 90, 185, pcConfig('DESK', desk, MASK24, '10.17.0.1')), edge,
    device('hub', ROUTER, 'HUB', 575, 185, configText([
      ['hostname HUB'], iface(lan, peer), iface('Loopback0', orders, MASK32), iface('Loopback1', spare, MASK32),
      iface('Loopback2', restricted, MASK32), ['ip route 10.17.0.0 ' + MASK24 + ' 10.17.12.1'],
    ])),
  ], [link('desk-edge', 'desk', 'GigabitEthernet0', 'edge', lan), link('edge-hub', 'edge', wan, 'hub', lan)],
  goals, 'The HUB service network has two replicas. The adjacent records network must remain private.', { profile: 'P3' });
}

const state = 'device("EDGE").diagnostics';
const test = (expr: string): LabAssertion => ({ kind: 'expression', source: '!!' + state + ' && ' + expr });
const baseline = 'c.before.command === "' + lookup + '" && !c.before.winner';
const packet = 'p.condition.source === "' + desk + '" && p.condition.destination === "' + orders + '" && p.protocol === 1 && p.icmpType === 8' +
  ' && p.steps.some(s => s.stage === "receive" && s.port === "' + lan + '")';
const failed = packet + ' && p.steps.some(s => s.stage === "drop" && s.reason === "no-route")';
const forwarded = packet + ' && p.steps.some(s => s.stage === "route" && s.prefix === "10.44.8.0/24" && s.nextHop === "' + peer + '")' +
  ' && p.steps.some(s => s.stage === "transmit" && s.port === "' + wan + '")';
const changed = baseline + ' && c.after && c.after.winner && c.after.winner.prefix === "10.44.8.0/24"' +
  ' && c.after.winner.nextHop === "' + peer + '" && c.after.winner.iface === "' + wan + '"';
const ping = (ip: string, allowed: boolean, restart = false): LabAssertion => ({
  kind: 'connectivity', from: 'DESK', to: 'HUB', toAddress: ip, expect: allowed ? 'success' : 'fail',
  ...(restart ? { after: [{ reload: 'EDGE' }], settleMs: 60000 } : {}),
});
const setup = ['diagnostic baseline ' + lookup, 'debug platform condition ipv4 ' + desk + ' ' + orders,
  'debug platform condition interface ' + lan + ' ingress', 'debug platform condition start', 'debug ip packet'];
const probe = 'ping ' + orders;
export const EVIDENCE_ACTIVITY = [
  { from: 'DESK', lines: [probe] },
  { from: 'EDGE', lines: ['enable', 'show platform packet-trace summary', 'show platform packet-trace packet 1',
    'show archive config differences running-config ' + reference, 'configure terminal', 'no ' + wrong, correct, 'end', 'write memory',
    'diagnostic compare ' + lookup] },
  { from: 'DESK', lines: [probe] },
  { from: 'EDGE', lines: ['enable', 'debug platform condition stop', 'undebug all', 'show platform packet-trace summary'] },
] as const;

export const enarsiEvidence: ScenarioInfo = {
  name: 'enarsi-evidence', title: 'Trace the missing orders route', course: 'Advanced routing and services',
  category: 'ccnp-lab', topic: 'Conditional packet tracing', version: 1, seed: 532, build, objectives: goals,
  labType: 'troubleshoot', difficulty: 3, estimatedMinutes: 40,
  faults: [configFragmentFault(50 * SEC, 'edge', ['no ' + correct, wrong, 'do write memory'])],
  description: 'Find the first failed forwarding decision and prove the repair with two packet paths and a route comparison.',
  instructions: [
    '## Orders disappeared after a route change', '',
    'Run to idle first. A maintenance change lands at 50 simulated seconds. DESK (10.17.0.10) needs both order replicas, 10.44.8.40 and 10.44.8.41, through EDGE. Records at 10.44.80.40 must be unreachable. HUB serves all three addresses. Change only EDGE and retain evidence for review.', '',
    '1. On EDGE use `diagnostic baseline show ip route 10.44.8.40` before making changes. Check the interface states and the next-hop address on the HUB link.',
    '2. Match the IPv4 pair from DESK to the first replica with `debug platform condition ipv4 <source> <destination>`. Optionally add `debug platform condition interface GigabitEthernet0/0 ingress`. Start with `debug platform condition start`. Use `debug ip packet` for matching console output.',
    '3. On DESK issue `ping 10.44.8.40` and run to idle. Read EDGE’s Processes tab or `show platform packet-trace summary`, then `show platform packet-trace packet 1`. Locate the first failed decision.',
    '4. On EDGE compare running-config with flash:service.cfg in that order using `show archive config differences`. Identify the incorrect static prefix. Correct the routing table for the full /24 without allowing the records network. Save the repair with `write memory`.',
    '5. Use `diagnostic compare show ip route 10.44.8.40` on EDGE. Repeat the same DESK ping, allow it to finish, then issue `debug platform condition stop` and `undebug all`. Keep both traces and the comparison. Verify the second replica and test the restricted address.',
  ].join('\n'),
  tasks: [
    { id: 'baseline', title: goals[0]!, points: 15, description: 'Record the initial missing route for the first replica.',
      assertions: [test(state + '.comparisons.some(c => ' + baseline + ')')],
      feedbackOnFail: 'Keep the destination-specific lookup taken before repairing the route.' },
    { id: 'capture', title: goals[1]!, points: 20, description: 'Trace the original DESK echo request through its forwarding failure on EDGE.',
      assertions: [test(state + '.paths.some(p => ' + failed + ')')],
      feedbackOnFail: 'Filter the exact request direction. An interface-only trace or the return error does not identify the original request.' },
    { id: 'diagnose', title: goals[2]!, points: 15, description: 'Identify the unwanted route by comparing the running state against the approved file.',
      assertions: [{ kind: 'expression', source: '!!device("EDGE").recovery && device("EDGE").recovery.history.some(h => h.action === "compared" && h.url === "' + reference + '" && h.removed.includes("' + wrong + '"))' }],
      feedbackOnFail: 'Use running-config as the left side and the approved service file as the right while the incorrect static remains.' },
    { id: 'repair', title: goals[3]!, points: 25, description: 'Route both replicas through HUB and keep records private, including after a restart.',
      assertions: [{ kind: 'table', device: 'EDGE', table: 'rib', where: { key: '10.44.8.0/24', source: 'S', nextHop: peer }, exists: true },
        { kind: 'table', device: 'EDGE', table: 'rib', where: { key: '10.44.80.0/24' }, exists: false },
        ping(orders, true), ping(spare, true), ping(restricted, false), ping(orders, true, true), ping(spare, true, true), ping(restricted, false, true)],
      feedbackOnFail: 'A single host route leaves the second replica offline. A broad route or the original entry exposes records. Check the saved routes too.' },
    { id: 'verify', title: goals[4]!, points: 25, description: 'Compare the same lookup, retain a later forwarded request on the correct link and stop capture.',
      assertions: [test('!' + state + '.active && ' + state + '.comparisons.some(c => ' + changed + ')'),
        test(state + '.paths.some(p => ' + forwarded + ' && ' + state + '.paths.some(old => old.number < p.number && ' + failed.replaceAll('p.', 'old.') + '))')],
      feedbackOnFail: 'Keep a failed request and a later forwarded request in the buffer. Compare against the original baseline and stop tracing.' },
  ],
  solution: { EDGE: setup.map(line => 'do ' + line) },
};
