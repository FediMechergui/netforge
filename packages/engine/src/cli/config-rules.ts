/**
 * The canonical config line rule table (ARCHITECTURE-P1 §3.12, §6; contracts/config.ts `ConfigLineRule`).
 *
 * ONE declarative table decides, for every config line family:
 *  - identity (the leading tokens that name "the same setting") and cardinality (single / multi);
 *  - folding into a group node (`ip address A M` → `ip` → `address [A, M]`);
 *  - sections (mode-entering lines stored as plain full-token nodes: `interface X`, `ip dhcp pool LAN`);
 *  - stored negations (`no switchport`, `no keepalive` persist as `no …` nodes);
 *  - free-text tails (description, banner, ssid, passphrase) and secret tokens;
 *  - render placement (slot and order at top level, child order inside sections).
 *
 * Consumers: `ConfigAst` set/unset/render/parse (cli/config-ast.ts), the indentation walker and replay
 * lines (cli/config-text.ts), device boot replay, `Simulation.configure({indentation})`, secret masking.
 * GUI panels and host-shell expansions write exactly these lines.
 *
 * Lines that match no rule are plain multi-valued key lines (identity = first token) rendered in the
 * `tail` slot, exactly as unknown keys behaved in P0.
 *
 * P2 (ARCHITECTURE-P2 §5, D2; W1 cli):
 *  - the canonical lines of §5.1 (switching), §5.2 (routing and services) and §5.3 (wireless), including the approved
 *    SHOULD lines [S2] HSRP, [S4] voice VLAN, [S7] proxy ARP and [S9] NAT port forwarding and timeouts;
 *  - the corrections P2 needs first: the bare `switchport` rule names only the one-token line (a stored-negation rule
 *    whose pattern is its identity literals alone never matches a longer line), and `ip routing` is `bothForms`;
 *  - `negationRestoresDefault` on `spanning-tree mode` (used by `ConfigAst.apply` with the device's default slots);
 *  - VLAN lists: a `<vlan-list>` pattern element marks the token that is stored as one line per VLAN (`vlan 10,20`
 *    stores the sections `vlan 10` and `vlan 20`; `spanning-tree vlan 10,20 priority 4096` stores one line per VLAN);
 *    `expandVlanListLine` is the one place that splits such a line.
 *
 * P3 (ARCHITECTURE-P3 §5, D2, D12, D14, D16, D18, D19, D21; W1 cli), in delimited blocks below:
 *  - the MUST lines of §5.1–§5.6: OSPF (`router ospf` keeps the generic `router <protocol>` rule of identity 2, with
 *    `ROUTER_CHILD_ORDER`), the ACL lines (`sequenced`: global `access-list N …` per list number, section entries per
 *    section; the extended section; remarks), `ip access-group` (a multi line: the handler removes the same-direction
 *    line first, D12), device access (`username … privilege …` with `secretToken` 5, SSH, `transport input`,
 *    `access-class`), hardening, QoS marking (`class-map`, `policy-map` / `class`, `service-policy <dir>` as a
 *    per-direction slot), discovery (`cdp run` / `cdp enable` are `bothForms`; `no lldp transmit|receive` and `no cdp
 *    advertise-v2` stored negations), time and the device API;
 *  - the approved items' rules (§5 "The approved items' rules"): [C1] `router eigrp` with `EIGRP_CHILD_ORDER` and
 *    interface `delay`; [S18]/[C13] tunnel lines and the three crypto sections; [S19] the serial PPP lines; [S20]/[S21]
 *    the queueing actions and interface `fair-queue` (`SCHEDULER_PHY_LINES`); [S24]/[S25] the `logging …` lines and the
 *    identity-3 `service timestamps <kind>` rule.
 * No P1 or P2 grammar line matches a P3 rule, and every P3 key is new in the child orders, so every P1/P2 rendering
 * and storage is unchanged.
 *
 * P3c (ARCHITECTURE-P3C §5, D10; W1b cli), in the delimited block below: a rule for every P3c line of §5, so daemon
 * tests store lines through `startupConfig` before the grammar arrives (W3a):
 *  - the sections `ipv6 router ospf <pid>` (`config-rtr`, `OSPF6_CHILD_ORDER`), `ipv6 access-list <name>`
 *    (`config-ipv6-acl`, sequenced per section like the IPv4 sections) and `arp access-list <name>` (`config-arp-nacl`);
 *  - the multi-instance lines, one slot per instance: `ip ospf message-digest-key <id>`, `monitor session <n>`,
 *    `snmp-server community <s>` and `snmp-server host <a>`, `storm-control <class> level`;
 *  - `secretToken` on the key lines (`ip ospf authentication-key`, `ip ospf message-digest-key … md5`, the [C23]
 *    `snmp-server user … auth`); `bothForms` for `ip unreachables` (`no ip unreachables` is stored as typed);
 *  - NO rule for `config-register` (D10: an immediate command that writes the register, never a `ConfigAst` line).
 * No P1, P2 or P3 grammar line matches a P3c rule (the P3c grammar is new), and every new child-order key is new, so
 * every earlier rendering and storage is unchanged.
 *
 * Pure data and pure functions; no state, no I/O.
 */
import type { ConfigLineRule, ConfigRenderSlot, ConfigRuleSet } from '../contracts/config.js';
import { contextKeyOf } from './modes.js';

/** Context key used by rules for the global configuration level. */
export const GLOBAL_CONTEXT_KEY = '';

/** Context wildcard accepted in `ConfigLineRule.contexts`. */
export const ANY_CONTEXT_KEY = '*';

/** Replacement text for secret tokens shown below privilege 15 (original wording). */
export const CONFIG_SECRET_MASK = '<hidden>';

/**
 * Canonical order of lines inside an `interface` section; keys not listed follow in insertion order.
 * P2 inserts `spanning-tree`, `channel-group`, `no ip` (an explicit negation stored by the completeness rule, §5) and
 * `standby` [S2]; no P1 section holds those keys, so every P1 rendering keeps its order.
 */
export const INTERFACE_CHILD_ORDER: readonly string[] = [
  'description',
  'mac-address',
  'no switchport',
  'switchport',
  'storm-control', // [S16] (P3c: a key no P1/P2/P3 interface section holds)
  'spanning-tree',
  'channel-group',
  'encapsulation',
  'clock',
  'bandwidth',
  'delay', // [C1] (P3: a key no P1/P2 interface section holds)
  'keepalive',
  'no keepalive',
  'ip',
  'no ip',
  'ipv6',
  'standby',
  'ssid',
  'security',
  'passphrase',
  'band',
  'channel',
  'channel-width',
  'tx-power',
  'peer-key',
  'beacons',
  // ── P3 (§5): keys no P1/P2 interface section holds, so every P1/P2 rendering keeps its order ──
  'ppp', // [S19]
  'pppoe',
  'pppoe-client',
  'pppoe-server',
  'dialer',
  'peer', // [S19] `peer neighbor-route`
  'no peer', // [S19] its stored negation
  'tunnel', // [S18] / [C13]
  'service-policy',
  'fair-queue', // [S21]
  'cdp',
  'no cdp',
  'lldp',
  'no lldp',
  'shutdown',
  'duplex',
  'speed',
];

/** Canonical order of lines inside an `ip dhcp pool` section. */
export const DHCP_POOL_CHILD_ORDER: readonly string[] = ['network', 'default-router', 'dns-server', 'domain-name', 'lease'];

/**
 * Canonical order of lines inside a `line` section. P3 appends `access-class` and `transport` (§5.2, D14), keys no P1/P2
 * line section holds.
 */
export const LINE_CHILD_ORDER: readonly string[] = ['password', 'login', 'exec-timeout', 'access-class', 'transport'];

/**
 * @since P3 (§5, W1 cli) Canonical order of the children of `router ospf <pid>` (keys; a stored `no passive-interface X`
 * follows the positive `passive-interface` lines). `area` is kept for the lines of later stages ([S5], [C4], [C5]).
 */
export const ROUTER_CHILD_ORDER: readonly string[] = [
  'router-id',
  'auto-cost',
  'area',
  'passive-interface',
  'no passive-interface',
  'network',
  'default-information',
  'maximum-paths',
];

/**
 * @since P3 [C1] (§2.16) Canonical order of the children of `router eigrp <as>`: `eigrp router-id`, `metric weights`,
 * `network`, `passive-interface`, `maximum-paths` (keys; `no auto-summary` is accepted and never stored).
 */
export const EIGRP_CHILD_ORDER: readonly string[] = ['eigrp', 'metric', 'network', 'passive-interface', 'no passive-interface', 'maximum-paths', 'variance', 'offset-list'];

/**
 * @since P3c [S6] (ARCHITECTURE-P3C §5) Canonical order of the children of `ipv6 router ospf <pid>` (mode `config-rtr`):
 * the OSPFv2 order restricted to the lines OSPFv3 takes (no `network`, no `area`, no `default-information`).
 */
export const OSPF6_CHILD_ORDER: readonly string[] = ['router-id', 'auto-cost', 'passive-interface', 'no passive-interface', 'maximum-paths'];

/** @since P3 (§5.4) Canonical order of the children of a `class` section under `policy-map` (mode `config-pmap-c`). */
export const POLICY_CLASS_CHILD_ORDER: readonly string[] = ['set', 'priority', 'bandwidth', 'shape', 'police', 'fair-queue', 'queue-limit'];

