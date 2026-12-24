/**
 * P4 network-defense labs. The first vertical slice teaches private-VLAN segmentation with real routed service access.
 * The switch starts as a flat access layer; the learner defines the private domain, assigns endpoint roles, and then
 * proves both allowed and denied paths in disposable grading clones.
 */
import type { LabAssertion, ScenarioInfo } from '../../contracts/scenario.js';
import { MASK24, PC, ROUTER, SERVER, SWITCH, configText, device, link, section, topology } from './kit.js';
import { pcConfig, routerConfig } from './templates.js';
import { ccna3DhcpSnoopingDai } from './ccna3/hardening.js';
import { ccna3SecureDeviceAccess } from './ccna3/hardening.js';
import { ccna3WatchTheNetwork } from './ccna3/mgmt.js';
import { ccna3IpsecSiteToSite } from './ccna3/vpn.js';
import { securityFoundationsHostBaseline } from './security-foundations.js';
import { defIps } from './def-ips.js';
import { defAaa } from './def-aaa.js';
import { defNac } from './def-nac.js';
import { defCapstone } from './def-capstone.js';
import { defServiceTransfer } from './def-service-transfer.js';
import {defRemoteVpn} from './def-remote-vpn.js';
import { defApplicationPolicy } from './def-application-policy.js';
import { defZones } from './def-zones.js';
import { defRspan } from './def-rspan.js';

export const DEF_PVLAN = {
  primary: 100,
  isolated: 101,
  staffCommunity: 102,
  guestCommunity: 103,
  clientGateway: '10.50.0.254',
  serviceAddress: '10.60.0.10',
} as const;

export const DEF_IPV6_GUARD = {
  trustedPrefix: '2001:db8:6::/64',
  trustedAddress: '2001:db8:6::1',
  trustedLinkLocal: 'fe80::1',
  trustedLease: '2001:db8:6::2',
  roguePrefix: '2001:db8:66::/64',
  rogueAddress: '2001:db8:66::1',
  rogueLinkLocal: 'fe80::66',
} as const;

const hostPorts = [
  { host: 'A', port: 'FastEthernet0/1', secondary: DEF_PVLAN.isolated },
  { host: 'B', port: 'FastEthernet0/2', secondary: DEF_PVLAN.isolated },
  { host: 'C', port: 'FastEthernet0/3', secondary: DEF_PVLAN.staffCommunity },
  { host: 'D', port: 'FastEthernet0/4', secondary: DEF_PVLAN.staffCommunity },
  { host: 'E', port: 'FastEthernet0/5', secondary: DEF_PVLAN.guestCommunity },
] as const;

function baselineSwitchConfig(): string {
  return configText([
    ['hostname SW1'],
    ...hostPorts.map(({ port }) => section(`interface ${port}`, ['spanning-tree portfast'])),
    section('interface FastEthernet0/6', ['spanning-tree portfast']),
  ]);
}

function serviceConfig(): string {
  return configText([
    ['hostname SRV'],
    section('interface GigabitEthernet0', [`ip address ${DEF_PVLAN.serviceAddress} ${MASK24}`]),
    ['ip default-gateway 10.60.0.1', 'ip http server'],
  ]);
}

function vlanRole(vlan: number, role: 'primary' | 'isolated' | 'community') {
  return { kind: 'config' as const, device: 'SW1', path: `vlan.${vlan}.private-vlan`, equals: role };
}

function switchportConfig(port: string, path: string, contains: string) {
  return { kind: 'config' as const, device: 'SW1', path: `interface.${port}.switchport.${path}`, contains };
}

const privateVlanSolution = [
  'vlan 101', 'private-vlan isolated', 'exit',
  'vlan 102', 'private-vlan community', 'exit',
  'vlan 103', 'private-vlan community', 'exit',
  'vlan 100', 'private-vlan primary', 'private-vlan association 101-103', 'exit',
  ...hostPorts.flatMap(({ port, secondary }) => [
    `interface ${port}`,
    'switchport mode private-vlan host',
    `switchport private-vlan host-association ${DEF_PVLAN.primary} ${secondary}`,
    'exit',
  ]),
  'interface FastEthernet0/6',
  'switchport mode private-vlan promiscuous',
  `switchport private-vlan mapping ${DEF_PVLAN.primary} 101-103`,
  'exit',
];

