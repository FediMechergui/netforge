/** Change safety. An ordinary merge would leave both stale routes in place. */
import type { LabAssertion, ScenarioInfo } from '../../contracts/scenario.js';
import { MASK24, MASK32, PC, ROUTER, configText, device, link, section, topology } from './kit.js';
import { pcConfig } from './templates.js';

const approved = 'flash:approved.cfg';
const prefix = 'usbflash0:edge';
const client = '10.1.0.10', service = '192.0.2.40', restricted = '198.51.100.40';
const route = 'ip route 192.0.2.0 ' + MASK24 + ' 10.1.12.2';
export const staleRoutes = ['ip route ' + service + ' ' + MASK32 + ' 10.1.12.99', 'ip route 198.51.100.0 ' + MASK24 + ' 10.1.12.2'];
const goals = ['Protect the original state', 'Compare the approved file', 'Rehearse rollback', 'Restore service and isolation', 'Verify the saved repair'];
const iface = (name: string, ip: string, mask = MASK24) =>
  section('interface ' + name, ['ip address ' + ip + ' ' + mask, 'no shutdown']);
const lan = 'GigabitEthernet0/0', wan = 'GigabitEthernet0/1';
const base = [['hostname EDGE'], iface(lan, '10.1.0.1'), iface(wan, '10.1.12.1'), [route]];
const archive = section('archive', ['path ' + prefix, 'maximum 3']);

function build() {
  const edge = device('edge', ROUTER, 'EDGE', 325, 200, configText([...base, ...staleRoutes.map(r => [r])]));
  const approvedText = configText([
    ['! NetForge NFOS configuration', 'version 1.0'],
    ['service timestamps debug datetime msec', 'service timestamps log datetime msec'],
    ['hostname EDGE'], archive,
    section('interface ' + lan, ['ip address 10.1.0.1 ' + MASK24]),
    section('interface ' + wan, ['ip address 10.1.12.1 ' + MASK24]),
    section('interface Serial0/0/0', ['shutdown']), section('interface Serial0/0/1', ['shutdown']), [route],
  ]);
  edge.files = [{ fs: 'flash', path: 'approved.cfg', content: approvedText }];
  return topology(531, [
    device('desk', PC, 'DESK', 105, 200, pcConfig('DESK', client, MASK24, '10.1.0.1')),
    edge,
    device('core', ROUTER, 'CORE', 580, 200, configText([
      ['hostname CORE'], iface(lan, '10.1.12.2'), iface('Loopback0', service, MASK32), iface('Loopback1', restricted, MASK32),
      ['ip route 10.1.0.0 ' + MASK24 + ' 10.1.12.1'],
    ])),
  ], [link('desk-edge', 'desk', 'GigabitEthernet0', 'edge', lan), link('edge-core', 'edge', wan, 'core', lan)],
  goals, 'CORE hosts the approved service on Loopback0 and the restricted service on Loopback1.', { profile: 'P3' });
}