/** @since P3 [C13] (§5.7) Canonical order of the children of `crypto ikev2 profile <p>`. */
export const IKEV2_PROFILE_CHILD_ORDER: readonly string[] = ['match', 'authentication', 'keyring'];

/** @since P3 [C13] (§5.7) Canonical order of the children of a keyring's `peer <n>` section. */
export const IKEV2_PEER_CHILD_ORDER: readonly string[] = ['address', 'pre-shared-key'];

/** @since P2 Canonical order of lines inside a `vlan <v>` section (mode `config-vlan`). */
export const VLAN_CHILD_ORDER: readonly string[] = ['name'];

/** @since P2 Canonical order of lines inside an `ipv6 dhcp pool` section (mode `config-dhcpv6`). */
export const DHCPV6_POOL_CHILD_ORDER: readonly string[] = ['address', 'dns-server', 'domain-name'];

/** @since P2 Canonical order of lines inside a `wlc-interface` section (mode `config-wlc-if`). */
export const WLC_INTERFACE_CHILD_ORDER: readonly string[] = ['vlan', 'address', 'gateway', 'dhcp-server'];

/** @since P2 Canonical order of lines inside a `wlan` section (mode `config-wlan`). */
export const WLAN_CHILD_ORDER: readonly string[] = ['security', 'passphrase', 'interface', 'radio', 'shutdown'];

/**
 * @since P2 Pattern element naming a VLAN list (`10,20,30-35`, 1-4094). A line of a rule carrying it is stored as one
 * line per VLAN (`expandVlanListLine`); a section rule carrying it stores one section per VLAN and applies the lines
 * typed inside it to each of them (§5).
 */
export const VLAN_LIST_ELEMENT = '<vlan-list>';

/** @since P2 Lowest and highest VLAN id a stored VLAN list may name (802.1Q; 0 and 4095 are reserved). */
export const CONFIG_VLAN_MIN = 1;
export const CONFIG_VLAN_MAX = 4094;

/**
 * Render placement of the P2 switching and access-point globals (§5.1, §5.3): they share the `dhcp` slot, ahead of the
 * DHCP lines (orders 0 and 1), so a switch renders its `spanning-tree …` lines, then one block per `vlan` section,
 * before its interfaces (the order a learner sees on a real switch). No P1 line sits in these positions.
 */
const EARLY_GLOBAL = { renderSlot: 'dhcp', order: -2 } as const;
const EARLY_SECTION = { renderSlot: 'dhcp', order: -1 } as const;

const G = [GLOBAL_CONTEXT_KEY] as const;
const IF = ['interface'] as const;
const POOL = ['ip dhcp pool'] as const;
const LINE = ['line'] as const;
const ANY = [ANY_CONTEXT_KEY] as const;
const VLAN = ['vlan'] as const;
const POOL6 = ['ipv6 dhcp pool'] as const;
const NACL = ['ip access-list standard'] as const;
const WLAN = ['wlan'] as const;
const WLC_IF = ['wlc-interface'] as const;
// P3 contexts (context keys of contracts/cli.ts MODES; `router` is the OSPF process after the §2.11 refinement)
const ROUTER = ['router'] as const;
const EIGRP = ['router eigrp'] as const;
const ACL_SECTIONS = ['ip access-list standard', 'ip access-list extended'] as const;
const CMAP = ['class-map'] as const;
const PMAP = ['policy-map'] as const;
const PMAP_CLASS = ['class'] as const;
const IKE_KEYRING = ['crypto ikev2 keyring'] as const;
const IKE_PEER = ['peer'] as const;
const IKE_PROFILE = ['crypto ikev2 profile'] as const;
const IPSEC_PROFILE = ['crypto ipsec profile'] as const;
// P3c contexts (the context keys of the reserved modes of contracts/cli.ts MODES, ARCHITECTURE-P3C §2.11)
const OSPF6 = ['ipv6 router ospf'] as const;
const ACL6 = ['ipv6 access-list'] as const;
const ARP_NACL = ['arp access-list'] as const;

/** @since P3 (D12) Sequencing of the entries of an `ip access-list` section (one sequence per section). */
const SEQ_SECTION = { sequenced: { list: 'section' } } as const;
/** @since P3 (D12) Sequencing of the global `access-list <n> …` lines (one sequence per list number, token 1). */
const SEQ_BY_NUMBER = { sequenced: { list: { token: 1 } } } as const;

/**
 * @since P3 Render placement of the P3 sections that precede the interfaces (class-map, policy-map and [C13] the three
 * crypto sections), after the DHCP pools (orders 1, 2) in the `dhcp` slot.
 */
const QOS_CMAP_SECTION = { renderSlot: 'dhcp', order: 3 } as const;
const QOS_PMAP_SECTION = { renderSlot: 'dhcp', order: 4 } as const;
const CRYPTO_SECTION = { renderSlot: 'dhcp', order: 5 } as const;

/** @since P3c [S11] `ipv6 access-list` sections follow the IPv6 routes in the `ipv6-post` slot (order 0). */
const ACL6_SECTION = { renderSlot: 'ipv6-post', order: 1 } as const;
/** @since P3c [S14] `arp access-list` sections follow the IPv4 access-list sections (order 2) in the `ip-post` slot. */
const ARP_NACL_SECTION = { renderSlot: 'ip-post', order: 3 } as const;

/** Build one rule from a space-separated pattern. */
function rule(
  pattern: string,
  contexts: readonly string[],
  identity: number,
  cardinality: 'single' | 'multi',
  extra: Partial<Omit<ConfigLineRule, 'pattern' | 'contexts' | 'identity' | 'cardinality'>> = {},
): ConfigLineRule {
  return Object.freeze({ pattern: Object.freeze(pattern.split(' ')), contexts, identity, cardinality, ...extra });
}

/**
 * The built-in rule table (P0 lines, the P0.5 lines of §6 and the P1 lines of §6).
 * Table order breaks ties between equally specific rules.
 */