export const defPvlan: ScenarioInfo = {
  name: 'def-pvlan',
  category: 'security-lab',
  labType: 'build',
  course: 'Network defense',
  topic: 'Segmentation',
  title: 'Keep gateway access while isolating peers',
  description: 'Build a private-VLAN domain for two isolated devices and two communities. Preserve routed web access while preventing lateral traffic between the groups.',
  objectives: [
    'Create a primary private VLAN with one isolated and two community secondary VLANs.',
    'Attach a routed gateway and web service through a promiscuous port.',
    'Prove that intended service and same-community paths work while lateral paths are filtered.',
  ],
  tags: ['security', 'network defense', 'segmentation', 'private vlan', 'lateral isolation'],
  difficulty: 2,
  estimatedMinutes: 35,
  requires: [PC, ROUTER, SERVER, SWITCH],
  seed: 44101,
  version: 1,
  instructions: [
    '## Situation',
    '',
    'SW1 connects two isolated devices (A and B), a staff community (C and D), and a guest community (E). They share the `10.50.0.0/24` subnet. R1 is the clients’ default gateway, and SRV hosts the approved web service on a separate routed subnet.',
    '',
    '## Build the domain',
    '',
    `1. Make VLAN ${DEF_PVLAN.primary} the primary. Create VLAN ${DEF_PVLAN.isolated} as isolated and VLANs ${DEF_PVLAN.staffCommunity} and ${DEF_PVLAN.guestCommunity} as community secondaries. Associate all three secondaries with the primary.`,
    '2. Configure Fa0/1 and Fa0/2 as isolated hosts; configure Fa0/3 and Fa0/4 in the same community; configure Fa0/5 in the other community.',
    '3. Configure Fa0/6 as a promiscuous port mapped to all three secondaries. This is the path to R1 and the routed service.',
    '',
    '## Verify behavior',
    '',
    '- From every client, open a TCP connection to SRV on port 80. That confirms the promiscuous gateway path and the return route.',
    '- C and D should reach each other. A and B must not reach each other; A and C must not reach each other; C and E must not reach each other.',
    '- Use `show vlan private-vlan`, `show interfaces private-vlan mapping`, and the switchport inspector to inspect your design.',
    '',
    'Private VLANs restrict Layer 2 communication; they do not replace routed firewall policy. A router may still route between endpoints unless a separate policy denies it.',
  ].join('\n'),
  build: () => topology(
    44101,
    [
      device('sw1', SWITCH, 'SW1', 420, 190, baselineSwitchConfig()),
      ...hostPorts.map(({ host }, index) => device(host.toLowerCase(), PC, host, 80 + index * 130, 390, pcConfig(host, `10.50.0.${11 + index}`, MASK24, DEF_PVLAN.clientGateway))),
      device('r1', ROUTER, 'R1', 820, 170, routerConfig('R1', [
        { port: 'GigabitEthernet0/0', address: DEF_PVLAN.clientGateway, mask: MASK24 },
        { port: 'GigabitEthernet0/1', address: '10.60.0.1', mask: MASK24 },
      ])),
      device('srv', SERVER, 'SRV', 1020, 380, serviceConfig()),
    ],
    [
      ...hostPorts.map(({ host, port }) => link(`l_${host.toLowerCase()}_sw1`, host.toLowerCase(), 'GigabitEthernet0', 'sw1', port)),
      link('l_r1_sw1', 'r1', 'GigabitEthernet0/0', 'sw1', 'FastEthernet0/6'),
      link('l_r1_srv', 'r1', 'GigabitEthernet0/1', 'srv', 'GigabitEthernet0'),
    ],
    ['Create a valid primary/secondary domain', 'Preserve routed access to the approved web service', 'Block unintended lateral traffic'],
    'Five clients share one subnet. The router reaches their subnet through the promiscuous port and routes approved web traffic to SRV.',
    { profile: 'P3' },
  ),
  tasks: [
    {
      id: 'domain',
      title: 'Define the private-VLAN domain',
      description: 'Create the primary, isolated and community roles, then associate the secondary VLANs with the primary.',
      points: 25,
      hint: 'Create secondary roles first. One isolated VLAN and multiple community VLANs can belong to a primary.',
      assertions: [
        { kind: 'vlan', device: 'SW1', vlan: DEF_PVLAN.primary },
        { kind: 'vlan', device: 'SW1', vlan: DEF_PVLAN.isolated },
        { kind: 'vlan', device: 'SW1', vlan: DEF_PVLAN.staffCommunity },
        { kind: 'vlan', device: 'SW1', vlan: DEF_PVLAN.guestCommunity },
        vlanRole(DEF_PVLAN.primary, 'primary'),
        vlanRole(DEF_PVLAN.isolated, 'isolated'),
        vlanRole(DEF_PVLAN.staffCommunity, 'community'),
        vlanRole(DEF_PVLAN.guestCommunity, 'community'),
        { kind: 'config', device: 'SW1', path: `vlan.${DEF_PVLAN.primary}.private-vlan.association`, contains: '101-103' },
      ],
      feedbackOnFail: 'Each secondary needs a valid role and exactly one primary association before a host port can use it.',
    },
    {
      id: 'attachments',
      title: 'Attach hosts and the gateway',
      description: 'Put each endpoint into its intended secondary VLAN and map all three secondaries to the promiscuous gateway port.',
      points: 30,
      dependsOn: ['domain'],
      hint: 'A host association takes both the primary and its one secondary. The promiscuous mapping lists every secondary served locally.',
      assertions: [
        ...hostPorts.flatMap(({ port, secondary }) => [
          switchportConfig(port, 'mode', 'private-vlan host'),
          switchportConfig(port, 'private-vlan.host-association', `${DEF_PVLAN.primary} ${secondary}`),
        ]),
        switchportConfig('FastEthernet0/6', 'mode', 'private-vlan promiscuous'),
        switchportConfig('FastEthernet0/6', 'private-vlan.mapping', `${DEF_PVLAN.primary} 101-103`),
      ],
      feedbackOnFail: 'Check the role and mapping on every port. The gateway must map the full domain or some clients lose service.',
    },
    {
      id: 'service-access',
      title: 'Keep the approved service reachable',
      description: 'Every tenant can reach the routed web service through the promiscuous port.',
      points: 25,
      dependsOn: ['attachments'],
      assertions: hostPorts.map(({ host }) => ({ kind: 'connectivity' as const, from: host, to: 'SRV', proto: 'tcp' as const, port: 80, expect: 'success' as const })),
      feedbackOnFail: 'Do not solve isolation by shutting links or denying all traffic. The gateway mapping and route back to the client subnet must both work.',
    },
    {
      id: 'lateral-isolation',
      title: 'Prove lateral isolation',
      description: 'Same-community peers can communicate, while isolated peers and different communities cannot exchange frames.',
      points: 20,
      dependsOn: ['service-access'],
      assertions: [
        // In a cold probe, the switch forwards ARP to the promiscuous port but never to an
        // isolated peer. No unicast echo frame can be built until the source resolves ARP.
        { kind: 'connectivity', from: 'C', to: 'D', expect: 'success' },
        ...hostPorts.map(({ port, secondary }) => switchportConfig(port, 'private-vlan.host-association', `${DEF_PVLAN.primary} ${secondary}`)),
        { kind: 'connectivity', from: 'A', to: 'B', expect: 'fail', droppedAt: 'A', dropReason: 'arp-unresolved' },
        { kind: 'connectivity', from: 'A', to: 'C', expect: 'fail', droppedAt: 'A', dropReason: 'arp-unresolved' },
        { kind: 'connectivity', from: 'C', to: 'E', expect: 'fail', droppedAt: 'C', dropReason: 'arp-unresolved' },
      ],
      feedbackOnFail: 'Check the private VLAN associations. A forbidden peer should remain unresolved in ARP while the gateway and permitted community neighbors still answer.',
    },
  ],
  solution: { SW1: privateVlanSolution },
};

