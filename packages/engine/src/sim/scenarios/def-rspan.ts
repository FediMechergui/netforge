import type { LabAssertion, ScenarioInfo } from '../../contracts/scenario.js';
import { accessPort, configText, device, link, MASK24, PC, section, SWITCH, topology, trunkPort } from './kit.js';
import { pcConfig } from './templates.js';

const vlan = 911;
const gi1 = 'GigabitEthernet0/1';
const gi2 = 'GigabitEthernet0/2';
const fa1 = 'FastEthernet0/1';
const fa2 = 'FastEthernet0/2';
const sensorPort = 'FastEthernet0/24';
const nic = 'GigabitEthernet0';
const reserve = [`vlan ${vlan}`, 'remote-span', 'exit'];

function observe(device: string, port: string, filter: string, expect: 'seen' | 'absent' = 'seen'): LabAssertion {
  return { kind: 'packetSeen', at: { device, port }, dir: 'rx', filter, expect, drive: { probe: { from: 'CLIENT', to: 'APP' } } };
}

export const defRspan: ScenarioInfo = {
  name: 'def-rspan', version: 1, category: 'security-lab', course: 'Network defense', labType: 'guided',
  title: 'Observe a branch from the operations room', topic: 'Security telemetry',
  description: 'Deliver both directions of a branch conversation to a remote sensor across two switch trunks. Verify what each capture point can see.',
  difficulty: 2, estimatedMinutes: 25, seed: 4911, requires: [PC, SWITCH],
  tags: ['RSPAN', 'telemetry', '802.1Q', 'packet capture'],
  objectives: ['Reserve a transport VLAN across three switches', 'Mirror both directions at the branch',
    'Dedicate the remote analyzer port', 'Prove delivery and isolation with packet evidence'],
  instructions: [
    '## Place the sensor', '',
    'CLIENT (192.0.2.10) and APP (192.0.2.20) share branch VLAN 10 on EDGE. Only copies of their conversation should cross TRANSIT to the SOC switch. ANALYZER connects to SOC Fa0/24. DESK is an ordinary workstation on TRANSIT Fa0/2.',
    '', '1. On EDGE, TRANSIT and SOC, create VLAN 911 and enter `remote-span` in VLAN configuration mode. Use `show vlan id 911` on each switch. The inter-switch links already carry VLANs 1 and 911, with VLAN 1 native.',
    '2. On EDGE, configure `monitor session 1 source interface Fa0/1 both` and `monitor session 1 destination remote vlan 911`. The session number belongs to EDGE.',
    '3. On SOC, configure `monitor session 2 source remote vlan 911` and `monitor session 2 destination interface Fa0/24`. Inspect both switches with `show monitor session`. TRANSIT needs only its transport VLAN and trunks.',
    '4. Start a NetScope capture on the SOC analyzer session and on TRANSIT Gi0/1. Ping 192.0.2.20 from CLIENT. On the trunk, filter on `dot1q.vid == 911 and icmp`. At the analyzer, filter on `icmp and not dot1q` and identify the request and reply.',
    '5. Capture on DESK while repeating the ping. A quiet desk capture is meaningful only if CLIENT gets a reply and the analyzer sees both directions.',
    '', '## Diagnose a missing direction', '',
    'If the analyzer sees requests only, check the source direction on EDGE. If it sees neither direction, follow VLAN 911 one trunk at a time and check its tagged membership and spanning-tree state. Use the correction that keeps ordinary workstations outside the capture path.',
  ].join('\n'),
  build: () => topology(4911, [
    device('client', PC, 'CLIENT', 70, 60, pcConfig('CLIENT', '192.0.2.10', MASK24)),
    device('app', PC, 'APP', 70, 240, pcConfig('APP', '192.0.2.20', MASK24)),
    device('edge', SWITCH, 'EDGE', 245, 150, configText([['hostname EDGE'], section('vlan 10', ['name BRANCH']),
      accessPort(fa1, 10, { portfast: true }), accessPort(fa2, 10, { portfast: true }), trunkPort(gi1, { allowed: '1,911' })])),
    device('transit', SWITCH, 'TRANSIT', 445, 150, configText([['hostname TRANSIT'], trunkPort(gi1, { allowed: '1,911' }),
      trunkPort(gi2, { allowed: '1,911' }), accessPort(fa2, 1, { portfast: true })])),
    device('desk', PC, 'DESK', 445, 300),
    device('soc', SWITCH, 'SOC', 645, 150, configText([['hostname SOC'], trunkPort(gi1, { allowed: '1,911' }),
      accessPort(sensorPort, 1, { portfast: true })])),
    device('analyzer', PC, 'ANALYZER', 805, 150),
  ], [
    link('client_edge', 'client', nic, 'edge', fa1), link('app_edge', 'app', nic, 'edge', fa2),
    link('edge_transit', 'edge', gi1, 'transit', gi1), link('transit_soc', 'transit', gi2, 'soc', gi1),
    link('transit_desk', 'transit', fa2, 'desk', nic), link('soc_analyzer', 'soc', sensorPort, 'analyzer', nic),
  ], ['Collect a branch ping at the remote analyzer'], 'The branch service stays on EDGE. VLAN 911 carries its mirror copies.', { profile: 'P3' }),
  tasks: [
    { id: 'transport', title: 'Prepare the transport VLAN', description: 'All three switches reserve VLAN 911 for RSPAN.',
      points: 25, assertions: ['EDGE', 'TRANSIT', 'SOC'].map(device => ({
        kind: 'table', device, table: 'vlans', where: { vlan, remoteSpan: true }, exists: true,
      })) },
    { id: 'source', title: 'Export the branch port', description: 'EDGE sends copies of both directions from the client port into VLAN 911.',
      points: 20, assertions: [
        { kind: 'config', device: 'EDGE', path: 'monitor.session.1.source', contains: `interface ${fa1} both` },
        { kind: 'config', device: 'EDGE', path: 'monitor.session.1.destination', contains: 'remote vlan 911' },
      ] },
    { id: 'analyzer', title: 'Connect the sensor', description: 'SOC takes its input from VLAN 911 and dedicates Fa0/24 to the analyzer.',
      points: 20, assertions: [
        { kind: 'config', device: 'SOC', path: 'monitor.session.2.source', contains: 'remote vlan 911' },
        { kind: 'config', device: 'SOC', path: 'monitor.session.2.destination', contains: `interface ${sensorPort}` },
      ] },
    { id: 'evidence', title: 'Verify delivery and isolation', points: 35, dependsOn: ['transport', 'source', 'analyzer'],
      description: 'A working branch ping crosses both trunks as tagged copies. ANALYZER sees the untagged request and reply. DESK sees neither.',
      assertions: [
        { kind: 'connectivity', from: 'CLIENT', to: 'APP', proto: 'icmp', expect: 'success' },
        observe('TRANSIT', gi1, 'icmp and dot1q.vid == 911'), observe('SOC', gi1, 'icmp and dot1q.vid == 911'),
        observe('ANALYZER', nic, 'icmp.type == 8 and not dot1q'), observe('ANALYZER', nic, 'icmp.type == 0 and not dot1q'),
        observe('DESK', nic, 'icmp', 'absent'),
      ] },
  ],
  solution: {
    EDGE: [...reserve, `monitor session 1 source interface ${fa1} both`, 'monitor session 1 destination remote vlan 911'],
    TRANSIT: reserve,
    SOC: [...reserve, 'monitor session 2 source remote vlan 911', `monitor session 2 destination interface ${sensorPort}`],
  },
};