export const CONFIG_LINE_RULES: readonly ConfigLineRule[] = Object.freeze([
  // ── global identity lines ──
  rule('hostname <name>', G, 1, 'single', { renderSlot: 'hostname' }),
  // P5. Tracking object IDs are shared by HSRP, static routes and policy next hops.
  rule('ip sla schedule <id> <rest>', G, 4, 'single', { renderSlot: 'ip-post', order: 6 }),
  rule('ip sla <id>', G, 3, 'single', { section: { mode: 'config-ip-sla', separator: true }, ...CRYPTO_SECTION }),
  rule('icmp-echo <rest>', ['ip sla'], 1, 'single'),
  rule('frequency <seconds>', ['ip sla'], 1, 'single'),
  rule('timeout <ms>', ['ip sla'], 1, 'single'),
  rule('threshold <ms>', ['ip sla'], 1, 'single'),
  rule('request-data-size <bytes>', ['ip sla'], 1, 'single'),
  rule('archive', G, 1, 'single', { section: { mode: 'config-archive', separator: true }, ...CRYPTO_SECTION }),
  rule('path <prefix>', ['archive'], 1, 'single'),
  rule('maximum <count>', ['archive'], 1, 'single'),
  rule('write-memory', ['archive'], 1, 'single'),
  rule('track <object> ip sla <id> <mode>', G, 2, 'single', { section: { mode: 'config-track', separator: true }, ...CRYPTO_SECTION }),
  rule('delay <rest>', ['track'], 1, 'single'),
  rule('route-map <name> <action> <seq>', G, 4, 'single', { section: { mode: 'config-route-map', separator: true }, ...CRYPTO_SECTION }),
  rule('match ip address <rest>', ['route-map'], 3, 'single'),
  rule('set ip next-hop verify-availability <address> <order> track <id>', ['route-map'], 6, 'single'),
  rule('set ip next-hop <rest>', ['route-map'], 3, 'single'),
  rule('ip policy route-map <name>', IF, 3, 'single', { group: 'ip' }),
  rule('track <object> interface <interface> line-protocol', G, 2, 'single'),
  rule('service <name>', G, 2, 'single', { renderSlot: 'service' }),
  rule('ftp-user <name> <password> <access>', G, 2, 'single', { renderSlot: 'service' }),
  rule('vpn identity <name> <issuer> <status>', G, 2, 'single', { renderSlot: 'service' }),
  rule('vpn trust <name> <issuer>', G, 2, 'single', { renderSlot: 'service' }),
  rule('vpn user <name> <code> <status>', G, 3, 'single', { renderSlot: 'service' }),
  rule('vpn publish <host> <path> <action>', G, 4, 'single', { renderSlot: 'service' }),
  rule('vpn route <host> <route>', G, 3, 'single', { renderSlot: 'service' }),
  rule('aaa new-model', G, 2, 'single'),
  rule('aaa authentication dot1x default group radius', G, 4, 'single'),
  rule('dot1x system-auth-control', G, 2, 'single'),
  rule('nac user <name> key <rest>', G, 3, 'single', { secretToken: 4 }),
  rule('login block-for <rest>', G, 2, 'single'),
  rule('login quiet-mode access-class <list>', G, 3, 'single'),
  rule('control-plane', G, 1, 'single', {section: {mode: 'config-cp', separator: true}, ...CRYPTO_SECTION}),
  rule('service-policy input <name>', ['control-plane'], 2, 'single'),
  rule('aaa authentication login default <rest>', G, 4, 'single'),
  rule('aaa accounting exec default <rest>', G, 4, 'single'),
  rule('radius-server host <address> key <rest>', G, 3, 'single', { secretToken: 4 }),
  rule('radius-server client <address> key <rest>', G, 3, 'single', { secretToken: 4 }),
  rule('radius-server timeout <seconds>', G, 2, 'single'),
  rule('enable secret <rest>', G, 2, 'single', { renderSlot: 'enable', secretToken: 2 }),
  rule('enable password <rest>', G, 2, 'single', { renderSlot: 'enable', secretToken: 2 }),
  rule('username <name> secret <rest>', G, 2, 'single', { renderSlot: 'username', secretToken: 3 }),
  rule('username <name> password <rest>', G, 2, 'single', { renderSlot: 'username', secretToken: 3 }),
  // P3 (§5.2, D14): the privilege forms keep identity 2 (one slot per user) with the secret at token 5
  rule('username <name> privilege <level> secret <rest>', G, 2, 'single', { renderSlot: 'username', secretToken: 5 }),
  rule('username <name> privilege <level> password <rest>', G, 2, 'single', { renderSlot: 'username', secretToken: 5 }),
  rule('banner <type> <rest>', G, 2, 'single', { renderSlot: 'banner', freeTextFrom: 2 }),
  rule('no <rest>', ANY, 1, 'multi', { renderSlot: 'global-no' }),

  // ── sections ──
  rule('interface <name>', G, 2, 'single', {
    section: { mode: 'config-if', separator: true, childOrder: INTERFACE_CHILD_ORDER },
    impliedDefault: { line: ['shutdown'], negated: true },
    renderSlot: 'interface',
  }),
  // P3 (§5): the identity stays 2, so `router ospf 1` and [C1] `router eigrp 100` are different slots; a second OSPF
  // process is refused by the handler (`ospfOneProcess`), never stored here. Children render in ROUTER_CHILD_ORDER.
  rule('router <protocol> <rest>', G, 2, 'single', {
    section: { mode: 'config-router', separator: true, childOrder: ROUTER_CHILD_ORDER },
    renderSlot: 'router',
  }),
  rule('line <type> <first> <last>', G, 3, 'single', {
    section: { mode: 'config-line', separator: true, childOrder: LINE_CHILD_ORDER },
    renderSlot: 'line',
  }),
  rule('ip dhcp pool <name>', G, 4, 'single', {
    section: { mode: 'dhcp-config', separator: true, childOrder: DHCP_POOL_CHILD_ORDER },
    renderSlot: 'dhcp',
    order: 1,
  }),

  // ── global ip / ipv6 lines ──
  rule('ip dhcp excluded-address <low> <high>', G, 3, 'multi', { group: 'ip', renderSlot: 'dhcp', order: 0 }),
  rule('ip route <rest>', G, 2, 'multi', { group: 'ip', renderSlot: 'ip-post' }),
  rule('ip prefix-list <name> seq <sequence> <rest>', G, 5, 'single', { group: 'ip', renderSlot: 'ip-post' }),
  // Explicit P4 simulator controls; historical configurations contain none of these lines.
  rule('ip reflexive-list timeout <seconds>', G, 3, 'single', { group: 'ip', renderSlot: 'ip-post' }),
  rule('ip fragmentation overlap <policy>', G, 3, 'single', { group: 'ip', renderSlot: 'ip-pre' }),
  rule('ip fragmentation', G, 2, 'single', { group: 'ip', renderSlot: 'ip-pre' }),
  rule('ipv6 reassembly', G, 2, 'single', { group: 'ipv6', renderSlot: 'ipv6-pre' }),
  rule('ipv6 nd raguard policy <name>', G, 5, 'single', { section: { mode: 'config-ra-guard', separator: true }, renderSlot: 'ipv6-pre' }),
  rule('ipv6 dhcp guard policy <name>', G, 5, 'single', { section: { mode: 'config-dhcp-guard', separator: true }, renderSlot: 'ipv6-pre' }),
  rule('time-range <name>', G, 2, 'single', { section: { mode: 'config-time-range', separator: true }, renderSlot: 'ip-post' }),
  rule('absolute <rest>', ['time-range'], 1, 'single'),
  rule('periodic <rest>', ['time-range'], 1, 'multi'),
  rule('ipv6 nd inspection policy <name>', G, 5, 'single', { section: { mode: 'config-nd-inspection', separator: true }, renderSlot: 'ipv6-pre' }),
  rule('tracking <state>', ['ipv6 nd inspection policy'], 1, 'single'),
  rule('limit address-count <count>', ['ipv6 nd inspection policy'], 2, 'single'),
  rule('ipv6 nd inspection <rest>', IF, 3, 'single', { group: 'ipv6' }),
  rule('ipv6 neighbor binding vlan <vlan> <address> <rest>', G, 6, 'single', { group: 'ipv6', renderSlot: 'ipv6-pre' }),
  rule('device-role <role>', ['ipv6 nd raguard policy', 'ipv6 dhcp guard policy', 'ipv6 nd inspection policy'], 1, 'single'),
  rule('trusted-port', ['ipv6 nd raguard policy', 'ipv6 dhcp guard policy', 'ipv6 nd inspection policy'], 1, 'single'),
  rule('unknown-next-header <action>', ['ipv6 nd raguard policy', 'ipv6 dhcp guard policy', 'ipv6 nd inspection policy'], 1, 'single'),
  rule('ipv6 nd raguard <rest>', IF, 3, 'single', { group: 'ipv6' }),
  rule('ipv6 dhcp guard <rest>', IF, 3, 'single', { group: 'ipv6' }),
  rule('ip default-gateway <gateway>', G, 2, 'single', { group: 'ip', renderSlot: 'ip-post' }),
  rule('ip forward-protocol <rest>', G, 2, 'multi', { group: 'ip', renderSlot: 'ip-post' }),
  rule('ip http server', G, 3, 'single', { group: 'ip', renderSlot: 'ip-post' }),
  rule('ip http page <path> <rest>', G, 4, 'single', { group: 'ip', renderSlot: 'ip-post', freeTextFrom: 4 }),
  rule('ip http <setting> <rest>', G, 3, 'multi', { group: 'ip', renderSlot: 'ip-post' }),
  // P2 (§5.2, D2): `ip routing` and `no ip routing` share one slot and each is stored as typed.
  rule('ip routing', G, 2, 'single', { group: 'ip', renderSlot: 'ip-pre', bothForms: true }),
  rule('ip domain-lookup', G, 2, 'single', { group: 'ip', renderSlot: 'ip-pre' }),
  rule('ip domain-name <name>', G, 2, 'single', { group: 'ip', renderSlot: 'ip-pre' }),
  rule('ip name-server <rest>', G, 2, 'multi', { group: 'ip', renderSlot: 'ip-pre' }),
  rule('ip host <name> <rest>', G, 3, 'single', { group: 'ip', renderSlot: 'ip-pre' }),
  rule('ip dns server', G, 3, 'single', { group: 'ip', renderSlot: 'ip-pre' }),
  rule('ip dns record <name> <type> <data> <ttl>', G, 3, 'multi', { group: 'ip', renderSlot: 'ip-pre' }),
  rule('ipv6 unicast-routing', G, 2, 'single', { group: 'ipv6', renderSlot: 'ipv6-pre' }),
  rule('ipv6 route <rest>', G, 2, 'multi', { group: 'ipv6', renderSlot: 'ipv6-post' }),

  // ── interface lines ──
  rule('description <rest>', ANY, 1, 'single', { freeTextFrom: 1 }),
  rule('mac-address <mac>', IF, 1, 'single'),
  rule('ip address <rest>', IF, 2, 'single', { group: 'ip' }),
  rule('ip helper-address <address>', IF, 2, 'multi', { group: 'ip' }),
  // P5 EIGRP summary routes are one interface-scoped setting per AS and prefix; the trailing distance is optional.
  rule('ip summary-address eigrp <as> <address> <mask> <rest>', IF, 6, 'single', { group: 'ip' }),
  rule('ipv6 enable', IF, 2, 'single', { group: 'ipv6' }),
  rule('ipv6 address autoconfig', IF, 3, 'single', { group: 'ipv6' }),
  rule('ipv6 address <prefix> <kind>', IF, 2, 'multi', { group: 'ipv6' }),
  rule('ipv6 nd suppress-ra', IF, 3, 'single', { group: 'ipv6' }),
  rule('shutdown', IF, 1, 'single'),
  rule('duplex <mode>', IF, 1, 'single'),
  rule('speed <speed>', IF, 1, 'single'),
  rule('switchport', IF, 1, 'single', { storeNegation: true }),
  rule('clock rate <bps>', IF, 2, 'single'),
  rule('encapsulation <encapsulation>', IF, 1, 'single'),
  rule('bandwidth <kbps>', IF, 1, 'single'),
  rule('keepalive <seconds>', IF, 1, 'single', { storeNegation: true }),
  rule('ssid <rest>', IF, 1, 'single', { freeTextFrom: 1 }),
  rule('security <mode>', IF, 1, 'single'),
  rule('passphrase <rest>', IF, 1, 'single', { freeTextFrom: 1, secretToken: 1 }),
  rule('band <band>', IF, 1, 'single'),
  rule('channel <channel>', IF, 1, 'single'),
  rule('channel-width <mhz>', IF, 1, 'single'),
  rule('tx-power <dbm>', IF, 1, 'single'),
  rule('peer-key <rest>', IF, 1, 'single', { freeTextFrom: 1, secretToken: 1 }),
  rule('beacons', IF, 1, 'single'),

  // ── dhcp pool lines ──
  rule('network <address> <mask>', POOL, 1, 'single'),
  rule('default-router <rest>', POOL, 1, 'single'),
  rule('dns-server <rest>', POOL, 1, 'single'),
  rule('domain-name <name>', POOL, 1, 'single'),
  rule('lease <rest>', POOL, 1, 'single'),

  // ── line (console / vty) lines ──
  rule('password <rest>', LINE, 1, 'single', { secretToken: 1 }),
  rule('login <rest>', LINE, 1, 'single'),
  rule('exec-timeout <minutes> <seconds>', LINE, 1, 'single'),

  // ── P2 §5.1 switching (global) ──
  rule('vlan <vlan-list>', G, 2, 'single', {
    section: { mode: 'config-vlan', separator: true, childOrder: VLAN_CHILD_ORDER },
    ...EARLY_SECTION,
  }),
  rule('spanning-tree mode <mode>', G, 2, 'single', { negationRestoresDefault: true, ...EARLY_GLOBAL }),
  rule('spanning-tree extend system-id', G, 2, 'single', EARLY_GLOBAL),
  rule('spanning-tree vlan <vlan-list> priority <priority>', G, 4, 'single', EARLY_GLOBAL),
  // `spanning-tree vlan <v>` is the default state; `no spanning-tree vlan <v>` persists (one stored negation per VLAN)
  rule('spanning-tree vlan <vlan-list>', G, 3, 'single', { storeNegation: true, ...EARLY_GLOBAL }),
  rule('port-channel load-balance <method>', G, 2, 'single', EARLY_GLOBAL),
  rule('errdisable recovery cause <cause>', G, 3, 'multi', EARLY_GLOBAL),
  rule('errdisable recovery interval <seconds>', G, 3, 'single', EARLY_GLOBAL),
  rule('mac address-table static <rest>', G, 3, 'multi', EARLY_GLOBAL),
  rule('mac address-table aging-time <seconds>', G, 3, 'single', EARLY_GLOBAL),

  // ── P2 §5.1 switching (config-vlan) ──
  rule('name <name>', VLAN, 1, 'single'),

  // ── P2 §5.1 switching (interface) ──
  rule('switchport mode <rest>', IF, 2, 'single'),
  rule('private-vlan association <list>', ['vlan'], 2, 'single'),
  rule('remote-span', ['vlan'], 1, 'single'),
  rule('private-vlan <role>', ['vlan'], 1, 'single'),
  rule('switchport private-vlan host-association <primary> <secondary>', IF, 3, 'single'),
  rule('switchport private-vlan mapping trunk <primary> <list>', IF, 5, 'single'),
  rule('switchport private-vlan mapping <primary> <list>', IF, 3, 'single'),
  rule('switchport private-vlan association trunk <primary> <secondary>', IF, 5, 'single'),
  rule('switchport private-vlan trunk native vlan <vlan>', IF, 5, 'single'),
  rule('switchport private-vlan trunk allowed vlan <list>', IF, 5, 'single'),
  rule('private-vlan mapping <list>', IF, 2, 'single'),
  rule('switchport access vlan <vlan>', IF, 3, 'single'),
  rule('authentication port-control auto', IF, 2, 'single'),
  rule('dot1x guest-vlan <vlan>', IF, 2, 'single'),
  rule('dot1x timeout reauth-period <seconds>', IF, 3, 'single'),
  rule('dot1x credentials <user> key <rest>', IF, 2, 'single', {secretToken:4}),
  rule('dot1x posture <state>', IF, 2, 'single'),
  rule('switchport trunk native vlan <vlan>', IF, 4, 'single'),
  rule('switchport trunk allowed vlan <rest>', IF, 4, 'single'),
  rule('switchport voice vlan <vlan>', IF, 3, 'single'), // [S4]
  rule('switchport nonegotiate', IF, 2, 'single'),
  // sticky addresses before the sticky flag: a five-token line ties on the literal prefix and table order decides
  rule('switchport port-security mac-address sticky <mac>', IF, 5, 'multi'),
  rule('switchport port-security mac-address sticky', IF, 4, 'single'),
  rule('switchport port-security mac-address <mac>', IF, 3, 'multi'),
  rule('switchport port-security maximum <count>', IF, 3, 'single'),
  rule('switchport port-security violation <mode>', IF, 3, 'single'),
  // any other port-security setting keeps its own identity instead of replacing `switchport port-security`
  rule('switchport port-security <setting> <rest>', IF, 3, 'multi'),
  rule('switchport port-security', IF, 2, 'single'),
  rule('spanning-tree portfast <rest>', IF, 2, 'single'),
  rule('spanning-tree bpduguard <mode>', IF, 2, 'single'),
  rule('spanning-tree guard <mode>', IF, 2, 'single'),
  rule('spanning-tree cost <cost>', IF, 2, 'single'),
  rule('spanning-tree port-priority <priority>', IF, 2, 'single'),
  rule('spanning-tree vlan <vlan-list> cost <cost>', IF, 4, 'single'),
  rule('spanning-tree vlan <vlan-list> port-priority <priority>', IF, 4, 'single'),
  rule('channel-group <group> mode <mode>', IF, 1, 'single'),

  // ── P2 §5.2 routing and services (global) ──
  rule('ip nat pool <name> <rest>', G, 4, 'single', { group: 'ip', renderSlot: 'ip-post' }),
  rule('ip nat inside source list <acl> <rest>', G, 6, 'single', { group: 'ip', renderSlot: 'ip-post' }),
  rule('ip nat inside source static <rest>', G, 5, 'multi', { group: 'ip', renderSlot: 'ip-post' }), // incl. [S9] tcp|udp
  rule('ip nat translation <timeout> <seconds>', G, 4, 'single', { group: 'ip', renderSlot: 'ip-post' }), // [S9]
  // P3 (D12): numbered entries are sequenced per list number (ConfigNode.seq, never rendered)
  rule('access-list <number> <rest>', G, 2, 'multi', { renderSlot: 'ip-post', order: 1, ...SEQ_BY_NUMBER }),
  rule('ip access-list standard <name>', G, 4, 'single', {
    section: { mode: 'config-std-nacl', separator: true },
    renderSlot: 'ip-post',
    order: 2,
  }),
  rule('ipv6 dhcp pool <name>', G, 4, 'single', {
    section: { mode: 'config-dhcpv6', separator: true, childOrder: DHCPV6_POOL_CHILD_ORDER },
    renderSlot: 'dhcp',
    order: 2,
  }),
  rule('voice vlan <vlan>', G, 2, 'single'), // [S4] the IP phone's Voice VLAN field (§5.5)

  // ── P2 §5.2 routing and services (sub-modes) ──
  // P3 (D12): the entries of a standard or extended section are sequenced per section
  rule('permit <rest>', ACL_SECTIONS, 1, 'multi', SEQ_SECTION),
  rule('deny <rest>', ACL_SECTIONS, 1, 'multi', SEQ_SECTION),
  rule('address prefix <prefix> <rest>', POOL6, 2, 'single'),
  rule('dns-server <address>', POOL6, 1, 'multi'),
  rule('domain-name <name>', POOL6, 1, 'single'),

  // ── P2 §5.2 routing and services (interface) ──
  rule('ip nat <side>', IF, 2, 'single', { group: 'ip' }),
  // [S7] §5.2: storeNegation — only `no ip proxy-arp` is stored; with no line the arp reader takes the profile default
  rule('ip proxy-arp', IF, 2, 'single', { group: 'ip', storeNegation: true }),
  rule('ipv6 address dhcp', IF, 3, 'single', { group: 'ipv6' }),
  rule('ipv6 dhcp server <pool>', IF, 3, 'single', { group: 'ipv6' }),
  rule('ipv6 nd managed-config-flag', IF, 3, 'single', { group: 'ipv6' }),
  rule('ipv6 nd other-config-flag', IF, 3, 'single', { group: 'ipv6' }),
  // [S2] HSRP: the group number is optional, so each setting has a group-less and a grouped form
  rule('standby version <version>', IF, 2, 'single'),
  rule('standby ip <rest>', IF, 2, 'single'),
  rule('standby <group> ip <rest>', IF, 3, 'single'),
  rule('standby priority <priority>', IF, 2, 'single'),
  rule('standby <group> priority <priority>', IF, 3, 'single'),
  rule('standby preempt <rest>', IF, 2, 'single'),
  rule('standby <group> preempt <rest>', IF, 3, 'single'),
  rule('standby timers <rest>', IF, 2, 'single'),
  rule('standby <group> timers <rest>', IF, 3, 'single'),
  // P5: one priority decrement per tracked object, with group-less group 0 and explicit group forms.
  rule('standby track <object> decrement <decrement>', IF, 3, 'multi'),
  rule('standby <group> track <object> decrement <decrement>', IF, 4, 'multi'),

  // ── P2 §5.3 wireless ──
  rule('capwap enable', G, 2, 'single', EARLY_GLOBAL),
  rule('capwap controller <address>', G, 2, 'multi', EARLY_GLOBAL),
  rule('wlc-interface <name>', G, 2, 'single', {
    section: { mode: 'config-wlc-if', separator: true, childOrder: WLC_INTERFACE_CHILD_ORDER },
    renderSlot: 'interface',
    order: -2,
  }),
  rule('wlan <id> <profile> <ssid>', G, 4, 'single', {
    section: { mode: 'config-wlan', separator: true, childOrder: WLAN_CHILD_ORDER },
    renderSlot: 'interface',
    order: -1,
  }),
  rule('vlan <vlan>', WLC_IF, 1, 'single'),
  rule('address <address> <mask>', WLC_IF, 1, 'single'),
  rule('gateway <address>', WLC_IF, 1, 'single'),
  rule('dhcp-server <address>', WLC_IF, 1, 'single'),
  rule('security <mode>', WLAN, 1, 'single'),
  rule('passphrase <rest>', WLAN, 1, 'single', { freeTextFrom: 1, secretToken: 1 }),
  rule('interface <name>', WLAN, 1, 'single'),
  rule('radio <band>', WLAN, 1, 'single'),
  rule('shutdown', WLAN, 1, 'single'),

  // ── P3 §5.1 routing: OSPF (MUST) ──
  rule('router-id <address>', ROUTER, 1, 'single'),
  // multi, identity 3: `no network A W` removes that network whatever its area; the handler refuses A W in another area
  rule('network <address> <wildcard> area <area>', ROUTER, 3, 'multi'),
  rule('passive-interface default', ROUTER, 2, 'single'),
  // both forms, so the stored negation that `passive-interface default` needs (`no passive-interface X`) survives
  // replay (reload, export, the clone); the handler clears it when the default goes and needs none without it
  rule('passive-interface <interface>', ROUTER, 2, 'multi', { bothForms: true }),
  rule('auto-cost reference-bandwidth <mbps>', ROUTER, 2, 'single'),
  rule('default-information originate <rest>', ROUTER, 2, 'single'),
  rule('maximum-paths <paths>', ROUTER, 1, 'single'),
  // interface: `ip ospf <pid> area <a>` is one slot per interface (identity 2 under the `ip ospf` leaf), so another
  // pid's line is replaced; the per-setting lines have identity 3
  rule('ip ospf <pid> area <area>', IF, 2, 'single', { group: 'ip' }),
  rule('ip ospf cost <cost>', IF, 3, 'single', { group: 'ip' }),
  rule('ip ospf priority <priority>', IF, 3, 'single', { group: 'ip' }),
  rule('ip ospf hello-interval <seconds>', IF, 3, 'single', { group: 'ip' }),
  rule('ip ospf dead-interval <seconds>', IF, 3, 'single', { group: 'ip' }),
  rule('ip ospf network <type>', IF, 3, 'single', { group: 'ip' }),

  // ── P3 §5.2 ACLs and device access (MUST) ──
  rule('access-list <number> remark <rest>', G, 2, 'multi', { renderSlot: 'ip-post', order: 1, freeTextFrom: 3, ...SEQ_BY_NUMBER }),
  rule('ip access-list extended <name>', G, 4, 'single', {
    section: { mode: 'config-ext-nacl', separator: true },
    renderSlot: 'ip-post',
    order: 2,
  }),
  rule('remark <rest>', ACL_SECTIONS, 1, 'multi', { freeTextFrom: 1, ...SEQ_SECTION }),
  // one line per direction: the handler removes the same-direction line before storing (D12), so the AST keeps a multi
  // line whose value is the whole `<list> <dir>` pair
  rule('ip access-group <list> <direction>', IF, 2, 'multi', { group: 'ip' }),
  // P4 `evaluate NAME` is an ordered non-IP ACL row and shares the section's entry sequence with permit/deny lines.
  rule('evaluate <name>', ['ip access-list extended'], 1, 'multi', SEQ_SECTION),
  rule('access-class <list> <direction>', LINE, 1, 'single'),
  rule('transport input <rest>', LINE, 2, 'single'),
  rule('crypto key generate rsa <rest>', G, 4, 'single', { renderSlot: 'ip-pre', order: 1 }),
  rule('ip ssh version <version>', G, 3, 'single', { group: 'ip', renderSlot: 'ip-pre', order: 2 }),
  rule('ip ssh time-out <seconds>', G, 3, 'single', { group: 'ip', renderSlot: 'ip-pre', order: 2 }),
  rule('ip ssh authentication-retries <count>', G, 3, 'single', { group: 'ip', renderSlot: 'ip-pre', order: 2 }),

  // ── P3 §5.3 access-layer hardening (MUST) ──
  rule('ip dhcp snooping', G, 3, 'single', { group: 'ip', renderSlot: 'ip-pre' }),
  rule('ip dhcp snooping vlan <vlan-list>', G, 5, 'single', { group: 'ip', renderSlot: 'ip-pre' }),
  rule('ip dhcp snooping verify mac-address', G, 5, 'single', { group: 'ip', renderSlot: 'ip-pre', storeNegation: true }),
  rule('ip dhcp snooping information option', G, 5, 'single', { group: 'ip', renderSlot: 'ip-pre', storeNegation: true }),
  rule('ip source binding <mac> vlan <vlan> <address> interface <interface>', G, 6, 'single', { group: 'ip', renderSlot: 'ip-pre' }),
  rule('ip arp inspection vlan <vlan-list>', G, 5, 'single', { group: 'ip', renderSlot: 'ip-pre' }),
  rule('ip dhcp snooping trust', IF, 4, 'single', { group: 'ip' }),
  rule('ip dhcp snooping limit rate <pps>', IF, 5, 'single', { group: 'ip' }),
  rule('ip arp inspection trust', IF, 4, 'single', { group: 'ip' }),
  rule('ip arp inspection limit <rest>', IF, 4, 'single', { group: 'ip' }),

  // ── P3 §5.4 QoS marking (MUST) ──
  // SEC-06. Separate inspection policies from QoS, including their respective class-default contexts.
  rule('zone security <name>', G, 3, 'single', {section: {mode: 'config-sec-zone', separator: true}, ...QOS_CMAP_SECTION}),
  rule('description <rest>', ['zone security'], 1, 'single'),
  rule('zone-member security <name>', IF, 2, 'single'),
  rule('zone-pair security <name> source <source> destination <destination>', G, 3, 'single',
    {section: {mode: 'config-sec-zone-pair', separator: true}, ...CRYPTO_SECTION}),
  rule('service-policy type inspect <name>', ['zone-pair security'], 3, 'single'),
  rule('service-policy type application <name>', ['zone-pair security'], 3, 'single'),
  rule('sensor mode <mode>', ['zone-pair security'], 2, 'single'),
  rule('sensor signature <seq> <rest>', ['zone-pair security'], 3, 'single'),
  rule('application-policy <name>', G, 2, 'single', {section: {mode: 'config-app-policy', separator: true}, ...QOS_PMAP_SECTION}),
  rule('rule <seq> <rest>', ['application-policy'], 2, 'single'),
  rule('class-map type inspect <mode> <name>', G, 5, 'single', {section: {mode: 'config-cmap-inspect', separator: true}, ...QOS_CMAP_SECTION}),
  rule('match <rest>', ['class-map type inspect'], 2, 'multi'),
  rule('policy-map type inspect <name>', G, 4, 'single', {section: {mode: 'config-pmap-inspect', separator: true}, ...QOS_PMAP_SECTION}),
  rule('class type inspect <name>', ['policy-map type inspect'], 4, 'single', {section: {mode: 'config-pmap-inspect-c', separator: false}}),
  rule('class class-default', ['policy-map type inspect'], 2, 'single', {section: {mode: 'config-pmap-inspect-c', separator: false}}),
  rule('inspect', ['class type inspect'], 1, 'single'),
  rule('pass', ['class type inspect'], 1, 'single'),
  rule('drop <rest>', ['class type inspect'], 1, 'single'),

  rule('class-map <rest>', G, 2, 'single', { section: { mode: 'config-cmap', separator: true }, ...QOS_CMAP_SECTION }),
  rule('match <rest>', CMAP, 2, 'multi'),
  rule('policy-map <name>', G, 2, 'single', { section: { mode: 'config-pmap', separator: true }, ...QOS_PMAP_SECTION }),
  rule('class <name>', PMAP, 2, 'single', { section: { mode: 'config-pmap-c', separator: false, childOrder: POLICY_CLASS_CHILD_ORDER } }),
  rule('set <rest>', PMAP_CLASS, 2, 'single'),
  // one policy per direction (a per-direction slot; not a PHY_CONFIG_KEYS line in the MUST plan, D16)
  rule('service-policy <direction> <name>', IF, 2, 'single'),

  // ── P3 §5.5 discovery and time (MUST) ──
  rule('cdp run', G, 2, 'single', { renderSlot: 'global-no', bothForms: true }),
  rule('cdp timer <seconds>', G, 2, 'single', { renderSlot: 'global-no' }),
  rule('cdp holdtime <seconds>', G, 2, 'single', { renderSlot: 'global-no' }),
  rule('cdp advertise-v2', G, 2, 'single', { renderSlot: 'global-no', storeNegation: true }),
  rule('cdp enable', IF, 2, 'single', { bothForms: true }),
  rule('lldp run', G, 2, 'single', { renderSlot: 'global-no' }),
  rule('lldp timer <seconds>', G, 2, 'single', { renderSlot: 'global-no' }),
  rule('lldp holdtime <seconds>', G, 2, 'single', { renderSlot: 'global-no' }),
  rule('lldp reinit <seconds>', G, 2, 'single', { renderSlot: 'global-no' }),
  rule('lldp transmit', IF, 2, 'single', { storeNegation: true }),
  rule('lldp receive', IF, 2, 'single', { storeNegation: true }),
  rule('clock timezone <rest>', G, 2, 'single', { renderSlot: 'hostname', order: 1 }),
  // one slot per server address (identity 3), so `prefer` or `source` replaces that server's line
  rule('ntp server <address> <rest>', G, 3, 'single'),
  rule('ntp authenticate', G, 2, 'single'),
  rule('ntp trusted-key <id>', G, 3, 'single'),
  rule('ntp authentication-key <id> <algorithm> <rest>', G, 3, 'single', { secretToken: 4, freeTextFrom: 4 }),
  rule('ntp master <rest>', G, 2, 'single'),
  rule('ntp source <interface>', G, 2, 'single'),

  // ── P3 §5.6 device API (MUST) ──
  rule('ip http secure-server', G, 3, 'single', { group: 'ip', renderSlot: 'ip-post' }),
  rule('ip http authentication <kind>', G, 3, 'single', { group: 'ip', renderSlot: 'ip-post' }),
  rule('restconf', G, 1, 'single'),

  // ── [C1] EIGRP (§2.16, §5.1) ──
  rule('router eigrp <as>', G, 2, 'single', {
    section: { mode: 'config-router-eigrp', separator: true, childOrder: EIGRP_CHILD_ORDER },
    renderSlot: 'router',
  }),
  rule('network <address> <rest>', EIGRP, 2, 'multi'),
  rule('eigrp router-id <address>', EIGRP, 2, 'single'),
  rule('passive-interface default', EIGRP, 2, 'single'),
  rule('passive-interface <interface>', EIGRP, 2, 'multi', { bothForms: true }),
  rule('metric weights <rest>', EIGRP, 2, 'single'),
  rule('maximum-paths <paths>', EIGRP, 1, 'single'),
  rule('variance <multiplier>', EIGRP, 1, 'single'),
  // Leave the mandatory increment outside the identity so a global no form is an exact removal.
  rule('offset-list <acl> <direction> <offset> <rest>', EIGRP, 3, 'multi'),
  rule('eigrp stub <options>', EIGRP, 2, 'single'),
  rule('delay <tens-of-us>', IF, 1, 'single'),
  rule('ip hello-interval eigrp <as> <seconds>', IF, 4, 'single', { group: 'ip' }),
  rule('ip hold-time eigrp <as> <seconds>', IF, 4, 'single', { group: 'ip' }),

  // ── [S18] GRE tunnel interface and [C13] its IPsec mode (§5.7) ──
  rule('tunnel source <source>', IF, 2, 'single'),
  rule('tunnel destination <address>', IF, 2, 'single'),
  rule('tunnel mode <rest>', IF, 2, 'single'),
  rule('tunnel protection <rest>', IF, 2, 'single'),
  rule('ip mtu <bytes>', IF, 2, 'single', { group: 'ip' }),
  rule('ip tcp adjust-mss <bytes>', IF, 3, 'single', { group: 'ip' }),

  // ── [C13] the crypto sections (§2.17, §5.7) ──
  rule('key chain <name>', G, 3, 'single', { section: { mode: 'config-keychain', separator: true }, ...CRYPTO_SECTION }),
  rule('key <id>', ['key chain'], 2, 'single', { section: { mode: 'config-keychain-key', separator: false } }),
  rule('key-string <rest>', ['key'], 1, 'single', { secretToken: 1, freeTextFrom: 1 }),
  rule('cryptographic-algorithm <algorithm>', ['key'], 1, 'single'),
  rule('send-lifetime <rest>', ['key'], 1, 'single'),
  rule('accept-lifetime <rest>', ['key'], 1, 'single'),

  rule('crypto ikev2 keyring <name>', G, 4, 'single', { section: { mode: 'config-ikev2-keyring', separator: true }, ...CRYPTO_SECTION }),
  rule('peer <name>', IKE_KEYRING, 2, 'single', {
    section: { mode: 'config-ikev2-keyring-peer', separator: false, childOrder: IKEV2_PEER_CHILD_ORDER },
  }),
  rule('address <address>', IKE_PEER, 1, 'single'),
  rule('pre-shared-key <rest>', IKE_PEER, 1, 'single', { secretToken: 1 }),
  rule('crypto ikev2 profile <name>', G, 4, 'single', {
    section: { mode: 'config-ikev2-profile', separator: true, childOrder: IKEV2_PROFILE_CHILD_ORDER },
    renderSlot: 'dhcp',
    order: 6,
  }),
  rule('match identity remote address <address> <rest>', IKE_PROFILE, 5, 'single'),
  rule('authentication local <method>', IKE_PROFILE, 2, 'single'),
  rule('authentication remote <method>', IKE_PROFILE, 2, 'single'),
  rule('keyring local <name>', IKE_PROFILE, 2, 'single'),
  rule('crypto ipsec profile <name>', G, 4, 'single', { section: { mode: 'config-ipsec-profile', separator: true }, renderSlot: 'dhcp', order: 7 }),
  rule('set ikev2-profile <name>', IPSEC_PROFILE, 2, 'single'),

  // ── [S19] PPP on serial interfaces (§5.7; the global `username <n> password <pw>` form is the P0 rule above) ──
  rule('ppp authentication <rest>', IF, 2, 'single'),
  rule('ppp pap sent-username <name> password <rest>', IF, 3, 'single', { secretToken: 5 }),
  rule('peer neighbor-route', IF, 2, 'single', { storeNegation: true }),
  rule('ip local pool <name> <first> <last>', G, 4, 'single'),
  rule('dialer pool <number>', IF, 2, 'single'),
  rule('pppoe service-name <name>', IF, 2, 'single'),
  rule('pppoe-client dial-pool-number <number>', IF, 2, 'single'),
  rule('pppoe-server bind <interface>', IF, 3, 'single'),
  rule('peer default ip address pool <name>', IF, 5, 'single'),

  // ── [S20]/[S21] queueing actions under `policy-map` / `class`, and interface WFQ (§5.4) ──
  rule('priority <rest>', PMAP_CLASS, 1, 'single'),
  rule('bandwidth <rest>', PMAP_CLASS, 1, 'single'),
  rule('queue-limit <packets>', PMAP_CLASS, 1, 'single'),
  rule('fair-queue', PMAP_CLASS, 1, 'single'),
  rule('police <rest>', PMAP_CLASS, 1, 'single'),
  rule('shape average <rest>', PMAP_CLASS, 2, 'single'),
  rule('fair-queue', IF, 1, 'single'),

  // ── [S24]/[S25] logging (§5.7): tail slot, like every rule-less line before them ──
  rule('service timestamps <kind> <rest>', G, 3, 'single', { renderSlot: 'service' }),
  rule('logging buffered <rest>', G, 2, 'single'),
  rule('logging console <rest>', G, 2, 'single', { bothForms: true }),
  rule('logging monitor <rest>', G, 2, 'single'),
  rule('logging host <address>', G, 2, 'multi'),
  rule('logging trap <level>', G, 2, 'single'),
  rule('logging source-interface <interface>', G, 2, 'single'),
  rule('logging facility <facility>', G, 2, 'single'),
  // `logging <addr>` (the alias of `logging host <addr>`); every keyword form above is more specific
  rule('logging <address>', G, 2, 'multi'),

  // ── P3c (ARCHITECTURE-P3C §5; W1b cli): every P3c line, ahead of the grammar (W3a) ──
  // [S5] OSPF authentication: one slot per area in the router section; per interface the mode, the plain key (a secret)
  // and the MD5 keys, one slot per key id (multi-instance: `no ip ospf message-digest-key 1` removes key 1 only)
  rule('area <area> authentication <rest>', ROUTER, 3, 'single'),
  rule('area <area> stub <rest>', ROUTER, 3, 'single'),
  rule('area <area> nssa <rest>', ROUTER, 3, 'single'),
  rule('redistribute static <rest>', ROUTER, 2, 'single'),
  rule('area <area> default-cost <metric>', ROUTER, 3, 'single'),
  rule('area <area> range <network> <mask> <rest>', ROUTER, 5, 'single'),
  rule('area <area> filter-list prefix <name> <direction>', ROUTER, 6, 'multi'),
  rule('ip ospf authentication <rest>', IF, 3, 'single', { group: 'ip' }),
  rule('ip ospf authentication-key <rest>', IF, 3, 'single', { group: 'ip', secretToken: 3, freeTextFrom: 3 }),
  rule('ip ospf message-digest-key <id> md5 <rest>', IF, 4, 'single', { group: 'ip', secretToken: 5, freeTextFrom: 5 }),
  // [C7] (`ip mtu <bytes>` is the [S18] rule above)
  rule('ip ospf mtu-ignore', IF, 3, 'single', { group: 'ip' }),
  // [S6] OSPFv3: the `ipv6 router ospf <pid>` section (identity 4, so a second pid is another slot the handler refuses,
  // `ospf6OneProcess`) and the interface lines, mirroring the OSPFv2 identities
  rule('ipv6 router ospf <pid>', G, 4, 'single', {
    section: { mode: 'config-rtr', separator: true, childOrder: OSPF6_CHILD_ORDER },
    renderSlot: 'router',
    order: 1,
  }),
  rule('router-id <address>', OSPF6, 1, 'single'),
  rule('passive-interface default', OSPF6, 2, 'single'),
  rule('passive-interface <interface>', OSPF6, 2, 'multi', { bothForms: true }),
  rule('auto-cost reference-bandwidth <mbps>', OSPF6, 2, 'single'),
  rule('maximum-paths <paths>', OSPF6, 1, 'single'),
  rule('ipv6 ospf <pid> area <area>', IF, 2, 'single', { group: 'ipv6' }),
  rule('ipv6 ospf cost <cost>', IF, 3, 'single', { group: 'ipv6' }),
  rule('ipv6 ospf priority <priority>', IF, 3, 'single', { group: 'ipv6' }),
  rule('ipv6 ospf hello-interval <seconds>', IF, 3, 'single', { group: 'ipv6' }),
  rule('ipv6 ospf dead-interval <seconds>', IF, 3, 'single', { group: 'ipv6' }),
  rule('ipv6 ospf network <type>', IF, 3, 'single', { group: 'ipv6' }),
  // [S11] IPv6 access lists: the section's entries are sequenced per section, like the IPv4 sections (D12); the
  // interface filter is one stored line per list and direction (the handler replaces the same direction, as
  // `ip access-group`); the vty filter is one slot
  rule('ipv6 access-list <name>', G, 3, 'single', { section: { mode: 'config-ipv6-acl', separator: true }, ...ACL6_SECTION }),
  rule('permit <rest>', ACL6, 1, 'multi', SEQ_SECTION),
  rule('deny <rest>', ACL6, 1, 'multi', SEQ_SECTION),
  rule('remark <rest>', ACL6, 1, 'multi', { freeTextFrom: 1, ...SEQ_SECTION }),
  rule('ipv6 traffic-filter <list> <direction>', IF, 2, 'multi', { group: 'ipv6' }),
  rule('ipv6 access-class <list> <direction>', LINE, 2, 'single', { group: 'ipv6' }),
  // [S12] `ip unreachables` and `no ip unreachables` share one slot, each stored as typed
  rule('ip unreachables', IF, 2, 'single', { group: 'ip', bothForms: true }),
  // [S14] ARP access lists (entries in typed order, first match) and the inspection filter and validation lines; a
  // filter line keeps its VLAN list as typed (the l2 reader lets the last line naming a VLAN win, RC5 (g))
  rule('arp access-list <name>', G, 3, 'single', { section: { mode: 'config-arp-nacl', separator: true }, ...ARP_NACL_SECTION }),
  rule('permit <rest>', ARP_NACL, 1, 'multi'),
  rule('deny <rest>', ARP_NACL, 1, 'multi'),
  rule('ip arp inspection filter <acl> <rest>', G, 5, 'multi', { group: 'ip', renderSlot: 'ip-pre' }),
  rule('ip arp inspection validate <rest>', G, 4, 'single', { group: 'ip', renderSlot: 'ip-pre' }),
  // [S15] IP source guard
  rule('ip verify source <rest>', IF, 3, 'single', { group: 'ip' }),
  // [S16] storm control: one level slot per traffic class (multi-instance), and both actions may be configured
  // (`errdisable recovery cause storm-control` is the P2 rule above)
  rule('storm-control <class> level <rest>', IF, 3, 'single'),
  rule('storm-control action <action>', IF, 2, 'multi'),
  // [C17] the GRE key (`keepalive <s> <n>` is the P1 `keepalive` rule above)
  rule('tunnel key <key>', IF, 2, 'single'),
  // [S29] the files a router's TFTP server offers (one line per file); [S30] the boot images, in typed order, after the
  // hostname as on a real router (`clock timezone` is order 1)
  rule('tftp-server <file>', G, 2, 'single'),
  rule('boot system <rest>', G, 2, 'multi', { renderSlot: 'hostname', order: 0.5 }),
  // [S31] `config-register 0x<hex>` has NO rule (D10): it writes the register at once and is never stored
  // [S33] SNMP v2c: one slot per community and per trap host (multi-instance); location and contact are free text;
  // `snmp-server enable traps <type> …` is one slot per trap type, the bare form its own slot
  rule('snmp-server community <community> <rest>', G, 3, 'single', { secretToken: 2 }),
  rule('snmp-server host <address> traps version 2c <rest>', G, 3, 'single', { secretToken: 6 }),
  rule('snmp-server host <address> version 2c <rest>', G, 3, 'single', { secretToken: 5 }),
  rule('snmp-server host <address> <rest>', G, 3, 'single'),
  rule('snmp-server location <rest>', G, 2, 'single', { freeTextFrom: 2 }),
  rule('snmp-server contact <rest>', G, 2, 'single', { freeTextFrom: 2 }),
  rule('snmp-server enable traps <type> <rest>', G, 4, 'single'),
  rule('snmp-server enable traps', G, 3, 'single'),
  // [C23] SNMPv3: one slot per group and per user; the user's keys are secret from the auth key on
  rule('snmp-server group <group> <rest>', G, 3, 'single'),
  rule('snmp-server user <user> <group> v3', G, 3, 'single'),
  rule('snmp-server user <user> <group> v3 auth <hash> <rest>', G, 3, 'single', { secretToken: 7 }),
  // [S34] SPAN: every source and destination line of a session shares the session's identity (multi-instance), so
  // `no monitor session <n>` removes the whole session
  rule('monitor session <session> <rest>', G, 3, 'multi'),

  // ── generic group folding (any other `ip …` / `ipv6 …` line) ──
  rule('ip <setting> <rest>', ANY, 2, 'multi', { group: 'ip', renderSlot: 'ip-pre' }),
  rule('ipv6 <setting> <rest>', ANY, 2, 'multi', { group: 'ipv6', renderSlot: 'ipv6-pre' }),
]);