const IPV6_SWITCH_UPLINK = 'FastEthernet0/1';
const IPV6_ROGUE_PORT = 'FastEthernet0/2';
const IPV6_CLIENT_PORT = 'FastEthernet0/3';

function ipv6AutoconfigHost(hostname: string): string {
  return configText([
    [`hostname ${hostname}`],
    section('interface GigabitEthernet0', ['ipv6 address autoconfig']),
  ]);
}

function ipv6GuardSwitchConfig(): string {
  return configText([
    ['hostname SW1'],
    ...[IPV6_SWITCH_UPLINK, IPV6_ROGUE_PORT, IPV6_CLIENT_PORT].map((port) =>
      section(`interface ${port}`, ['switchport mode access', 'spanning-tree portfast']),
    ),
  ]);
}

function ipv6RouterConfig(hostname: string, linkLocal: string, address: string, prefix: string, pool: string): string {
  return configText([
    [`hostname ${hostname}`, 'ipv6 unicast-routing'],
    section(`ipv6 dhcp pool ${pool}`, [`address prefix ${prefix} lifetime 86400 3600`, `dns-server ${address}`]),
    section('interface GigabitEthernet0/0', [
      `ipv6 address ${linkLocal} link-local`,
      `ipv6 address ${address}/64`,
      `ipv6 dhcp server ${pool}`,
      'ipv6 nd managed-config-flag',
      'no shutdown',
    ]),
  ]);
}

