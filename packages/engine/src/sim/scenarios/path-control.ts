/** Two sites, two remote services. The failed circuit starts a hop beyond EDGE. */
import type { LabAssertion, LabFault, ScenarioInfo } from '../../contracts/scenario.js';
import { MASK24, MASK30, MASK32, PC, ROUTER, SWITCH, accessPort, cable, configText, device, link, section, topology } from './kit.js';
import { pcConfig } from './templates.js';

const lan = 'GigabitEthernet0/0', wan = 'GigabitEthernet0/1', backup = 'Serial0/0/0';
const target = '10.24.0.2', fast = '10.12.0.2', standard = '10.13.0.2';
const portal = '192.0.2.10', records = '192.0.2.9';
const ingress = 'ip policy route-map EXPRESS';
const primary = 'ip route ' + records + ' ' + MASK32 + ' ' + wan + ' ' + fast + ' 5';
const match = 'access-list 110 permit ip host 10.10.10.10 host ' + portal;
const siteRoute = 'ip route 192.0.2.0 ' + MASK24 + ' ';
const back = 'ip route 10.10.10.0 ' + MASK24 + ' ';
const policy = 'route-map EXPRESS permit 10';
const set = 'set ip next-hop verify-availability ' + fast + ' 10 track ';
const shutdown: LabFault[] = [{ shutdown: { device: 'FAST', port: wan } }];
const coreGoals = ['Measure the far end', 'Publish stable health', 'Steer only the desk', 'Keep service during a remote outage'];
const routingGoals = ['Move the probe beyond the first hop', 'Honor both hold times', 'Withdraw the stale static route', 'Repair the policy dependency', 'Restore the preferred path'];

function iface(port: string, address: string, mask = MASK30, ...extra: string[]) {
  return section('interface ' + port, ['ip address ' + address + ' ' + mask, ...extra, 'no shutdown']);
}

function build(repair: boolean) {
  const devices = [
    device('desk', PC, 'DESK', 60, 105, pcConfig('DESK', '10.10.10.10', MASK24, '10.10.10.1')),
    device('bulk', PC, 'BULK', 60, 325, pcConfig('BULK', '10.10.10.20', MASK24, '10.10.10.1')),
    device('access', SWITCH, 'ACCESS', 220, 215, configText([['hostname ACCESS'],
      ...[1, 2, 3].map(n => accessPort('FastEthernet0/' + n, 1, { portfast: true }))])),
    device('edge', ROUTER, 'EDGE', 390, 215, configText([
      ['hostname EDGE'], iface(lan, '10.10.10.1', MASK24, ...(repair ? [ingress] : [])), iface(wan, '10.12.0.1'),
      iface(backup, '10.13.0.1', MASK30, 'clock rate 1000000'),
      ['ip route ' + target + ' ' + MASK32 + ' ' + wan + ' ' + fast], [siteRoute + standard],
      ...(repair ? [
        [primary + ' permanent'], ['ip route ' + records + ' ' + MASK32 + ' ' + standard + ' 200'],
        [match], ['track 99 interface ' + wan + ' line-protocol'],
        section('ip sla 20', ['icmp-echo ' + fast + ' source-interface ' + wan, 'timeout 800', 'frequency 3']),
        ['ip sla schedule 20 life forever start-time now'],
        section('track 20 ip sla 20 reachability', ['delay down 1 up 1']),
        section(policy, ['match ip address 110', set + '99']),
      ] : []),
    ])),
    device('fast', ROUTER, 'FAST', 585, 90, configText([
      ['hostname FAST'], iface(lan, fast), iface(wan, '10.24.0.1'), [siteRoute + target], [back + '10.12.0.1'],
    ])),
    device('regular', ROUTER, 'REGULAR', 585, 340, configText([
      ['hostname REGULAR'], iface(backup, standard), iface(wan, '10.34.0.1'), [siteRoute + '10.34.0.2'], [back + '10.13.0.1'],
    ])),
    device('hub', ROUTER, 'HUB', 795, 215, configText([
      ['hostname HUB'], iface(lan, target), iface(wan, '10.34.0.2'), iface('Loopback0', portal, MASK32), iface('Loopback1', records, MASK32),
      [back + '10.34.0.1'], ['ip route 10.12.0.0 ' + MASK30 + ' 10.24.0.1'],
    ])),
  ];
  return topology(repair ? 523 : 522, devices, [
    link('desk-access', 'desk', 'GigabitEthernet0', 'access', 'FastEthernet0/1'),
    link('bulk-access', 'bulk', 'GigabitEthernet0', 'access', 'FastEthernet0/2'),
    link('edge-access', 'edge', lan, 'access', 'FastEthernet0/3'),
    link('fast-in', 'edge', wan, 'fast', lan), link('fast-far', 'fast', wan, 'hub', lan),
    cable('regular-in', 'edge', backup, 'regular', backup, 'serial-dce'), link('regular-far', 'regular', wan, 'hub', wan),
  ], repair ? routingGoals : coreGoals, 'HUB hosts the portal at 192.0.2.10 and records at 192.0.2.9. Replies to the LAN take REGULAR.', { profile: 'P3' });
}