/** True when a pattern element names an argument (`<x>`). */
function isArgElement(el: string): boolean {
  return el.length >= 2 && el.startsWith('<') && el.endsWith('>');
}

/**
 * True for a stored-negation rule whose pattern is its identity literals alone (`switchport`): such a rule names
 * exactly that line, never a longer one (ARCHITECTURE-P2 §5 correction: `switchport mode access` is not the bare
 * `switchport` line, so it neither replaces nor cancels it).
 */
function isExactLineRule(r: ConfigLineRule): boolean {
  if (r.storeNegation !== true || r.pattern.length !== r.identity) return false;
  for (const el of r.pattern) if (isArgElement(el)) return false;
  return true;
}

/**
 * Specificity of `rule` for `line`, or -1 when it does not match.
 * A rule matches when the line carries at least `identity` tokens and every literal of the pattern
 * that the line reaches equals its token (`<rest>` swallows the remainder; extra tokens are allowed,
 * except for a stored-negation rule made of its identity literals alone, which matches only its own line).
 * Score = literal prefix length × 1000 + literal count.
 */
export function ruleMatchScore(r: ConfigLineRule, line: readonly string[]): number {
  if (line.length < r.identity) return -1;
  if (line.length > r.pattern.length && isExactLineRule(r)) return -1;
  let prefix = 0;
  let literals = 0;
  let prefixOpen = true;
  for (let i = 0; i < r.pattern.length; i++) {
    const el = r.pattern[i] as string;
    if (el === '<rest>') break;
    if (i >= line.length) {
      if (!isArgElement(el) && i < r.identity) return -1;
      break;
    }
    if (isArgElement(el)) {
      prefixOpen = false;
      continue;
    }
    if (line[i] !== el) return -1;
    literals++;
    if (prefixOpen) prefix++;
  }
  return prefix * 1000 + literals;
}