function defenseExpression(source: string) {
  return { kind: 'expression' as const, source };
}

const ipv6GuardSolution = {
  SW1: [
    'ipv6 nd raguard policy ROUTERS', 'device-role router', 'exit',
    'ipv6 dhcp guard policy SERVERS', 'device-role server', 'exit',
    `interface ${IPV6_SWITCH_UPLINK}`,
    'ipv6 nd raguard attach-policy ROUTERS',
    'ipv6 dhcp guard attach-policy SERVERS',
    'exit',
    `interface range ${IPV6_ROGUE_PORT} - 3`,
    'ipv6 nd raguard',
    'ipv6 dhcp guard',
    'exit',
  ],
  PC1: ['adapter GigabitEthernet0 down', 'adapter GigabitEthernet0 up'],
};

export const defIpv6Guard: ScenarioInfo = {
  name: 'def-ipv6-guard',
  category: 'security-lab',
  labType: 'build',
  course: 'Network defense',
  topic: 'IPv6 first-hop defense',
  title: 'Keep the real router and block rogue IPv6 services',
  description: 'Protect a dual-router IPv6 LAN from rogue advertisements and DHCPv6 replies while preserving legitimate address assignment and routed reachability.',
  objectives: [
    'Allow router advertisements and DHCPv6 replies only from the authorized router attachment.',
    'Block rogue router advertisements and DHCPv6 server traffic before forwarding.',
    'Verify a valid client lease, default router, and IPv6 connectivity after renewing the adapter.',
  ],
  tags: ['security', 'network defense', 'ipv6', 'ra guard', 'dhcpv6 guard', 'first hop'],
  difficulty: 2,
  estimatedMinutes: 35,
  requires: [PC, ROUTER, SWITCH],
  seed: 44102,
  version: 1,
  instructions: [
    '## Situation',
    '',
    'SW1 connects an authorized IPv6 router, a second router that advertises an unapproved prefix and runs its own DHCPv6 pool, and PC1. Both routers advertise the managed flag. Without first-hop controls, PC1 can learn an untrusted default router or accept an address offer from the rogue server.',
    '',
    '## Protect the link',
    '',
    '1. Create an RA Guard policy with the router role and a DHCPv6 Guard policy with the server role.',
    '2. Attach those policies to SW1 Fa0/1, the authorized router uplink.',
    '3. Enable the default RA and DHCPv6 client guards on Fa0/2 and Fa0/3. Do not trust the rogue attachment.',
    '4. Restart PC1’s GigabitEthernet0 adapter so it asks for fresh advertisements and an address after the controls are active.',
    '',
    '## Verify',
    '',
    '- PC1 should bind `2001:db8:6::2` from R1 and use `fe80::1` as its default router.',
    '- SW1 should record drops for both RA and DHCPv6 server traffic arriving on Fa0/2.',
    '- PC1 should still reach R1 at `2001:db8:6::1`. Inspect `show ipv6 nd raguard` and `show ipv6 dhcp guard`.',
    '',
    'Named roles authorize the trusted attachment; the default host/client behavior remains restrictive on every other port. DHCPv6 Guard checks server-to-client traffic, while RA Guard controls router advertisements and redirects.',
  ].join('\n'),
  build: () => topology(
    44102,
    [
      device('sw1', SWITCH, 'SW1', 440, 190, ipv6GuardSwitchConfig()),
      device('r1', ROUTER, 'R1', 160, 120, ipv6RouterConfig('R1', DEF_IPV6_GUARD.trustedLinkLocal, DEF_IPV6_GUARD.trustedAddress, DEF_IPV6_GUARD.trustedPrefix, 'TRUSTED')),
      device('rogue', ROUTER, 'ROGUE', 720, 120, ipv6RouterConfig('ROGUE', DEF_IPV6_GUARD.rogueLinkLocal, DEF_IPV6_GUARD.rogueAddress, DEF_IPV6_GUARD.roguePrefix, 'UNTRUSTED')),
      device('pc1', PC, 'PC1', 440, 400, ipv6AutoconfigHost('PC1')),
    ],
    [
      link('l_r1_sw1_ipv6', 'r1', 'GigabitEthernet0/0', 'sw1', IPV6_SWITCH_UPLINK),
      link('l_rogue_sw1_ipv6', 'rogue', 'GigabitEthernet0/0', 'sw1', IPV6_ROGUE_PORT),
      link('l_pc1_sw1_ipv6', 'pc1', 'GigabitEthernet0', 'sw1', IPV6_CLIENT_PORT),
    ],
    ['Authorize the legitimate router and DHCPv6 server', 'Block rogue RA and DHCPv6 server traffic', 'Keep the trusted client lease and route working'],
    'R1 and ROGUE both send valid-looking IPv6 control traffic. SW1 must distinguish the trusted attachment from client-facing ports before forwarding.',
    { profile: 'P3' },
  ),
  tasks: [
    {
      id: 'guard-policy',
      title: 'Authorize only the infrastructure uplink',
      description: 'Use named router/server roles on Fa0/1 and restrictive default guards on Fa0/2 and Fa0/3.',
      points: 35,
      hint: 'Create each policy with its proper role. Keep the rogue and client ports in the default host/client roles.',
      assertions: [
        { kind: 'config', device: 'SW1', path: 'ipv6.nd.raguard.policy.ROUTERS.device-role', equals: 'router' },
        { kind: 'config', device: 'SW1', path: 'ipv6.dhcp.guard.policy.SERVERS.device-role', equals: 'server' },
        { kind: 'config', device: 'SW1', path: `interface.${IPV6_SWITCH_UPLINK}.ipv6.nd.raguard.attach-policy`, contains: 'ROUTERS' },
        { kind: 'config', device: 'SW1', path: `interface.${IPV6_SWITCH_UPLINK}.ipv6.dhcp.guard.attach-policy`, contains: 'SERVERS' },
        ...[IPV6_ROGUE_PORT, IPV6_CLIENT_PORT].flatMap((port) => [
          { kind: 'config' as const, device: 'SW1', path: `interface.${port}.ipv6.nd.raguard`, contains: 'raguard' },
          { kind: 'config' as const, device: 'SW1', path: `interface.${port}.ipv6.dhcp.guard`, contains: 'guard' },
        ]),
      ],
      feedbackOnFail: 'Trust R1 by attaching the named router and server policies on Fa0/1. A named policy does not protect any port until it is attached.',
    },
    {
      id: 'trusted-service',
      title: 'Preserve trusted IPv6 service',
      description: 'After renewing the adapter, PC1 binds the authorized DHCPv6 lease, learns the trusted router, and reaches R1.',
      points: 35,
      dependsOn: ['guard-policy'],
      assertions: [
        { kind: 'process', device: 'PC1', process: 'dhcpv6-client', path: 'clients.iface=GigabitEthernet0.state', equals: 'bound' },
        { kind: 'port', device: 'PC1', port: 'GigabitEthernet0', field: 'ipv6', equals: DEF_IPV6_GUARD.trustedLease },
        { kind: 'process', device: 'PC1', process: 'ipv6', path: 'interfaces.port=GigabitEthernet0.defaultRouters.0', equals: DEF_IPV6_GUARD.trustedLinkLocal },
        // Fresh clones restart autoconfiguration. Allow RA, DHCPv6 and duplicate-address checks to finish before probing.
        { kind: 'connectivity', from: 'PC1', to: 'R1', family: 6, expect: 'success', waitBeforeMs: 5000 },
      ],
      feedbackOnFail: 'A firewall that blocks all advertisements also breaks the lab. The trusted uplink must accept both R1’s RA and its DHCPv6 reply.',
    },
    {
      id: 'rogue-traffic',
      title: 'Prove rogue traffic was blocked',
      description: 'SW1 records both rogue control-plane drops, and PC1 keeps only the authorized default router.',
      points: 30,
      dependsOn: ['guard-policy'],
      assertions: [
        defenseExpression(`device('SW1').processes.find(p => p.name === 'eth-switch').state.ipv6Guards.some(g => g.port === '${IPV6_ROGUE_PORT}' && g.kind === 'ra' && g.dropped > 0)`),
        defenseExpression(`device('SW1').processes.find(p => p.name === 'eth-switch').state.ipv6Guards.some(g => g.port === '${IPV6_ROGUE_PORT}' && g.kind === 'dhcp' && g.dropped > 0)`),
        defenseExpression(`device('PC1').processes.find(p => p.name === 'ipv6').state.interfaces.find(i => i.port === 'GigabitEthernet0').defaultRouters.length === 1`),
      ],
      feedbackOnFail: 'Check the per-port guard counters. Rogue RA and DHCPv6 server messages must be dropped at the switch before they reach PC1.',
    },
  ],
  solution: ipv6GuardSolution,
};

