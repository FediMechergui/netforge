/** Enterprise assurance exercise. A classroom key, a UDP burst and both receivers live inside the simulation. */
import type { LabAssertion, ScenarioInfo } from '../../contracts/scenario.js';
import { MASK24, PC, ROUTER, SERVER, configText, device, link, section, topology } from './kit.js';
import { pcConfig } from './templates.js';

const desk = '10.0.1.10', edge = '10.0.12.1', clock = '10.0.12.2', logs = '10.0.23.20';
const key = 'ntp authentication-key 17 cmac-aes-128 ClassTimeLab2026';
const peer = 'ntp server ' + clock + ' key 17';
const lan = 'GigabitEthernet0/0', wan = 'GigabitEthernet0/1';
const action = 'flow start ' + logs + ' pps 10 size 160 port 17001 count 12';
export const ASSURANCE_ACTIVITY = [{ from: 'DESK', lines: [action] }] as const;
const goals = [
  'Select authenticated time', 'Withhold trust after a key change', 'Export unsampled telemetry',
  'Log the matching permit', 'Correlate the two observations',
];
function iface(port: string, address: string) {
  return section('interface ' + port, ['ip address ' + address + ' ' + MASK24, 'no shutdown']);
}

function build() {
  return topology(524, [
    device('desk', PC, 'DESK', 90, 195, pcConfig('DESK', desk, MASK24, '10.0.1.1')),
    device('edge', ROUTER, 'EDGE', 300, 195, configText([
      ['hostname EDGE'], iface(lan, '10.0.1.1'), iface(wan, edge),
      ['ip route 10.0.23.0 ' + MASK24 + ' ' + clock],
    ])),
    device('clock', ROUTER, 'CLOCK', 515, 195, configText([
      ['hostname CLOCK'], iface(lan, clock), iface(wan, '10.0.23.1'),
      ['ip route 10.0.1.0 ' + MASK24 + ' ' + edge],
      ['ntp master 2'], ['ntp authenticate'], [key], ['ntp trusted-key 17'],
    ])),
    device('log', SERVER, 'LOG', 725, 195, configText([['hostname LOG'], section('interface GigabitEthernet0', ['ip address ' + logs + ' ' + MASK24]),
      ['ip default-gateway 10.0.23.1'], ['syslog-server enable'], ['ntp master 1']])),
  ], [
    link('desk-edge', 'desk', 'GigabitEthernet0', 'edge', lan),
    link('edge-clock', 'edge', wan, 'clock', lan),
    link('clock-log', 'clock', wan, 'log', 'GigabitEthernet0'),
  ], goals, 'CLOCK serves signed time and collects IPFIX. LOG receives syslog and offers a separate unsigned clock.', { profile: 'P3' });
}

const process = (device: string, service: string, path: string, equals: string | number | boolean): LabAssertion =>
  ({ kind: 'process', device, process: service, path, equals });
const authenticated = process('EDGE', 'ntp', 'peers.keyId=17.authenticated', true);
const required = process('EDGE', 'ntp', 'auth.required', true);
const correlation: LabAssertion = { kind: 'expression', source: `device("CLOCK").processes.some(p => p.state.records && p.state.records.some(r =>
  r.observationDomainId === 524 && r.exporterAddress === "10.0.12.1" && r.protocol === 17 &&
  r.source === "10.0.1.10" && r.destination === "10.0.23.20" && r.destinationPort === 17001 &&
  r.packets === 12 && r.ipOctets === 1920 && !r.samplingInterval &&
  r.flowStartMilliseconds > 0 && Math.abs(r.flowEndMilliseconds - r.flowStartMilliseconds - 1100) <= 1 &&
  table("LOG", "syslog-messages").some(l =>
    l.hostname === "EDGE" && l.from === r.exporterAddress && l.severity === 6 && l.stamp === r.startStamp &&
    l.message.includes("list 114 line 10 permitted udp " + r.source + "(" + String(r.sourcePort) + ") -> " + r.destination + "(17001), 1 packet") &&
    table("EDGE", "clock").some(c => c.authenticationKeyId === 17 && c.since <= l.updatedAt))))` };
const receipt = { kind: 'table', device: 'LOG', table: 'syslog-messages', where: { from: edge, hostname: 'EDGE', severity: 6 },
  whereOps: { message: { op: 'contains', value: 'permitted udp ' + desk } }, exists: true } as const;

