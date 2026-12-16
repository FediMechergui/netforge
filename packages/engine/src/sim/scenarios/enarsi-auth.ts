/** ENARSI. Test each stage against actual exchanges in a fresh grading copy. */
import { encodeReversibleSecret } from '../../cli/secrets.js';
import { NF_WORLD_EPOCH_UNIX_MS } from '../../contracts/clock.js';
import type { LabAssertion, LabFault, ScenarioInfo } from '../../contracts/scenario.js';
import { MASK24, MASK30, PC, ROUTER, configText, device, link, section, topology } from './kit.js';
import { pcConfig } from './templates.js';

const seed = 519;
const objectives = ['Restore authenticated forwarding', 'Stage the successor key', 'Keep both directions up with clock skew',
  'Retire the old key', 'Reject a bad signature'];
const uplink = 'GigabitEthernet0/0', local = 'GigabitEthernet0/1';
const chain = 'CAMPUS', oldKey = 'Cedar10', newKey = 'Maple20';
const start = '00:00:00 1 Jan 2019', endSend = '08:00:00 6 Jan 2025', endAccept = '08:02:00 6 Jan 2025';
const send = 'send-lifetime ' + endSend + ' infinite', accept = 'accept-lifetime 07:58:00 6 Jan 2025 infinite';
const left = '192.0.2.0/24', right = '198.51.100.0/24';
const secret = (value: string) => 'key-string ' + encodeReversibleSecret(value);
function router(n: 1 | 2, lan: string) {
  return configText([
    ['hostname R' + n], ['service password-encryption'],
    section('key chain ' + chain, [
      ...section('key 10', [secret(n === 1 ? 'Typo10' : oldKey), 'cryptographic-algorithm hmac-sha-256',
        'send-lifetime ' + start + ' ' + endSend, 'accept-lifetime ' + start + ' ' + endAccept]),
      ...(n === 2 ? section('key 20', [secret(newKey), 'cryptographic-algorithm hmac-sha-384', send, accept]) : []),
    ]),
    section('interface ' + uplink, ['ip address 10.10.12.' + n + ' ' + MASK30, 'ip ospf network point-to-point',
      'ip ospf authentication key-chain ' + chain, 'no shutdown']),
    section('interface ' + local, ['ip address ' + lan + '.1 ' + MASK24, 'no shutdown']),
    section('router ospf 1', ['router-id ' + [n, n, n, n].join('.'), 'network 10.10.12.0 0.0.0.3 area 0',
      'network ' + lan + '.0 0.0.0.255 area 0', 'passive-interface ' + local]),
  ]);
}

function build() {
  return topology(seed, [
    device('office', PC, 'OFFICE', 75, 185, pcConfig('OFFICE', '192.0.2.10', MASK24, '192.0.2.1')),
    device('r1', ROUTER, 'R1', 300, 185, router(1, '192.0.2')),
    device('r2', ROUTER, 'R2', 555, 185, router(2, '198.51.100')),
    device('archive', PC, 'ARCHIVE', 780, 185, pcConfig('ARCHIVE', '198.51.100.10', MASK24, '198.51.100.1')),
  ], [
    link('office-r1', 'office', 'GigabitEthernet0', 'r1', local),
    link('r1-r2', 'r1', uplink, 'r2', uplink),
    link('archive-r2', 'archive', 'GigabitEthernet0', 'r2', local),
  ], objectives, 'Repair the CAMPUS keys on R1. R2 is the reference peer for the scheduled change.', { profile: 'P3' });
}

function clocks(r1: number, r2: number): LabFault[] {
  return [r1, r2].map((seconds, index) => ({ clock: { device: 'R' + (index + 1), unixMs: NF_WORLD_EPOCH_UNIX_MS + seconds * 1000 } }));
}
function signed(device: string, key: number, accepted: string): LabAssertion {
  return { kind: 'table', device, table: 'ospf-interfaces', exists: true, where: {
    port: uplink, auth: 'key-chain', authChain: chain, authAlgorithm: key === 10 ? 'hmac-sha-256' : 'hmac-sha-384',
    authKeyId: key, authAcceptIds: accepted, adjacent: 1,
  } };
}
const routes: LabAssertion[] = [
  { kind: 'table', device: 'R1', table: 'rib', where: { key: right, source: 'O', nextHop: '10.10.12.2' }, exists: true },
  { kind: 'table', device: 'R2', table: 'rib', where: { key: left, source: 'O', nextHop: '10.10.12.1' }, exists: true },
];
function exchange(r1: number, r2: number, first: number, second: number, accepted: string, feedback: string): LabAssertion {
  return { kind: 'connectivity', from: 'OFFICE', to: 'ARCHIVE', expect: 'success', after: clocks(r1, r2), settleMs: 50_000,
    then: [signed('R1', first, accepted), signed('R2', second, accepted), ...routes], feedback };
}

