/** CCNA 3 lesson 30: management traffic, live notifications and packet evidence. */
import type { ScenarioInfo } from '../../../contracts/scenario.js';
import { MASK24, PC, ROUTER, SERVER, SWITCH, accessPort, configText, device, link, section, topology } from '../kit.js';
import { pcConfig } from '../templates.js';

/** The learner generates a real link transition after the receiver and agent have been configured. */
export const MONITORING_LAB_ACTIONS = Object.freeze([
  { from: 'R1', lines: ['enable', 'configure terminal', 'interface GigabitEthernet0/1', 'shutdown', 'no shutdown', 'end'] },
  { from: 'NMS', lines: ['snmpget -v2c -c NMS-RO 10.30.0.1 1.3.6.1.2.1.1.5.0', 'snmpget -v3 -l authPriv -u observer -a md5 -A MonitorAuth1 -x aes -X MonitorPriv1 10.30.0.1 1.3.6.1.2.1.1.5.0'] },
] as const);

export const ccna3WatchTheNetwork: ScenarioInfo = {
  name: 'ccna3-watch-the-network', version: 1, category: 'ccna3-lab', labType: 'guided', course: 'CCNA 3', topic: 'Managing the network',
  title: 'Watching the network',
  description: 'Limit polling to a management station, collect a live link notification, mirror traffic to an analyzer and compare a visible v2c community with an authenticated private v3 exchange.',
  objectives: ['Restrict a read-only SNMP community by source', 'Receive an SNMP linkDown notification', 'Configure a local SPAN session and observe copied packets', 'Configure an authPriv SNMPv3 user', 'Explain why a v2c community is visible on the wire'],
  tags: ['SNMP', 'SNMPv3', 'SPAN', 'monitoring', 'capture'], difficulty: 2, estimatedMinutes: 40,
  requires: [PC, ROUTER, SERVER, SWITCH], seed: 330,
  instructions: [
    '## Management and user networks', '',
    'NMS is 10.30.0.100/24, directly connected to R1 GigabitEthernet0/0 (10.30.0.1). R1 GigabitEthernet0/1 (10.30.1.1/24) joins SW1 FastEthernet0/1. PC1 (10.30.1.10) uses FastEthernet0/2; ANALYZER uses FastEthernet0/3. The analyzer needs no IP address to receive mirror copies.', '',
    '## Poll only from NMS', '',
    '1. On R1, create standard ACL NMS-MANAGERS with permit host 10.30.0.100. The implicit deny excludes PC1 and every other source.',
    '2. Configure snmp-server community NMS-RO ro NMS-MANAGERS. On NMS, open the SNMP manager and GET 1.3.6.1.2.1.1.5.0 from 10.30.0.1 with v2c community NMS-RO. The value is R1. WALK 1.3.6.1.2.1.2.2.1.2 to read its interface names.', '',
    '## Collect a notification', '',
    '3. Enable service snmptrap on at NMS. On R1 configure snmp-server host 10.30.0.100 version 2c NMS-TRAPS and snmp-server enable traps snmp linkdown linkup.',
    '4. Cut and reconnect the R1–SW1 cable, or shut and re-enable R1 GigabitEthernet0/1. Keep the NMS cable connected. Advance the simulation, then inspect NMS’s SNMP traps table for linkDown. This task checks the live notification; export alone does not preserve received traps.', '',
    '## Mirror a packet and compare security', '',
    '5. On SW1, set monitor session 1 source interface FastEthernet0/1 both and monitor session 1 destination interface FastEthernet0/3. Capture at ANALYZER and ping R1 from PC1. The analyzer receives a copy without becoming part of the forwarding path.',
    '6. On R1, configure snmp-server group OPS v3 priv and snmp-server user observer OPS v3 auth md5 MonitorAuth1 priv aes 128 MonitorPriv1. Use these lab credentials in NMS’s SNMP manager with authPriv, then repeat the GET.',
    '7. Capture at R1 GigabitEthernet0/0 and repeat the v2c GET. Filter snmp.community == "NMS-RO": the community is readable. The grade repeats a GET in a disposable copy to check this evidence.', '',
    'The simulator implements keyed MD5 authentication. Its SHA option and privacy transform are educational simulations; the aes command does not imply real AES encryption. Keep these example keys inside the lab.',
    'Allow about a minute for boot. After each request or cable change, advance a few simulated seconds before checking.',
  ].join('\n'),
  build: () => topology(330, [
    device('r1', ROUTER, 'R1', 320, 160, configText([['hostname R1'], section('interface GigabitEthernet0/0', [`ip address 10.30.0.1 ${MASK24}`, 'no shutdown']), section('interface GigabitEthernet0/1', [`ip address 10.30.1.1 ${MASK24}`, 'no shutdown'])])),
    device('nms', SERVER, 'NMS', 100, 160, pcConfig('NMS', '10.30.0.100', MASK24, '10.30.0.1')),
    device('sw1', SWITCH, 'SW1', 540, 160, configText([['hostname SW1'], ...[1, 2, 3].map((n) => accessPort(`FastEthernet0/${n}`, 1, { portfast: true }))])),
    device('pc1', PC, 'PC1', 760, 70, pcConfig('PC1', '10.30.1.10', MASK24, '10.30.1.1')),
    device('analyzer', PC, 'ANALYZER', 760, 260, configText([['hostname ANALYZER']])),
  ], [link('nms-r1', 'nms', 'GigabitEthernet0', 'r1', 'GigabitEthernet0/0'), link('r1-sw1', 'r1', 'GigabitEthernet0/1', 'sw1', 'FastEthernet0/1'), link('pc1-sw1', 'pc1', 'GigabitEthernet0', 'sw1', 'FastEthernet0/2'), link('analyzer-sw1', 'analyzer', 'GigabitEthernet0', 'sw1', 'FastEthernet0/3')], ['Restrict polling', 'Receive linkDown', 'Mirror user traffic', 'Configure authPriv', 'Observe the v2c community'], 'The management cable stays connected during the LAN failure. SPAN destination FastEthernet0/3 is reserved for ANALYZER.', { profile: 'P3' }),
  tasks: [
    { id: 'polling', title: 'Read-only polling from NMS', description: 'The NMS-RO community is read-only and restricted to the management station.', points: 20,
      assertions: [
        { kind: 'config', device: 'R1', path: 'snmp-server.community.NMS-RO', contains: 'ro NMS-MANAGERS' },
        { kind: 'aclDecision', device: 'R1', list: 'NMS-MANAGERS', packet: { proto: 'ip', src: 'NMS', dst: 'R1' }, expect: 'permit' },
        { kind: 'aclDecision', device: 'R1', list: 'NMS-MANAGERS', packet: { proto: 'ip', src: 'PC1', dst: 'R1' }, expect: 'deny' },
        { kind: 'aclDecision', device: 'R1', list: 'NMS-MANAGERS', packet: { proto: 'ip', src: '10.30.0.101', dst: 'R1' }, expect: 'deny' },
      ] },
    { id: 'notification', title: 'Receive a real linkDown', description: 'NMS listens for notifications and has received R1’s LAN failure.', points: 20,
      assertions: [{ kind: 'config', device: 'NMS', path: 'service.snmptrap', contains: 'on' }, { kind: 'config', device: 'R1', path: 'snmp-server.host', contains: '10.30.0.100' }, { kind: 'table', device: 'NMS', table: 'snmp-traps', where: { trap: 'linkDown' }, exists: true }] },
    { id: 'mirror', title: 'See the copied packet', description: 'Session 1 mirrors both directions of R1’s switch port to ANALYZER, where an ICMP probe is observed.', points: 20,
      assertions: [{ kind: 'config', device: 'SW1', path: 'monitor.session.1.source', contains: 'FastEthernet0/1 both' }, { kind: 'config', device: 'SW1', path: 'monitor.session.1.destination', contains: 'FastEthernet0/3' }, { kind: 'packetSeen', at: { device: 'ANALYZER', port: 'GigabitEthernet0' }, filter: 'icmp', drive: { probe: { from: 'PC1', to: 'R1' } } }] },
    { id: 'private-user', title: 'Require authentication and privacy', description: 'OPS requires privacy; observer has MD5 authentication and privacy credentials.', points: 20,
      assertions: [{ kind: 'config', device: 'R1', path: 'snmp-server.group.OPS', contains: 'v3 priv' }, { kind: 'config', device: 'R1', path: 'snmp-server.user.observer', contains: 'OPS v3 auth md5' }, { kind: 'config', device: 'R1', path: 'snmp-server.user.observer', contains: 'priv aes 128' }] },
    { id: 'clear-community', title: 'Observe the v2c community', description: 'An NMS-RO GET is visible at R1’s management interface; a source restriction does not encrypt it.', points: 20, dependsOn: ['polling'],
      assertions: [{ kind: 'config', device: 'R1', path: 'snmp-server.community.NMS-RO', contains: 'ro NMS-MANAGERS' }, { kind: 'packetSeen', at: { device: 'R1', port: 'GigabitEthernet0/0' }, filter: 'snmp.community == "NMS-RO"', drive: { snmp: { from: 'NMS', to: 'R1', community: 'NMS-RO', oid: '1.3.6.1.2.1.1.5.0' }, runMs: 10_000 } }] },
  ],
  solution: {
    R1: ['ip access-list standard NMS-MANAGERS', 'permit host 10.30.0.100', 'exit', 'snmp-server community NMS-RO ro NMS-MANAGERS', 'snmp-server host 10.30.0.100 version 2c NMS-TRAPS', 'snmp-server enable traps snmp linkdown linkup', 'snmp-server group OPS v3 priv', 'snmp-server user observer OPS v3 auth md5 MonitorAuth1 priv aes 128 MonitorPriv1'],
    NMS: ['service snmptrap on'],
    SW1: ['monitor session 1 source interface FastEthernet0/1 both', 'monitor session 1 destination interface FastEthernet0/3'],
  },
};

export const CCNA3_MGMT_LABS: readonly ScenarioInfo[] = Object.freeze([ccna3WatchTheNetwork]);