/** Context key of a context stack for rule lookup: `''` at global level, else the innermost entry's key. */
export function ruleContextKey(context: readonly (readonly string[])[]): string {
  const last = context[context.length - 1];
  if (last?.[0] === 'class' && last[1] === 'class-default' && context[0]?.[2] === 'inspect') return 'class type inspect';
  return last === undefined ? GLOBAL_CONTEXT_KEY : contextKeyOf(last);
}

/**
 * Build a `ConfigRuleSet` over `rules`. `ruleFor` picks the most specific matching rule whose contexts
 * include the context key (or `*`); ties prefer a context-specific rule, then table order.
 */
export function createConfigRuleSet(rules: readonly ConfigLineRule[]): ConfigRuleSet {
  const frozen = Object.freeze(rules.slice());
  return Object.freeze({
    rules: frozen,
    ruleFor(context: readonly (readonly string[])[], line: readonly string[]): ConfigLineRule | undefined {
      if (line.length === 0) return undefined;
      const key = ruleContextKey(context);
      let best: ConfigLineRule | undefined;
      let bestScore = -1;
      let bestSpecific = false;
      for (const r of frozen) {
        const specific = r.contexts.includes(key);
        if (!specific && !r.contexts.includes(ANY_CONTEXT_KEY)) continue;
        const score = ruleMatchScore(r, line);
        if (score < 0) continue;
        if (score > bestScore || (score === bestScore && specific && !bestSpecific)) {
          best = r;
          bestScore = score;
          bestSpecific = specific;
        }
      }
      return best;
    },
  });
}