export const enarsiOspfAuth: ScenarioInfo = {
  name: 'enarsi-ospf-auth', title: 'Rotate the campus routing keys without an outage',
  category: 'ccnp-lab', course: 'Advanced routing and services', topic: 'OSPF authentication',
  labType: 'troubleshoot', version: 1, difficulty: 3, estimatedMinutes: 35, seed, objectives, build,
  description: 'Repair a refused Hello, stage a new signing key and keep the archive reachable when two router clocks disagree.',
  instructions: [
    '## Maintenance ticket', '',
    'OFFICE cannot reach ARCHIVE at 198.51.100.10. The physical link works. Use R2 as the reference and make changes to R1 only. Preserve OSPF process 1 and authentication on GigabitEthernet0/0.',
    '',
    '1. Compare `show ip ospf interface gi0/0`, `show clock` and `show key chain CAMPUS`. A clock starting in 2020 represents the period before the maintenance window. The checker advances only its own router copies.',
    '2. In the CAMPUS chain, repair key 10. Its lab value is `Cedar10` with HMAC-SHA-256. Keep its existing send and accept times.',
    '3. Stage key 20 with lab value `Maple20` and HMAC-SHA-384. On 6 January 2025 start accepting it at 07:58:00 UTC and start sending it at 08:00:00 UTC. Both new lifetimes are infinite.',
    '4. Compare key IDs and the routes learned on each side. The checker tests both possible one-minute clock differences and checks that key 10 is retired at 08:02:00 UTC.',
    '5. Predict what happens if a peer signs with the correct ID and a different key string. The checker tests that case separately. Keep the working chain in place.',
  ].join('\n'),
  tasks: [
    { id: 'repair', title: 'Restore the current adjacency', points: 20,
      description: 'The current key works before the maintenance window and each LAN is learned through OSPF.',
      assertions: [...routes, { kind: 'neighbor', device: 'R1', protocol: 'ospf', neighbor: 'R2', state: 'full' },
        exchange(-300, -300, 10, 10, '10', 'Verify key 10 on both interfaces and keep key 20 inactive before the overlap.')] },
    { id: 'stage', title: 'Accept the next key before using it', points: 20,
      description: 'Both routers still send key 10 while they can already verify key 20.',
      assertions: [exchange(-115, -115, 10, 10, '10,20', 'Check the accept-lifetime start for key 20.')] },
    { id: 'skew', title: 'Keep both directions authenticated', points: 25,
      description: 'Traffic survives a one-minute difference with either router ahead.',
      assertions: [exchange(0, -60, 20, 10, '10,20', 'R1 needs to send the new key and accept the old one.'),
        exchange(-60, 0, 10, 20, '10,20', 'R1 needs to accept the new key while sending the old one.')] },
    { id: 'retire', title: 'Retire the original key', points: 20,
      description: 'Only key 20 is accepted after the overlap. The two LANs still communicate.',
      assertions: [exchange(130, 130, 20, 20, '20', 'Check the expiration of key 10 and the send lifetime of key 20.')] },
    { id: 'reject', title: 'Withdraw routes on a bad signature', points: 15,
      description: 'Verify a healthy session first. Changing only the peer’s signing secret must end the adjacency and remove both learned routes.',
      assertions: [exchange(150, 150, 20, 20, '20', 'Establish a working session with the new key before testing a refusal.'),
        { kind: 'connectivity', from: 'OFFICE', to: 'ARCHIVE', expect: 'fail', settleMs: 65_000,
          after: [...clocks(150, 150), { config: { device: 'R2', lines: ['key chain CAMPUS', ' key 20', '  key-string Different20'] } }],
          then: [
            { kind: 'table', device: 'R1', table: 'ospf-interfaces', where: { port: uplink, authKeyId: 20, adjacent: 0 }, exists: true },
            { kind: 'table', device: 'R1', table: 'rib', where: { key: right }, exists: false },
            { kind: 'table', device: 'R2', table: 'rib', where: { key: left }, exists: false },
          ] }] },
  ],
  solution: { R1: ['key chain CAMPUS', 'key 10', 'key-string ' + oldKey, 'exit', 'key 20', 'key-string ' + newKey,
    'cryptographic-algorithm hmac-sha-384', accept, send, 'exit', 'exit'] },
};