const REFLEXIVE_CLIENT = '10.80.0.10';
const REFLEXIVE_SERVER = '10.90.0.10';
const REFLEXIVE_EDGE = '203.0.113.0/24';

function reflexiveServerConfig(): string {
  return configText([
    ['hostname SRV'],
    section('interface GigabitEthernet0', [`ip address ${REFLEXIVE_SERVER} ${MASK24}`]),
    ['ip default-gateway 10.90.0.1', 'ip http server'],
  ]);
}

const diagnostics = [
  'permit icmp host 10.80.0.10 host 10.80.0.1 time-range CHECKS',
  'deny icmp host 10.80.0.10 host 10.80.0.1',
  'permit ip any any',
];

// Probe the LAN gateway itself. Only R1's clock changes and each test has
// its own grading copy. The opening minute is inclusive, the close exclusive.
const week = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;
function diagnosticPing(day: typeof week[number], hour: number, minute: number, second: number, allowed: boolean): LabAssertion {
  const monday = 1_736_121_600_000; // 6 January 2025, 00:00 UTC
  const offset = (week.indexOf(day) * 24 + hour) * 3600 + minute * 60 + second;
  return {
    kind: 'connectivity', from: 'PC1', to: 'R1', expect: allowed ? 'success' : 'fail',
    ...(!allowed && { droppedAt: 'R1', dropReason: 'acl-deny' as const }),
    after: [{ clock: { device: 'R1', unixMs: monday + offset * 1000 } }], settleMs: 0,
    then: [{ kind: 'acl', device: 'R1', list: 'DIAGNOSTICS', entry: allowed ? 10 : 20, minMatches: 1 }],
  };
}