/** The rule set built from `CONFIG_LINE_RULES`; the default for every ConfigAst and text walker. */
export const DEFAULT_CONFIG_RULES: ConfigRuleSet = createConfigRuleSet(CONFIG_LINE_RULES);

// ── P3: sequencing (D12) and the scheduler lines ([S20]/[S21]) ────────────────────────────────────────────────────

/** @since P3 (D12) Step between two sequence numbers: a new entry gets the list's highest number + 10 (10 when empty). */
export const CONFIG_SEQ_STEP = 10;
/** @since P3 (D12) Highest sequence number an entry may carry (a positive 32-bit signed integer). */
export const CONFIG_SEQ_MAX = 2_147_483_647;

/** Context keys whose entries are sequenced per section, per rule set (built on first use). */
const SECTION_SEQUENCED_KEYS = new WeakMap<ConfigRuleSet, ReadonlySet<string>>();

function sectionSequencedKeys(rules: ConfigRuleSet): ReadonlySet<string> {
  let keys = SECTION_SEQUENCED_KEYS.get(rules);
  if (keys === undefined) {
    const set = new Set<string>();
    for (const r of rules.rules) if (r.sequenced?.list === 'section') for (const c of r.contexts) set.add(c);
    keys = set;
    SECTION_SEQUENCED_KEYS.set(rules, keys);
  }
  return keys;
}