export const encorAssurance: ScenarioInfo = {
  name: 'encor-assurance', title: 'Reconcile a burst with the collector clock',
  category: 'ccnp-lab', course: 'Enterprise core', topic: 'Network assurance', version: 1,
  difficulty: 3, labType: 'build', estimatedMinutes: 35, seed: 524, objectives: goals, build,
  description: 'Decide whether one permit log and a multi-packet flow describe the same burst. Require verified time before collecting the evidence.',
  instructions: [
    '## One message, twelve packets', '',
    'A desk sends twelve inventory updates. The audit team expects one log per packet. Reproduce the observation and compare the first packet time, source port and destination at the two collectors.',
    '', '1. CLOCK at 10.0.12.2 is the approved stratum-2 reference. LOG at 10.0.23.20 offers an unapproved unsigned clock and already listens for syslog. On EDGE enable NTP authentication. Configure and trust simulation key 17 using cmac-aes-128 and the 16-character value ClassTimeLab2026. Bind key 17 to the approved server.',
    '2. Run to idle. Confirm with `show ntp authentication` and `show ntp status`. Require signed time even if another server is added. Leave the reference configuration intact.',
    '3. On CLOCK enable the default IPFIX collector. On EDGE create exporter AUDIT to 10.0.12.2 port 4739 in observation domain 524. Create monitor BURST with sample-one-in 1 and idle-timeout 1. Observe incoming packets on Gi0/0.',
    '4. Send informational and more severe logs from EDGE to LOG. Use UTC datetime stamps with milliseconds. Apply access list 114 inbound on Gi0/0. Use sequence 10 to permit and log UDP from host 10.0.1.10 to host 10.0.23.20 destination port 17001. Permit other IPv4 traffic without logging.',
    '5. After time is verified, run this in the DESK console. Use Run to idle for the burst and export to finish.', '', '```', action, '```', '',
    '6. Compare `show ipfix collector` on CLOCK with the syslog entry in LOG’s Services tab. Check that the first packet matches the logged tuple. The receiving host can use a different clock. Retry with a new burst if a collector missed the original.',
  ].join('\n'),
  tasks: [
    { id: 'time', title: goals[0]!, points: 20, description: 'Follow CLOCK with key 17 and a verified CMAC sample.',
      assertions: [authenticated, process('EDGE', 'ntp', 'peers.keyId=17.algorithm', 'cmac-aes-128'),
        { kind: 'fact', device: 'EDGE', fact: 'ntp.peer', equals: 'CLOCK' }, { kind: 'fact', device: 'EDGE', fact: 'ntp.stratum', equals: 3 }],
      feedbackOnFail: 'Check the algorithm, shared value, trust and key binding separately.' },
    { id: 'trust', title: goals[1]!, points: 20, description: 'Keep routing available and refuse the unsigned backup if key 17 is revoked.',
      assertions: [authenticated, required, { kind: 'connectivity', from: 'DESK', to: 'LOG', expect: 'success', settleMs: 5000,
        after: [{ config: { device: 'EDGE', lines: ['no ntp trusted-key 17', 'ntp server ' + logs] } }],
        then: [{ kind: 'fact', device: 'EDGE', fact: 'ntp.synced', equals: false }, process('EDGE', 'ntp', 'peers.keyId=17.authenticated', false)] }],
      feedbackOnFail: 'Verify global enforcement and avoid an unsigned fallback. Keep control traffic reachable.' },
    { id: 'flows', title: goals[2]!, points: 20, description: 'Configure full ingress collection in domain 524.',
      assertions: [process('CLOCK', 'ipfix', 'collectorPort', 4739), process('EDGE', 'ipfix', 'exporters.name=AUDIT.destination', clock),
        process('EDGE', 'ipfix', 'exporters.name=AUDIT.observationDomainId', 524), process('EDGE', 'ipfix', 'exporters.name=AUDIT.port', 4739),
        process('EDGE', 'ipfix', 'monitors.name=BURST.exporter', 'AUDIT'), process('EDGE', 'ipfix', 'monitors.name=BURST.sampleOneIn', 1),
        process('EDGE', 'ipfix', 'monitors.name=BURST.idleTimeoutSeconds', 1), process('EDGE', 'ipfix', 'interfaceMonitors.iface=' + lan + '.monitor', 'BURST')],
      feedbackOnFail: 'Check input direction, sampling, timeout and the listener on CLOCK.' },
    { id: 'logs', title: goals[3]!, points: 15, description: 'Keep the first permit record on LOG with the correct sender and severity.',
      assertions: [{ kind: 'fact', device: 'EDGE', fact: 'logging.trap', equals: 'informational' },
        { kind: 'config', device: 'EDGE', path: 'service.timestamps.log', equals: 'timestamps log datetime msec' }, receipt],
      feedbackOnFail: 'An informational permit reaches LOG only after the first matching packet. Send the burst after logging is ready.' },
    { id: 'join', title: goals[4]!, points: 25, description: 'Match the UDP burst by exporter, domain, endpoints, packet count and time.',
      assertions: [authenticated, receipt, { kind: 'table', device: 'LOG', table: 'flows',
        where: { src: desk, dst: logs, dstPort: 17001, received: 12, lost: 0, ended: true }, exists: true }, correlation],
      feedbackOnFail: 'Use a fresh twelve-packet burst after verified time. Wait for the idle timeout and match the source port in both observations.' },
  ],
  solution: {
    CLOCK: ['ipfix collector'],
    EDGE: ['ntp authenticate', key, 'ntp trusted-key 17', peer,
      'flow exporter AUDIT destination ' + clock + ' port 4739 observation-domain 524',
      'flow monitor BURST exporter AUDIT sample-one-in 1 idle-timeout 1',
      'service timestamps log datetime msec', 'logging host ' + logs, 'logging trap informational',
      'access-list 114 permit udp host ' + desk + ' host ' + logs + ' eq 17001 log', 'access-list 114 permit ip any any',
      'interface ' + lan, 'ip flow monitor BURST input', 'ip access-group 114 in', 'exit'],
  },
};