const reflexiveSolution = {
  R1: [
    'time-range CHECKS',
    'periodic weekdays 08:00 to 09:00',
    'exit',
    'ip access-list extended DIAGNOSTICS',
    ...diagnostics,
    'exit',
    'interface GigabitEthernet0/0',
    'ip access-group DIAGNOSTICS in',
    'exit',
    'ip reflexive-list timeout 60',
    'ip access-list extended OUTBOUND',
    'permit tcp any any reflect TCPFLOWS timeout 30',
    'exit',
    'ip access-list extended INBOUND',
    'evaluate TCPFLOWS',
    'deny ip any any',
    'exit',
    'interface GigabitEthernet0/1',
    'ip access-group OUTBOUND out',
    'ip access-group INBOUND in',
    'exit',
  ],
};

export const defDynamicAcl: ScenarioInfo = {
  name: 'def-dynamic-acl',
  category: 'security-lab',
  labType: 'build',
  course: 'Network defense',
  topic: 'Stateful access control',
  title: 'Allow return traffic and refuse unsolicited sessions',
  description: 'Schedule weekday diagnostics on R1 and allow web replies while blocking unsolicited inbound connections.',
  objectives: [
    'Limit gateway diagnostics to the weekday service window without disrupting web traffic.',
    'Configure matching reflect and evaluate entries in named extended access lists.',
    'Preserve an outbound TCP web session and its stateful return traffic.',
    'Refuse an inbound TCP connection that has no matching session.',
  ],
  tags: ['security', 'network defense', 'acl', 'reflexive acl', 'time-range', 'stateful filtering'],
  difficulty: 3,
  estimatedMinutes: 45,
  requires: [PC, ROUTER, SERVER],
  seed: 44103,
  version: 2,
  instructions: [
    '## Situation',
    '',
    `PC1 (${REFLEXIVE_CLIENT}/24) uses R1 as its gateway. SRV (${REFLEXIVE_SERVER}/24) serves HTTP through R2. R1 connects the LANs across ${REFLEXIVE_EDGE}; its external interface must allow clients to start TCP sessions while refusing unrelated inbound traffic.`,
    '',
    '## Configure the policy',
    '',
    '1. Set the device-wide reflexive idle timeout to 60 seconds.',
    '2. On R1, create a named extended OUTBOUND list that permits TCP and reflects each new flow as TCPFLOWS with a 30-second timeout.',
    '3. Create a named extended INBOUND list that evaluates TCPFLOWS first, then denies all other IP traffic.',
    '4. Apply OUTBOUND outbound and INBOUND inbound on R1 GigabitEthernet0/1.',
    '',
    '## Schedule LAN diagnostics',
    '',
    '5. Define `time-range CHECKS` for weekdays from 08:00 to 09:00 on R1. Use the router clock. The end time is exclusive.',
    '6. Apply the extended DIAGNOSTICS list inbound on GigabitEthernet0/0. Permit ICMP from host 10.80.0.10 to host 10.80.0.1 during CHECKS. Deny that same ICMP traffic next, then permit all other IP traffic.',
    '7. In privileged EXEC, try `clock set 08:30:00 6 Jan 2025`. From PC1, ping 10.80.0.1. Repeat at 09:00:00. The grader also tries a Saturday in a separate copy and leaves your clock untouched.',
    '',
    '## Prove both directions',
    '',
    '- A TCP connection from PC1 to SRV port 80 must succeed. The grader checks that the outbound reflect entry and inbound evaluate entry both matched and that a reverse-flow session was created.',
    '- A new connection from SRV to PC1 port 22 must fail at R1 with an ACL denial. A deny-all filter that also blocks the web response does not pass.',
    '- On R1, run `show access-lists dynamic` to inspect active entries, remaining lifetime and the creating and latest packet identifiers.',
    '',
    'The simulator currently reflects TCP and UDP in named IPv4 extended lists. TCP reset removes a session; paired FINs use a short close grace period; otherwise packets refresh the idle timer. The global cap is 1,024 concurrent entries. Dynamic session state is runtime state and is rebuilt by replay, not saved as configuration.',
  ].join('\n'),
  build: () => topology(
    44103,
    [
      device('pc1', PC, 'PC1', 140, 380, pcConfig('PC1', REFLEXIVE_CLIENT, MASK24, '10.80.0.1')),
      device('r1', ROUTER, 'R1', 390, 190, routerConfig('R1', [
        { port: 'GigabitEthernet0/0', address: '10.80.0.1', mask: MASK24 },
        { port: 'GigabitEthernet0/1', address: '203.0.113.1', mask: MASK24 },
      ], ['10.90.0.0 255.255.255.0 203.0.113.2'])),
      device('r2', ROUTER, 'R2', 730, 190, routerConfig('R2', [
        { port: 'GigabitEthernet0/0', address: '203.0.113.2', mask: MASK24 },
        { port: 'GigabitEthernet0/1', address: '10.90.0.1', mask: MASK24 },
      ], ['10.80.0.0 255.255.255.0 203.0.113.1'])),
      device('srv', SERVER, 'SRV', 1010, 380, reflexiveServerConfig()),
    ],
    [
      link('l_pc1_r1_reflexive', 'pc1', 'GigabitEthernet0', 'r1', 'GigabitEthernet0/0'),
      link('l_r1_r2_reflexive', 'r1', 'GigabitEthernet0/1', 'r2', 'GigabitEthernet0/0'),
      link('l_r2_srv_reflexive', 'r2', 'GigabitEthernet0/1', 'srv', 'GigabitEthernet0'),
    ],
    ['Permit stateful returns to a client-started session', 'Deny an unsolicited server-started connection', 'Inspect active reverse-flow state and packet provenance'],
    'R1 controls when PC1 can ping the LAN gateway and which sessions can return from the service LAN behind R2.',
    { profile: 'P3' },
  ),
  tasks: [
    {
      id: 'acl-policy',
      title: 'Build the ordered reflexive policy',
      description: 'Create the global timeout, named reflect/evaluate ACL entries, deny fallback, and correct interface bindings.',
      points: 25,
      hint: 'The outbound list creates the temporary reverse entry. The inbound list must evaluate that same name before its final deny.',
      assertions: [
        { kind: 'config', device: 'R1', path: 'ip.reflexive-list.timeout', equals: 'timeout 60' },
        { kind: 'acl', device: 'R1', list: 'OUTBOUND', type: 'extended', entries: ['permit tcp any any reflect TCPFLOWS timeout 30'], match: 'exactly', applied: [{ iface: 'GigabitEthernet0/1', dir: 'out' }] },
        { kind: 'acl', device: 'R1', list: 'INBOUND', type: 'extended', entries: ['evaluate TCPFLOWS', 'deny ip any any'], match: 'exactly', applied: [{ iface: 'GigabitEthernet0/1', dir: 'in' }] },
      ],
      feedbackOnFail: 'The reflect and evaluate names must match, both lists must be named extended lists, and evaluation must precede the inbound deny.',
    },
    {
      id: 'outbound-session',
      title: 'Keep the client-started web session working',
      description: 'PC1 opens TCP/80 to SRV and receives the stateful return traffic through R1.',
      points: 30,
      dependsOn: ['acl-policy'],
      assertions: [
        {
          kind: 'connectivity', from: 'PC1', to: 'SRV', proto: 'tcp', port: 80, expect: 'success',
          then: [
            { kind: 'acl', device: 'R1', list: 'OUTBOUND', entry: 10, minMatches: 1 },
            { kind: 'acl', device: 'R1', list: 'INBOUND', entry: 10, minMatches: 1 },
            defenseExpression("device('R1').processes.find(p => p.name === 'acl').state.reflexiveSessions.some(s => s.name === 'TCPFLOWS' && s.protocol === 'tcp' && s.destination === '10.90.0.10:80')"),
          ],
        },
      ],
      feedbackOnFail: 'The initial SYN must match OUTBOUND, create TCPFLOWS, and return through the INBOUND evaluate row before the final deny.',
    },
    {
      id: 'unsolicited-denied',
      title: 'Block a server-started connection',
      description: 'After the idle timeout elapses, a new TCP/22 attempt from SRV to PC1 has no reverse session and is denied at R1.',
      points: 25,
      dependsOn: ['acl-policy'],
      assertions: [
        {
          kind: 'connectivity', from: 'SRV', to: 'PC1', proto: 'tcp', port: 22, expect: 'fail', droppedAt: 'R1', dropReason: 'acl-deny', waitBeforeMs: 31_000,
          then: [
            { kind: 'acl', device: 'R1', list: 'INBOUND', entry: 20, minMatches: 1 },
            defenseExpression("device('R1').processes.find(p => p.name === 'acl').state.reflexiveSessions.length === 0"),
          ],
        },
      ],
      feedbackOnFail: 'The unsolicited SYN must reach R1’s external interface and match the inbound deny after the evaluate row misses.',
    },
    {
      id: 'diagnostic-window',
      title: 'Limit gateway checks to weekday mornings',
      description: 'Allow the LAN ping from 08:00 until 09:00 on weekdays. Keep all other IP traffic available.',
      points: 20,
      assertions: [
        { kind: 'acl', device: 'R1', list: 'DIAGNOSTICS', type: 'extended', entries: diagnostics, match: 'exactly',
          applied: [{ iface: 'GigabitEthernet0/0', dir: 'in' }] },
        diagnosticPing('Mon', 7, 59, 30, false),
        diagnosticPing('Mon', 8, 0, 0, true),
        diagnosticPing('Mon', 8, 59, 30, true),
        diagnosticPing('Mon', 9, 0, 0, false),
        ...week.map(day => diagnosticPing(day, 8, 30, 0, day !== 'Sat' && day !== 'Sun')),
        diagnosticPing('Wed', 12, 0, 0, false),
      ],
      feedbackOnFail: 'Check the weekday range, the order of the two host-specific ICMP entries and the LAN interface direction. At 09:00 the deny must match.',
    },
  ],
  solution: reflexiveSolution,
};