/**
 * @since P3 (D12) True when lines typed in `context` are entries of a sequenced list section (`ip access-list
 * standard|extended <name>`): there a leading number is the entry's sequence number (`15 permit …`) and a lone number
 * names an entry (`no 20`).
 */
export function isSequencedSectionContext(context: readonly (readonly string[])[], rules: ConfigRuleSet = DEFAULT_CONFIG_RULES): boolean {
  return context.length > 0 && sectionSequencedKeys(rules).has(ruleContextKey(context));
}

/**
 * @since P3 (D12) The list a sequenced line belongs to: the section's name (the last token of the innermost context
 * entry) for a section entry, the rule's `{token}` for a global line (`access-list 10 …` → '10'). A numbered section
 * and the global lines of its number are one list. Undefined for a line whose rule is not sequenced.
 */
export function sequencedListOf(
  context: readonly (readonly string[])[],
  line: readonly string[],
  rules: ConfigRuleSet = DEFAULT_CONFIG_RULES,
): string | undefined {
  const seq = rules.ruleFor(context, line)?.sequenced;
  if (seq === undefined) return undefined;
  if (seq.list === 'section') {
    const entry = context[context.length - 1];
    return entry === undefined ? undefined : sequencedSectionListOf(context);
  }
  const name = line[seq.list.token];
  return name === undefined ? undefined : JSON.stringify(['ip', name]);
}