const fact = (path: string, equals: number | string | boolean): LabAssertion => ({ kind: 'process', device: 'EDGE', process: 'ipv4', path, equals });
function probe(id: number) {
  const op = 'ipSla.operations.' + id + '.';
  return [fact(op + 'target', target), fact(op + 'sourcePort', wan), fact(op + 'frequency', 3), fact(op + 'timeout', 800),
    fact(op + 'status', 'Running'), fact(op + 'result', 'OK'), fact(op + 'schedule.life', 'forever')];
}
function track(id: number, down: number, up: number) {
  const key = 'ipSla.tracks.' + id + '.';
  return [fact(key + 'operation', id), fact(key + 'mode', 'reachability'), fact(key + 'down', down),
    fact(key + 'up', up), fact(key + 'status', 'Up')];
}
function path(from: string, address: string, viaFast: boolean, outage = false, afterRestoreMs?: number): LabAssertion {
  return { kind: 'path', from, to: 'HUB', toAddress: address, via: ['EDGE', viaFast ? 'FAST' : 'REGULAR'],
    notVia: [viaFast ? 'REGULAR' : 'FAST'], ...(outage ? { after: shutdown, settleMs: 14000 } : {}),
    ...(afterRestoreMs === undefined ? {} : { afterRestoreMs }) };
}
const policyChecks = [fact('policies.port=' + lan + '.name', 'EXPRESS'), path('DESK', portal, true), path('BULK', portal, false)];
const selected = (preferred: boolean): LabAssertion => ({ kind: 'route', device: 'EDGE', destination: records,
  source: 'S', network: records + '/32', nextHop: preferred ? fast : standard, ad: preferred ? 5 : 200 });

export const encorPbr: ScenarioInfo = {
  name: 'encor-pbr', title: 'Give the service desk a monitored express path',
  category: 'ccnp-lab', course: 'Enterprise core', topic: 'Policy-based routing', version: 1,
  difficulty: 3, labType: 'build', estimatedMinutes: 35, seed: 522, objectives: coreGoals, build: () => build(false),
  description: 'Select one source and service for a faster uplink, and let the normal route take over when a remote circuit fails.',
  instructions: [
    '## The portal opens, but which path did it use?', '',
    'Both PCs reach HUB through REGULAR. Only DESK (10.10.10.10) should use FAST for the portal at 192.0.2.10. All other traffic, including DESK to records at 192.0.2.9, must keep the ordinary route. Configure EDGE only.',
    '', '1. Verify the existing host route to 10.24.0.2, on the far side of FAST. Configure IP SLA 10 to echo that address from Gi0/1. Use an 800 ms timeout, a 3 second frequency and a continuous schedule starting now.',
    '2. Track operation 10 with reachability object 10. Delay Down by 3 seconds and Up by 5. Check `show ip sla statistics 10` and `show track 10`.',
    '3. Use extended list 110 to select IPv4 traffic from DESK to the portal. In route map EXPRESS, permit sequence 10, use the list and verify next hop 10.12.0.2 at order 10 against object 10. Apply the map on the LAN input.',
    '4. Run to idle. Test each source with `show ip policy test gi0/0 10.10.10.10 192.0.2.10` and its BULK equivalent. Compare `show ip route`. The checker shuts the remote port on FAST and restores it in copies of your network.',
  ].join('\n'),
  tasks: [
    { id: 'probe', title: coreGoals[0]!, points: 25, description: 'Measure the remote link every three seconds.', assertions: probe(10),
      feedbackOnFail: 'Check the probe source, destination, timeout and schedule. Wait for a reply.' },
    { id: 'track', title: coreGoals[1]!, points: 20, description: 'Track reachability with the requested delays.', assertions: track(10, 3, 5),
      feedbackOnFail: 'The probe can succeed before object 10 publishes Up. Advance simulation time.' },
    { id: 'policy', title: coreGoals[2]!, points: 30, description: 'Only DESK to the portal takes FAST.',
      assertions: [...policyChecks, path('DESK', records, false), path('BULK', records, false)],
      feedbackOnFail: 'Check the source and destination hosts and apply the map where client traffic enters EDGE.' },
    { id: 'failover', title: coreGoals[3]!, points: 25, description: 'After a remote failure the desk uses REGULAR and later returns to FAST.',
      assertions: [path('DESK', portal, true), path('DESK', portal, false, true), path('DESK', portal, true, true, 12500)],
      feedbackOnFail: 'The near port stays up. Check next-hop verification and make sure the fallback route survives.' },
  ],
  solution: { EDGE: ['ip sla 10', 'icmp-echo ' + target + ' source-interface ' + wan, 'timeout 800', 'frequency 3', 'exit',
    'ip sla schedule 10 life forever start-time now', 'track 10 ip sla 10 reachability', 'delay down 3 up 5', 'exit',
    match, policy, 'match ip address 110', set + '10', 'exit', 'interface ' + lan, ingress, 'exit'] },
};