/** The CCNA 3 access-layer exercise, presented again in the advanced defense course under its stable course-local ID. */
export const defAccessLayer: ScenarioInfo = {
  ...ccna3DhcpSnoopingDai,
  name: 'def-access-layer',
  category: 'security-lab',
  course: 'Network defense',
  topic: 'Access-layer defense',
  title: 'Stop rogue DHCP and address spoofing',
  description: 'Combine DHCP trust boundaries, learned bindings, dynamic ARP inspection, source guard and storm limits while keeping legitimate hosts reachable.',
  estimatedMinutes: 45,
};

export const defManagement: ScenarioInfo = {
  ...ccna3SecureDeviceAccess,
  name: 'def-management',
  category: 'security-lab',
  course: 'Network defense',
  topic: 'Management-plane defense',
  title: 'Restrict device management to named administrators',
};

export const defSiteVpn: ScenarioInfo = {
  ...ccna3IpsecSiteToSite,
  name: 'def-site-vpn',
  category: 'security-lab',
  course: 'Network defense',
  topic: 'Site-to-site VPN',
  title: 'Protect the site tunnel with IPsec',
};

export const defSensors: ScenarioInfo = {
  ...ccna3WatchTheNetwork,
  name: 'def-sensors',
  category: 'security-lab',
  course: 'Network defense',
  topic: 'Security telemetry',
  title: 'Collect and inspect network evidence',
  description: 'Restrict monitoring access, receive a real link notification, mirror packets to an analyzer and compare visible v2c with simulated v3 privacy.',
};

export const defEndpoint: ScenarioInfo = {
  ...securityFoundationsHostBaseline,
  name: 'def-endpoint',
  category: 'security-lab',
  course: 'Network defense',
  topic: 'Endpoint containment',
  title: 'Contain a host indicator and preserve service',
  description: 'Use layered endpoint controls to quarantine an authored inert indicator while preserving the approved business process and listener.',
};

export const NETWORK_DEFENSE_LABS: readonly ScenarioInfo[] = [
  defPvlan,
  defIpv6Guard,
  defDynamicAcl,
  defZones,
  defApplicationPolicy,
  defIps,
  defAccessLayer,
  defManagement,
  defAaa,
  defNac,
  defSiteVpn,
  defSensors,
  defRspan,
  defEndpoint,
  defRemoteVpn,
  defServiceTransfer,
  defCapstone,
];