/** Family-qualified list identity; IPv4 numbered sections and global entries still share their namespace. */
export function sequencedSectionListOf(context: readonly (readonly string[])[]): string | undefined {
  const entry = context.at(-1);
  const name = entry?.at(-1);
  return name === undefined ? undefined : JSON.stringify([entry?.[0] === 'ipv6' ? 'ipv6' : 'ip', name]);
}

/**
 * @since P3 [S20]/[S21] (§5 "The approved items' rules") The interface lines whose change the link model must see on a
 * PHYSICAL port besides `PHY_CONFIG_KEYS` (device/device.ts): the output policy (`service-policy output …`, a
 * per-direction slot, so only this direction) and interface WFQ (`fair-queue`). The device applies it to physical ports
 * only, as it does for `PHY_CONFIG_KEYS`; no P1/P2 line matches, and the MUST plan never calls it.
 */
export const SCHEDULER_PHY_LINES: readonly (readonly string[])[] = Object.freeze([
  Object.freeze(['service-policy', 'output']),
  Object.freeze(['fair-queue']),
]);

/** @since P3 [S20]/[S21] True when `line` (without `no`) starts with one of `SCHEDULER_PHY_LINES`. */
export function isSchedulerPhyLine(line: readonly string[]): boolean {
  return SCHEDULER_PHY_LINES.some((p) => p.length <= line.length && p.every((t, i) => line[i] === t));
}

/** Group keys (`ip`, `ipv6`) declared by a rule set, in first-declaration order. */
export function groupKeysOf(rules: ConfigRuleSet): ReadonlySet<string> {
  const keys = new Set<string>();
  for (const r of rules.rules) if (r.group !== undefined && r.section === undefined) keys.add(r.group);
  return keys;
}

/** Identity token count of `line` under `rule` (1 for rule-less lines), never more than the line length. */
export function ruleIdentity(r: ConfigLineRule | undefined, line: readonly string[]): number {
  const n = r === undefined ? 1 : r.identity;
  return Math.max(1, Math.min(n, line.length));
}

/** True when `line` is the identity-only form of a stored-negation rule (the default state: `switchport`, `keepalive`). */
export function isNegationDefaultLine(r: ConfigLineRule | undefined, line: readonly string[]): boolean {
  return r?.storeNegation === true && r.section === undefined && line.length === r.identity;
}

/** Strip `^C…^C` or single-character delimiters around banner text. */
export function stripBannerDelimiters(text: string): string {
  if (text.length >= 4 && text.startsWith('^C') && text.endsWith('^C')) return text.slice(2, -2);
  if (text.length >= 2) {
    const d = text[0] as string;
    if (!/[A-Za-z0-9\s]/.test(d) && text.endsWith(d)) return text.slice(1, -1);
  }
  return text;
}

/**
 * Canonical token form of a line: the free-text tail of the matching rule is folded into one token
 * (joined with single spaces), and banner text loses its delimiters. Equality and no-op checks
 * therefore do not depend on how a caller tokenized free text.
 */
export function normalizeConfigLine(
  context: readonly (readonly string[])[],
  line: readonly string[],
  rules: ConfigRuleSet = DEFAULT_CONFIG_RULES,
): string[] {
  const r = rules.ruleFor(context, line);
  const from = r?.freeTextFrom;
  if (from === undefined || line.length <= from) return line.slice();
  const out = [...line.slice(0, from), line.slice(from).join(' ')];
  if (out[0] === 'banner') out[out.length - 1] = stripBannerDelimiters(out[out.length - 1] as string);
  return out;
}

/**
 * VLAN ids named by a stored VLAN list (`10,20,30-35`), ascending and without duplicates; null when the text is not a
 * list of whole numbers and ascending ranges within `CONFIG_VLAN_MIN`–`CONFIG_VLAN_MAX`.
 */
function vlanIdsOf(text: string): number[] | null {
  if (text.length === 0) return null;
  const seen = new Set<number>();
  for (const part of text.split(',')) {
    const m = /^(\d{1,4})(?:-(\d{1,4}))?$/.exec(part);
    if (m === null) return null;
    const lo = Number(m[1]);
    const hi = m[2] === undefined ? lo : Number(m[2]);
    if (lo < CONFIG_VLAN_MIN || hi > CONFIG_VLAN_MAX || hi < lo) return null;
    for (let v = lo; v <= hi; v++) seen.add(v);
  }
  return [...seen].sort((a, b) => a - b);
}

/**
 * @since P2 (§5) The stored form of a line whose rule carries `<vlan-list>`: one line per VLAN of the list, in
 * ascending order, the list token replaced by the VLAN number (`vlan 10,20` → `vlan 10`, `vlan 20`;
 * `spanning-tree vlan 1,10 priority 4096` → one line per VLAN). A line whose rule has no such element, that stops
 * before it, or whose token is not a VLAN list of 1-4094 is returned as the only line (a copy). `line` is normalized.
 */
export function expandVlanListLine(
  context: readonly (readonly string[])[],
  line: readonly string[],
  rules: ConfigRuleSet = DEFAULT_CONFIG_RULES,
): string[][] {
  const r = rules.ruleFor(context, line);
  const at = r === undefined ? -1 : r.pattern.indexOf(VLAN_LIST_ELEMENT);
  if (at === -1 || at >= line.length) return [line.slice()];
  const ids = vlanIdsOf(line[at] as string);
  if (ids === null) return [line.slice()];
  return ids.map((v) => {
    const out = line.slice();
    out[at] = String(v);
    return out;
  });
}

/**
 * @since P2 (§5) Every stored context a typed context stands for: a section entry whose rule carries `<vlan-list>`
 * (`vlan 10,20`) stands for one section per VLAN, so `name SALES` typed under it applies to each. A context without
 * such an entry is returned as the only context (a copy).
 */
export function expandVlanListContext(
  context: readonly (readonly string[])[],
  rules: ConfigRuleSet = DEFAULT_CONFIG_RULES,
): string[][][] {
  let out: string[][][] = [[]];
  for (let i = 0; i < context.length; i++) {
    const entry = context[i] as readonly string[];
    const outer = context.slice(0, i);
    const r = rules.ruleFor(outer, entry);
    const entries = r?.section !== undefined ? expandVlanListLine(outer, entry, rules) : [entry.slice()];
    const next: string[][][] = [];
    for (const prefix of out) for (const e of entries) next.push([...prefix.map((p) => p.slice()), e.slice()]);
    out = next;
  }
  return out;
}

/** Render slot of a top-level line (rule slot, else `tail`). */
export function renderSlotOf(r: ConfigLineRule | undefined): ConfigRenderSlot {
  return r?.renderSlot ?? 'tail';
}

/**
 * Copy of `line` with its secret value replaced by `CONFIG_SECRET_MASK` (every token from the rule's
 * `secretToken` on). Lines without a secret token are returned unchanged (as a copy).
 */
export function maskSecretTokens(
  context: readonly (readonly string[])[],
  line: readonly string[],
  rules: ConfigRuleSet = DEFAULT_CONFIG_RULES,
): string[] {
  const r = rules.ruleFor(context, line);
  const idx = r?.secretToken;
  if (idx === undefined || line.length <= idx) return line.slice();
  return [...line.slice(0, idx), CONFIG_SECRET_MASK];
}