const state = 'device("EDGE").recovery';
const check = (expr: string): LabAssertion => ({ kind: 'expression', source: '!!' + state + ' && ' + expr });
const seen = (action: string): LabAssertion => check(state + '.history.some(h => h.action === "' + action + '" && h.url === "' + approved + '")');
const verified = check(state + '.versions.some(v => v.matchesRunning)');
function paths(reload = false): LabAssertion[] {
  const options = reload ? { after: [{ reload: 'EDGE' }], settleMs: 60000 } : {};
  return [
    { kind: 'connectivity', from: 'DESK', to: 'CORE', toAddress: service, expect: 'success', ...options },
    { kind: 'connectivity', from: 'DESK', to: 'CORE', toAddress: restricted, expect: 'fail', ...options },
  ];
}
const restore = 'do configure replace ' + approved + ' force time 2';
export const encorConfigArchive: ScenarioInfo = {
  name: 'encor-config-archive', title: 'Recover the dispatch desk without reopening payroll',
  category: 'ccnp-lab', course: 'Enterprise core', topic: 'Change safety', version: 1, seed: 531,
  labType: 'troubleshoot', difficulty: 3, estimatedMinutes: 35, objectives: goals, build,
  description: 'Protect a pre-change copy, inspect the route differences and prove a reversible repair survives a restart.',
  instructions: [
    '## Dispatch is offline', '',
    'A change on EDGE broke the dispatch service at 192.0.2.40 and made payroll at 198.51.100.40 reachable from DESK. CORE hosts both addresses. The approved configuration is already on EDGE at `flash:approved.cfg`. Leave it and the other devices unchanged.', '',
    '1. Set the EDGE archive path to `usbflash0:edge` and retain three versions. Save a numbered copy of the faulty configuration on USB before replacing anything.',
    '2. Compare running-config with flash:approved.cfg in that order. In the Config tab inspect the host route and the route to the payroll network. Explain why a merge would retain both.',
    '3. From privileged EXEC replace the full configuration with the approved file using a two-minute rollback timer. Rehearse a manual revert before the timer expires. Inspect the restored route. Run to idle can pass the deadline.',
    '4. Repeat the timed replacement. Verify the dispatch path and payroll isolation, then confirm the change before its deadline. Archive the repaired version on USB and save it as the startup configuration.',
    '5. Use `show archive` and inspect both versions on EDGE. The grader restarts a separate copy from startup-config and checks both destinations. Keep the original and repaired versions available.',
  ].join('\n'),
  tasks: [
    { id: 'protect', title: goals[0]!, points: 15, description: 'Retain the original running configuration under the requested USB prefix.',
      assertions: [check(state + '.path === "' + prefix + '" && ' + state + '.maximum === 3 && ' + state + '.versions.some(v => v.number === 1)'),
        check(state + '.history.some(h => h.action === "saved" && h.url === "usbflash0:edge-1")'),
        check(state + '.history.some(h => h.action === "compared" && h.url === "flash:approved.cfg" && h.baseline === "usbflash0:edge-1")')],
      feedbackOnFail: 'Set the path and maximum in archive mode, then save the first version from privileged EXEC.' },
    { id: 'compare', title: goals[1]!, points: 15, description: 'Compare the faulty running state against the approved file on internal flash.',
      assertions: [seen('compared'), check(state + '.history.some(h => h.removed && h.removed.includes("' + staleRoutes[0] + '") && h.removed.includes("' + staleRoutes[1] + '"))')], feedbackOnFail: 'Compare running-config first and the approved file second while the routes still differ.' },
    { id: 'revert', title: goals[2]!, points: 20, description: 'Demonstrate a manual return to the original configuration after a timed replacement.',
      assertions: [seen('reverted')], feedbackOnFail: 'Use a timed replacement and configure revert now before confirming or letting the timer expire.' },
    { id: 'repair', title: goals[3]!, points: 25, description: 'Confirm a fresh timed replacement with the approved file. Verify the permitted and denied paths.',
      assertions: [seen('confirmed'), check('!' + state + '.pending'), ...paths()],
      feedbackOnFail: 'Verify that the old host route and payroll route have both gone. Confirm the timed replacement before the deadline.' },
    { id: 'restart', title: goals[4]!, points: 25, description: 'Archive the repaired version, save the running state and prove both service policies survive reload.',
      assertions: [verified, check(state + '.startupMatches && ' + state + '.versions.some(v => !v.matchesRunning)'), ...paths(true)],
      feedbackOnFail: 'Keep distinct USB versions and write the repaired configuration to NVRAM. The restart test loads that saved configuration.' },
  ],
  solution: { EDGE: ['archive', 'path ' + prefix, 'maximum 3', 'exit', 'do archive config',
    'do show archive config differences running-config ' + approved, restore, 'do configure revert now',
    restore, 'do configure confirm', 'do archive config', 'do write memory'] },
};