export const enarsiTrack: ScenarioInfo = {
  name: 'enarsi-track', title: 'Recover both services after a distant failure',
  category: 'ccnp-lab', course: 'Advanced routing and services', topic: 'Path control', version: 1,
  difficulty: 3, labType: 'troubleshoot', estimatedMinutes: 45, seed: 523, objectives: routingGoals, build: () => build(true),
  description: 'Find a local probe that masks a remote failure, repair a permanent route and coordinate recovery across two forwarding decisions.',
  instructions: [
    '## Two green lights, two unreachable services', '',
    'A cable failure between FAST and HUB took records and the DESK portal offline. EDGE still reported both tracking objects up. Restore automatic failover on EDGE only. Keep access list 110, ordinary routing, all addresses and the distance-200 standby route.',
    '', '1. Inspect `show ip sla configuration 20`. Probe HUB at 10.24.0.2 from Gi0/1, beyond the next hop. Keep the 800 ms timeout, 3 second frequency and continuous schedule.',
    '2. Set reachability object 20 to wait 5 seconds before publishing Down and 8 seconds before publishing Up.',
    '3. Replace the permanent route to records (192.0.2.9/32) with a fully specified route through Gi0/1 and 10.12.0.2 at distance 5, tied to object 20. A withdrawn route must reveal the distance-200 alternative.',
    '4. Trace DESK to the portal (192.0.2.10). In EXPRESS sequence 10 keep the existing match and next hop at order 10, but replace the interface dependency with the same end-to-end health signal. BULK must still use REGULAR for the portal.',
    '5. Run to idle. Check `show route-map EXPRESS`, `show track 20` and `show ip route`. On restoration both services should stay on REGULAR during the recovery delay, then prefer FAST again.',
  ].join('\n'),
  tasks: [
    { id: 'measure', title: routingGoals[0]!, points: 20, description: 'Verify reachability beyond the local router.', assertions: probe(20),
      feedbackOnFail: 'A response from 10.12.0.2 proves only the first link works.' },
    { id: 'hold', title: routingGoals[1]!, points: 20, description: 'Use the requested hold periods before changing state.',
      assertions: [...track(20, 5, 8), { kind: 'connectivity', from: 'BULK', to: 'HUB', toAddress: portal, expect: 'success',
        after: shutdown, settleMs: 4100, then: [fact('ipSla.tracks.20.status', 'Up'), fact('ipSla.tracks.20.pending', 'Down')] }],
      feedbackOnFail: 'Allow a short failure to clear before withdrawing routes. Verify which delay applies to each change.' },
    { id: 'withdraw', title: routingGoals[2]!, points: 20, description: 'Select the distance-5 route, then a distance-200 backup on failure.',
      assertions: [selected(true), path('BULK', records, true), { kind: 'connectivity', from: 'BULK', to: 'HUB', toAddress: records,
        expect: 'success', after: shutdown, settleMs: 14000, then: [selected(false), fact('ipSla.tracks.20.status', 'Down')] }],
      feedbackOnFail: 'Remove the permanent route before adding the tracked primary. Keep the standby /32.' },
    { id: 'policy', title: routingGoals[3]!, points: 20, description: 'Send only the selected portal flow over FAST and fall back on failure.',
      assertions: [...policyChecks, path('DESK', portal, false, true)],
      feedbackOnFail: 'An interface check on EDGE cannot see the remote failure. Inspect the verified next hop.' },
    { id: 'recover', title: routingGoals[4]!, points: 20, description: 'Both flows wait out the recovery interval, then return to FAST.',
      assertions: [path('DESK', portal, false, true, 4200), path('BULK', records, false, true, 4200),
        path('DESK', portal, true, true, 15000), path('BULK', records, true, true, 15000)],
      feedbackOnFail: 'An immediate switch or permanent backup misses the recovery objective. Check both consumers of object 20.' },
  ],
  solution: { EDGE: ['ip sla 20', 'icmp-echo ' + target + ' source-interface ' + wan, 'exit', 'track 20 ip sla 20 reachability',
    'delay down 5 up 8', 'exit', 'no ' + primary + ' permanent', primary + ' track 20', policy, set + '20', 'exit'] },
};
