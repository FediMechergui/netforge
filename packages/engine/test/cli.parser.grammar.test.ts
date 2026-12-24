/**
 * cli/grammar — the command table assembled from its fragments: handler ids, coverage of the whole ARCHITECTURE
 * "P0 CLI surface", structural sanity of every spec, capability/grammar/port scoping of the P0 entries
 * (ARCHITECTURE-P1 §9.2: kinds arrays became grammars/requires/portRequires) and the original-wording rule
 * (spec §1.6, §7.2).
 */
import { describe, expect, it } from 'vitest';
import { BRIDGING_CAPABILITIES, HARDWARE_MESSAGES, L3_ROLES } from '../src/contracts/catalog.js';
import { CLI_MESSAGES, type CliMode, type PrivilegeLevel } from '../src/contracts/cli.js';
import {
  DEBUG_CATEGORIES,
  DEBUG_CATEGORY_DEFS,
  GRAMMAR,
  GRAMMAR_FRAGMENTS,
  HANDLERS,
  LITERAL_HELP,
  PSEUDO_HELP,
} from '../src/cli/grammar.js';
import { isArgToken, matchCommand, type MatchContext } from '../src/cli/parser.js';
import { specModeAllows } from '../src/cli/modes.js';
import { findBannedWords } from '../src/device/catalog/validate.js';
import { NFOS_NAME } from '../src/cli/handlers/show.js';
import * as msgConfigGlobal from '../src/cli/grammar/config-global.js';
import * as msgSerialGrammar from '../src/cli/grammar/serial.js';
import * as msgWirelessGrammar from '../src/cli/grammar/wireless.js';
import * as msgCommon from '../src/cli/handlers/common.js';
import * as msgConfig from '../src/cli/handlers/config.js';
import * as msgExec from '../src/cli/handlers/exec.js';
import * as msgHost from '../src/cli/handlers/host.js';
import * as msgSerial from '../src/cli/handlers/serial.js';
import * as msgShow from '../src/cli/handlers/show.js';
import * as msgWireless from '../src/cli/handlers/wireless.js';
import * as msgParser from '../src/cli/parser.js';
import * as msgRuntime from '../src/cli/runtime.js';
import { cliProfile, DEFAULT_IFACE, modelPortView, type P0CliKind } from './cli.parser.fixture.js';

const MSG_MODULES: readonly Record<string, unknown>[] = [
  msgConfigGlobal, msgSerialGrammar, msgWirelessGrammar, msgCommon, msgConfig, msgExec, msgHost, msgSerial, msgShow,
  msgWireless, msgParser, msgRuntime,
];

/**
 * Every handler id: the P0 ids plus the P0.5 fragments (serial, switchport, wireless, modules, host shell, show), the
 * P1 fragments and, since the W4 fold (ARCHITECTURE-P2 §9.2 item 18), the P2 fragments.
 */
const EXPECTED_IDS = [
  'exec.enable', 'exec.disable', 'exec.exit', 'exec.logout', 'exec.end', 'exec.configure', 'exec.ping', 'exec.traceroute',
  'exec.copy-run-start', 'exec.write', 'exec.erase-startup', 'exec.reload', 'exec.clear-arp', 'exec.clear-mac', 'exec.debug',
  'exec.undebug-all', 'exec.do', 'show.ip-int-brief', 'show.interfaces', 'show.arp', 'show.ip-arp', 'show.mac', 'show.ip-route',
  'show.version', 'show.running', 'show.startup', 'show.history', 'config.hostname', 'config.interface', 'config.ip-route',
  'config.banner', 'config.enable-secret', 'if.ip-address', 'if.shutdown', 'if.description', 'if.duplex', 'if.speed',
  'if.mac-address', 'pc.ip-address', 'pc.ipconfig', 'pc.arp',
  // P0.5
  'show.interfaces-status', 'config.default-gateway', 'if.switchport', 'if.clock-rate', 'if.encapsulation', 'if.bandwidth',
  'if.keepalive', 'show.controllers', 'if.ssid', 'if.security', 'if.passphrase', 'if.band', 'if.channel', 'if.channel-width',
  'if.tx-power', 'if.peer-key', 'if.beacons', 'show.wireless', 'show.inventory', 'host.wifi-list', 'host.wifi-connect',
  'host.wifi-disconnect', 'host.adapter',
  // P1 W5 (ARCHITECTURE-P1 §8.2): the IPv6, DHCP, DNS, service, transport, line-auth and host shell fragments
  'if.ipv6-enable', 'if.ipv6-address', 'if.ipv6-autoconfig', 'if.ipv6-nd-suppress-ra', 'config.ipv6-unicast-routing',
  'config.ipv6-route', 'show.ipv6-int-brief', 'show.ipv6-interface', 'show.ipv6-route', 'show.ipv6-neighbors', 'exec.ping6',
  'if.ip-address-dhcp', 'if.ip-helper-address', 'config.ip-dhcp-excluded', 'config.ip-dhcp-pool', 'dhcp.network',
  'dhcp.default-router', 'dhcp.dns-server', 'dhcp.domain-name', 'dhcp.lease', 'show.ip-dhcp-binding', 'show.ip-dhcp-pool',
  'config.ip-name-server', 'config.ip-domain-name', 'config.ip-domain-lookup', 'config.ip-host', 'config.ip-dns-server',
  'config.ip-dns-record', 'show.hosts', 'exec.nslookup', 'exec.ping-name',
  'config.ip-http-server', 'config.ip-http-page', 'host.service', 'show.sockets',
  'config.enable-password', 'config.service-password-encryption', 'config.username', 'config.line', 'line.password',
  'line.login', 'line.exec-timeout',
  'host.ip-address-dhcp', 'host.ip-dns', 'host.ipv6-address', 'host.ipv6-autoconfig', 'host.ipv6config',
  // ARCHITECTURE-P2 §5.5 host-shell expansions: `ipv6 address dhcp [<adapter>]` and [S4] `voice vlan <v>`
  'host.ipv6-address-dhcp', 'host.voice-vlan',
  // ARCHITECTURE-P2 §9.2 W4 item 18: the P2 fragments, folded in by the W4 catalog flip (P2_HANDLERS order).
  // W2 cli: VLANs, the P2 switchport lines, subinterfaces and ranges, routing
  'config.vlan', 'vlan.name', 'show.vlan',
  'if.switchport-mode', 'if.switchport-access-vlan', 'if.switchport-trunk-native', 'if.switchport-trunk-allowed',
  'if.switchport-nonegotiate', 'if.switchport-voice-vlan', 'show.interfaces-trunk', 'show.interfaces-switchport',
  'config.subinterface', 'config.interface-range', 'if.encapsulation-dot1q',
  'config.ip-routing', 'if.ip-proxy-arp',
  // W3 cli: spanning tree (and DTP), EtherChannel, port security, err-disable recovery, NAT, access lists, DHCPv6, [S2] HSRP
  'config.spanning-tree-mode', 'config.spanning-tree-extend', 'config.spanning-tree-vlan-priority',
  'config.spanning-tree-vlan-root', 'config.spanning-tree-vlan', 'config.spanning-tree-portfast-default',
  'config.spanning-tree-portfast-bpduguard-default', 'if.spanning-tree-portfast', 'if.spanning-tree-bpduguard',
  'if.spanning-tree-guard', 'if.spanning-tree-cost', 'if.spanning-tree-port-priority', 'if.spanning-tree-vlan-cost',
  'if.spanning-tree-vlan-port-priority', 'show.spanning-tree', 'show.dtp-interface', 'exec.clear-spanning-tree-detected',
  'if.channel-group', 'config.port-channel-load-balance', 'show.etherchannel-summary', 'show.etherchannel-port-channel',
  'show.lacp-neighbor',
  'if.switchport-port-security', 'if.switchport-port-security-maximum', 'if.switchport-port-security-violation',
  'if.switchport-port-security-mac-address', 'if.switchport-port-security-sticky', 'show.port-security',
  'config.errdisable-recovery-cause', 'config.errdisable-recovery-interval', 'show.errdisable-recovery',
  'if.ip-nat', 'config.ip-nat-pool', 'config.ip-nat-inside-source-list', 'config.ip-nat-inside-source-static',
  'config.ip-nat-inside-source-static-port', 'config.ip-nat-translation-timeout', 'show.ip-nat-translations',
  'show.ip-nat-statistics', 'exec.clear-ip-nat-translation',
  'config.access-list', 'config.ip-access-list-standard', 'nacl.entry', 'show.access-lists',
  'config.ipv6-dhcp-pool', 'dhcpv6.address-prefix', 'dhcpv6.dns-server', 'dhcpv6.domain-name', 'if.ipv6-dhcp-server',
  'if.ipv6-nd-managed-config-flag', 'if.ipv6-nd-other-config-flag', 'if.ipv6-address-dhcp', 'show.ipv6-dhcp-pool',
  'show.ipv6-dhcp-binding', 'show.ipv6-dhcp-interface',
  'if.standby-version', 'if.standby-ip', 'if.standby-priority', 'if.standby-preempt', 'if.standby-timers', 'show.standby',
  // W5 cli: the wireless controller (controller interfaces, WLANs) and the lightweight access point lines
  'config.wlc-interface', 'wlc-if.vlan', 'wlc-if.address', 'wlc-if.gateway', 'wlc-if.dhcp-server',
  'config.wlan', 'wlan.security', 'wlan.passphrase', 'wlan.interface', 'wlan.radio', 'wlan.local-switching', 'wlan.shutdown',
  'config.capwap-enable', 'config.capwap-controller', 'show.capwap',
  // ARCHITECTURE-P3 §9.2 W2 item 21b: W2 cli part 1, the MUST fragments (OSPF, ACLs, hardening, QoS, discovery, time,
  // the device API and the host shell's REST and flow jobs, SSH)
  'config.router-ospf', 'ospf.router-id', 'ospf.network', 'ospf.passive-interface', 'ospf.auto-cost',
  'ospf.default-information', 'ospf.maximum-paths', 'if.ip-ospf', 'show.ip-ospf', 'show.ip-ospf-neighbor',
  'show.ip-ospf-interface', 'exec.clear-ip-ospf-process', 'config.access-list-entry', 'config.access-list-remark',
  'config.ip-access-list-extended', 'nacl.entry-p3', 'nacl.remark', 'nacl.seq', 'config.ip-access-list-resequence',
  'if.ip-access-group', 'exec.clear-access-list-counters', 'show.ip-interface', 'config.ip-dhcp-snooping',
  'config.ip-source-binding', 'config.ip-arp-inspection', 'if.ip-dhcp-snooping', 'if.ip-arp-inspection',
  'config.class-map', 'cmap.match', 'config.policy-map', 'pmap.class', 'pmap-c.set', 'if.service-policy',
  'show.class-map', 'show.policy-map', 'show.policy-map-interface', 'host.flow-start', 'host.flow-voice',
  'host.flow-stop', 'host.flow-show', 'config.cdp', 'if.cdp-enable', 'config.lldp', 'if.lldp',
  'config.clock-timezone', 'config.ntp-server', 'config.ntp-master', 'config.ntp-auth', 'config.ntp-source', 'exec.clock-set',
  'show.clock', 'host.service-ntp', 'config.ip-http-secure-server', 'config.ip-http-authentication',
  'config.restconf', 'host.rest', 'config.crypto-key-generate', 'config.crypto-key-zeroize', 'config.ip-ssh',
  'config.username-privilege', 'line.transport-input', 'line.access-class',
  // and the approved items' fragments ([C1] EIGRP, [S18]/[S19] WAN, [C13] crypto, [S20]/[S21] queueing, [S24]/[S25]
  // logging, [S13] remote sessions, [S32] the dev-host shell)
  'config.router-eigrp', 'eigrp.network', 'eigrp.router-id', 'eigrp.passive-interface',
  'eigrp.passive-interface-default', 'eigrp.metric-weights', 'eigrp.maximum-paths', 'eigrp.auto-summary', 'if.delay',
  'if.ip-hello-interval-eigrp', 'if.ip-hold-time-eigrp', 'if.tunnel-source', 'if.tunnel-destination',
  'if.tunnel-mode', 'if.tunnel-protection', 'if.ip-mtu', 'if.ip-tcp-adjust-mss', 'if.ppp-authentication',
  'if.ppp-pap-sent-username', 'if.peer-neighbor-route', 'config.username-password', 'config.crypto-ikev2-keyring',
  'keyring.peer', 'keyring-peer.address', 'keyring-peer.pre-shared-key', 'config.crypto-ikev2-profile',
  'ikev2-profile.match-identity', 'ikev2-profile.authentication', 'ikev2-profile.keyring',
  'config.crypto-ipsec-profile', 'ipsec-profile.set-ikev2-profile', 'pmap-c.priority', 'pmap-c.bandwidth',
  'pmap-c.queue-limit', 'pmap-c.fair-queue', 'pmap-c.police', 'pmap-c.shape', 'if.fair-queue',
  'config.logging-buffered', 'config.logging-console', 'config.logging-monitor', 'config.logging-host',
  'config.logging-trap', 'config.logging-source-interface', 'config.logging-facility', 'config.service-timestamps',
  'exec.terminal-monitor', 'host.service-syslog', 'exec.telnet', 'exec.ssh', 'host.python', 'host.playbook', 'host.type', 'host.del',
  'host.dir',
  // ARCHITECTURE-P3 §9.2 W3 item 30e: W3 cli part 2, the 20 cli-a ids (the MUST shows and clears) and the 12 cli-b ids
  // (the approved items' shows and clears), and ruling R39's `clear cdp counters` (the W3 fix step)
  'show.ip-ospf-database', 'show.ip-protocols', 'show.ip-dhcp-snooping', 'show.ip-arp-inspection', 'show.cdp',
  'show.cdp-neighbors', 'show.cdp-entry', 'show.cdp-interface', 'show.cdp-traffic', 'exec.clear-cdp-table',
  'show.lldp', 'show.lldp-neighbors', 'show.lldp-entry', 'show.lldp-interface', 'show.lldp-traffic',
  'exec.clear-lldp-table', 'show.ntp-associations', 'show.ntp-auth', 'show.ntp-status', 'show.restconf', 'show.ip-ssh',
  'show.ip-eigrp-neighbors', 'show.ip-eigrp-topology', 'show.ip-eigrp-interfaces', 'exec.clear-ip-eigrp-neighbors',
  'show.interfaces-tunnel', 'show.ppp-interface', 'show.crypto-ikev2-sa', 'show.crypto-ipsec-sa', 'show.logging',
  'exec.clear-logging', 'show.users', 'show.ssh', 'exec.clear-cdp-counters',
  // P3c W3a integration: routing, ACLs, access-layer hardening, management and recovery.
  'exec.ping-options', 'if.tunnel-key', 'if.tunnel-keepalive', 'if.ip-unreachables',
  'ospf.area-authentication', 'ospf.if-authentication', 'show.ip-ospf-border-routers',
  'ospf6.router', 'ospf6.router-id', 'ospf6.passive', 'ospf6.auto-cost', 'ospf6.paths', 'ospf6.iface',
  'show.ipv6-ospf', 'show.ipv6-ospf-neighbor', 'show.ipv6-ospf-interface', 'show.ipv6-ospf-database',
  'show.ipv6-protocols', 'exec.clear-ipv6-ospf-process',
  'acl6.section', 'acl6.entry', 'acl6.remark', 'acl6.sequence', 'acl6.apply', 'acl6.show', 'acl6.clear',
  'hardening.source', 'hardening.storm', 'hardening.arp-section', 'hardening.arp-entry',
  'hardening.arp-filter', 'hardening.arp-validate', 'hardening.show-source', 'hardening.show-storm', 'hardening.show-arp',
  'diagnostics.packet-trace',
  'files.archive', 'files.copy', 'files.dir', 'files.delete', 'files.systems', 'files.config', 'files.verify', 'files.register', 'files.boot', 'files.service',
  'snmp.config', 'snmp.show', 'snmp.manager', 'monitor.configure', 'monitor.show',
  'config.ip-fragmentation', 'config.ip-fragment-overlap', 'config.ipv6-reassembly', 'show.ip-reassembly', 'show.ipv6-reassembly',
  'guard6.policy', 'guard6.setting', 'guard6.attach', 'guard6.show',
  'nd-inspection.policy', 'nd-inspection.setting', 'nd-inspection.attach', 'nd-inspection.binding', 'nd-inspection.show',
  'zone.define', 'zone.describe', 'zone.member', 'zone.pair', 'zone.class', 'zone.match', 'zone.policy', 'zone.rule',
  'zone.sensor', 'zone.app-profile', 'zone.app-rule', 'zone.app-apply', 'zone.app-show', 'zone.action', 'zone.apply', 'zone.show',
  'pvlan.role', 'pvlan.association', 'pvlan.port', 'pvlan.map', 'pvlan.trunk', 'pvlan.show',
  'acl-dynamic.reflexive-timeout', 'acl-dynamic.time-range', 'acl-dynamic.time-setting', 'acl-dynamic.time-show',
  'config.ip-sla', 'config.ip-sla-schedule', 'ip-sla.echo', 'ip-sla.number', 'config.track-sla', 'track.delay',
  'config.route-map', 'route-map.match', 'route-map.next-hop', 'if.ip-policy', 'show.ip-sla', 'show.route-map', 'show.ip-policy', 'show.ip-policy-test',
  'config.track-object', 'if.standby-track', 'show.track',
  'eigrp.stub', 'eigrp.variance', 'eigrp.offsetList', 'if.ip-summary-address-eigrp',
  'ospf.area-nssa', 'ospf.redistribute-static',
  'ospf.area-range', 'ospf.area-stub', 'ospf.area-filter', 'config.ip-prefix-list', 'show.ip-prefix-list',
  'config.key-chain', 'key-chain.key', 'key-chain.value', 'show.key-chain',
  'ipfix.attach', 'ipfix.collector', 'ipfix.exporter', 'ipfix.monitor', 'ipfix.show-collector', 'ipfix.show-exporter',
  'vlan.remote-span',
  'aaa.accounting', 'aaa.methods', 'aaa.new-model', 'aaa.radius-peer', 'aaa.show', 'aaa.timeout',
  'dot1x.system', 'dot1x.method', 'dot1x.port-control', 'dot1x.guest-vlan', 'dot1x.reauth', 'dot1x.show',
  'dot1x.user', 'dot1x.login', 'dot1x.logoff', 'dot1x.posture',
  'ftp.service', 'ftp.account', 'ftp.transfer',
  'pppoe.pool', 'pppoe.peer', 'pppoe.service', 'pppoe.bind', 'pppoe.client', 'pppoe.dialer', 'pppoe.address', 'pppoe.show', 'pppoe.reset',
  'vpn.identity', 'vpn.trust', 'vpn.user', 'vpn.route', 'vpn.publish', 'vpn.state', 'vpn.command', 'vpn.status',
  'config.control-plane', 'control-plane.input', 'show.policy-map-control-plane', 'login.block-for', 'login.quiet-mode', 'show.login',
];

/** Test label of a context (the device kind is no longer part of MatchContext: scope is grammar and capabilities). */
const KIND_OF = new WeakMap<MatchContext, P0CliKind>();

/** Session context of a P0 device: grammar and capabilities derived from its model; config-if selects its first data port. */
function ctx(mode: CliMode, kind: P0CliKind, privilege: PrivilegeLevel): MatchContext {
  const c: MatchContext = {
    mode,
    privilege,
    ...cliProfile(kind),
    resolveInterface: (n) => (n.toLowerCase() === 'g0/0' ? 'GigabitEthernet0/0' : undefined),
  };
  if (mode === 'config-if') c.iface = modelPortView(kind, DEFAULT_IFACE[kind]);
  KIND_OF.set(c, kind);
  return c;
}

describe('HANDLERS', () => {
  it('contains exactly the union of the fragment handler ids', () => {
    expect([...Object.values(HANDLERS)].sort()).toEqual([...EXPECTED_IDS].sort());
  });

  it('every grammar entry uses a known handler id and every id is used', () => {
    const ids = new Set<string>(Object.values(HANDLERS));
    const used = new Set<string>();
    for (const s of GRAMMAR) {
      expect(ids.has(s.handler), s.path.join(' ')).toBe(true);
      used.add(s.handler);
    }
    for (const id of ids) expect(used.has(id), id).toBe(true);
  });

  it('GRAMMAR is the concatenation of the fragments in order', () => {
    expect(GRAMMAR).toEqual(Object.values(GRAMMAR_FRAGMENTS).flat());
    expect(Object.keys(GRAMMAR_FRAGMENTS)).toEqual([
      'core-exec', 'show', 'config-global', 'config-if', 'svi', 'switchport', 'serial', 'wireless', 'modules',
      'ipv6', 'dhcp', 'dns', 'services', 'transport', 'traceroute', 'line-auth', 'host-shell',
      // ARCHITECTURE-P2 §9.2 W4 item 18: the P2 fragments, folded in after the P1 ones; W5 cli folds `wlc` in the same way
      'vlan', 'switchport-p2', 'subif', 'routing',
      'spanning-tree', 'etherchannel', 'port-security', 'errdisable', 'nat', 'acl', 'dhcpv6', 'hsrp',
      'wlc',
      // ARCHITECTURE-P3 §9.2 W2 item 21b: the P3 fragments (the MUST ones of W2 cli part 1, then the approved items')
      'ospf', 'acl-p3', 'hardening', 'qos', 'discovery', 'time', 'api', 'ssh',
      'eigrp', 'wan', 'crypto', 'qos-queueing', 'logging', 'remote', 'devhost',
      // ARCHITECTURE-P3C §7 W0: one empty fragment per W3a builder area
      'ospf6', 'acl6', 'hardening-p3c', 'files', 'snmp', 'monitor', 'ip-fragments', 'ipv6-guard', 'nd-inspection', 'zones', 'private-vlan', 'acl-dynamic', 'telemetry', 'aaa', 'control-plane', 'rspan', 'ftp', 'pppoe', 'vpn', 'path-control',
    ]);
  });
});

describe('spec structure', () => {
  it('every <arg> in a path has an ArgSpec with help, and every ArgSpec is referenced', () => {
    /** ARCHITECTURE-P3 §9.2 W2 item 21b: the handler and mode of every spec whose path begins with an argument. */
    const leading = new Set<string>();
    for (const s of GRAMMAR) {
      const named = new Set<string>();
      for (const el of s.path) {
        if (!isArgToken(el)) {
          expect(el, s.path.join(' ')).toMatch(/^(?:[a-z0-9|-]+|flash:|\/md5|noAuthNoPriv|authNoPriv|authPriv|-A|-X)$/);
          continue;
        }
        const name = el.slice(1, -1);
        named.add(name);
        const a = s.args?.[name];
        expect(a, `${s.path.join(' ')} <${name}>`).toBeDefined();
        expect(a!.help.length).toBeGreaterThan(0);
        if (a!.type === 'choice') expect(a!.choices!.length).toBeGreaterThan(0);
      }
      for (const k of Object.keys(s.args ?? {})) expect(named.has(k), `${s.path.join(' ')} unused arg ${k}`).toBe(true);
      expect(s.help.length, s.path.join(' ')).toBeGreaterThan(0);
      expect(s.objectives?.length ?? 0, s.path.join(' ')).toBeGreaterThan(0);
      expect(s.path.length).toBeGreaterThan(0);
      // ARCHITECTURE-P3 §9.2 W2 item 21b (§5.2): a path begins with a keyword, except exactly the sequenced lines of a
      // named ACL (`[<seq>] permit|deny …` and `<seq>` alone), whose first element is the entry's sequence number
      if (isArgToken(s.path[0]!)) {
        expect(s.path[0], s.path.join(' ')).toBe('<seq>');
        expect(s.args?.seq, s.path.join(' ')).toEqual({ type: 'int', help: 'Sequence number of the entry (its place in the list)', min: 1, max: 2147483647 });
        leading.add(`${s.handler} ${String(s.mode)}`);
      }
    }
    expect([...leading].sort()).toEqual([
      `${HANDLERS.acl6Entry} config-ipv6-acl`,
      `${HANDLERS.acl6Remark} config-ipv6-acl`,
      `${HANDLERS.acl6Sequence} config-ipv6-acl`,
      `${HANDLERS.naclEntryP3} config-ext-nacl`,
      `${HANDLERS.naclEntryP3} config-std-nacl`,
      `${HANDLERS.naclSeq} config-ext-nacl`,
      `${HANDLERS.naclSeq} config-std-nacl`,
    ]);
  });

  it('host-shell commands are user-exec at privilege 15; other user-exec commands privilege 1; the rest privilege 15', () => {
    for (const s of GRAMMAR) {
      const hostOnly = s.grammars !== undefined && s.grammars.length === 1 && s.grammars[0] === 'host';
      if (hostOnly) {
        expect(s.privilege, s.path.join(' ')).toBe(15);
        expect(s.mode, s.path.join(' ')).toBe('user-exec');
      } else if (specModeAllows(s.mode, 'user-exec')) {
        expect(s.privilege, s.path.join(' ')).toBe(1);
      } else {
        expect(s.privilege, s.path.join(' ')).toBe(15);
      }
    }
  });

  it('debug categories come from the registry: the P0 five first, each with a literal path, fixedArgs and allowNo', () => {
    expect(DEBUG_CATEGORIES).toEqual(DEBUG_CATEGORY_DEFS.map((d) => d.category));
    expect(DEBUG_CATEGORIES.slice(0, 5)).toEqual(['arp', 'ip icmp', 'ip packet', 'ip routing', 'ethernet switching']);
    for (const cat of ['wireless', 'serial', 'segment']) expect(DEBUG_CATEGORIES, cat).toContain(cat);
    for (const cat of ['ipv6 nd', 'dhcp', 'dns', 'udp', 'tcp', 'traceroute']) expect(DEBUG_CATEGORIES, cat).toContain(cat);
    for (const def of DEBUG_CATEGORY_DEFS) {
      const s = GRAMMAR.find((g) => g.handler === HANDLERS.execDebug && g.fixedArgs?.category === def.category);
      expect(s, def.category).toBeDefined();
      expect(s!.path).toEqual(['debug', ...def.category.split(' ')]);
      expect(s!.allowNo).toBe(true);
      expect(s!.requiresAny).toEqual(def.requiresAny);
    }
  });

  it('show commands are filterable', () => {
    for (const s of GRAMMAR.filter((g) => g.path[0] === 'show')) expect(s.filterable, s.path.join(' ')).toBe(true);
  });

  it('no spec is scoped by device kind any more', () => {
    for (const s of GRAMMAR) expect('kinds' in s, s.path.join(' ')).toBe(false);
  });

  it('scoping is grammar, capability and port-role data as the brief requires', () => {
    const find = (h: string) => GRAMMAR.filter((g) => g.handler === h);
    expect(find(HANDLERS.showMac)[0]!.requiresAny).toEqual(BRIDGING_CAPABILITIES);
    expect(find(HANDLERS.execClearMac)[0]!.requiresAny).toEqual(BRIDGING_CAPABILITIES);
    expect(find(HANDLERS.showIpRoute)[0]!.requiresAny).toEqual(['routing']);
    expect(find(HANDLERS.configIpRoute)[0]!.requiresAny).toEqual(['routing']);
    // §9.2 (P1): `ip address` dropped `requiresAny: ['routing']`; the port role decides now, so a Vlan interface
    // on an L2 switch takes an address and a switched port is told to leave switching first.
    const ip = find(HANDLERS.ifIpAddress)[0]!;
    expect(ip.requiresAny).toBeUndefined();
    expect(ip.portRequires).toEqual({ roles: L3_ROLES, mismatch: CLI_MESSAGES.switchedPort });
    for (const h of [HANDLERS.ifIpv6Address, HANDLERS.ifIpAddressDhcp]) {
      expect(find(h)[0]!.portRequires, h).toEqual({ roles: L3_ROLES, mismatch: CLI_MESSAGES.switchedPort });
    }
    expect(find(HANDLERS.showSockets).map((s) => s.grammars)).toEqual([['host'], ['nfos']]);
    for (const h of [HANDLERS.pcIpAddress, HANDLERS.pcIpconfig, HANDLERS.pcArp]) expect(find(h)[0]!.grammars).toEqual(['host']);
    for (const h of [HANDLERS.execEnable, HANDLERS.execConfigure, HANDLERS.execLogout]) expect(find(h)[0]!.grammars).toEqual(['nfos']);
    for (const h of [HANDLERS.execExit, HANDLERS.execLogout, HANDLERS.execEnable, HANDLERS.execDisable]) {
      expect(find(h)[0]!.sessionEffect, h).toBeDefined();
    }
  });
});

describe('original wording', () => {
  const clean = (t: string, where: string) => expect(findBannedWords(t), where).toEqual([]);
  /** Every string leaf of a (possibly nested) message table; functions are skipped. */
  const leaves = (v: unknown, path: string, out: [string, string][]): [string, string][] => {
    if (typeof v === 'string') out.push([path, v]);
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) leaves(x, `${path}.${k}`, out);
    return out;
  };
  /** Exported MSG_* handler/grammar constants. */
  const msgConstants = (): [string, string][] =>
    MSG_MODULES.flatMap((m) =>
      Object.entries(m).filter(([k, v]) => k.startsWith('MSG_') && typeof v === 'string') as [string, string][],
    );

  it('keeps the shared banned list covering OS and analyser names', () => {
    expect(findBannedWords('junos')).toEqual(['junos']);
    for (const w of ['cisco', 'ios', 'nx-os', 'windows', 'macos', 'linux', 'android', 'wireshark', 'tcpdump']) {
      expect(findBannedWords(`the ${w} thing`), w).toEqual([w]);
    }
  });

  it('never mentions a vendor, OS or analyser product in help, messages or show headers', () => {
    const texts: [string, string][] = [];
    for (const s of GRAMMAR) {
      texts.push([s.path.join(' '), s.help]);
      for (const [k, a] of Object.entries(s.args ?? {})) texts.push([`${s.path.join(' ')} <${k}>`, a.help]);
    }
    for (const [k, h] of Object.entries(LITERAL_HELP)) texts.push([`LITERAL_HELP.${k}`, h]);
    for (const [k, h] of Object.entries(PSEUDO_HELP)) texts.push([`PSEUDO_HELP.${k}`, h]);
    for (const d of DEBUG_CATEGORY_DEFS) texts.push([`debug ${d.help}`, d.help]);
    texts.push(['NFOS_NAME', NFOS_NAME]);
    leaves(CLI_MESSAGES, 'CLI_MESSAGES', texts);
    leaves(HARDWARE_MESSAGES, 'HARDWARE_MESSAGES', texts);
    const msgs = msgConstants();
    expect(msgs.length).toBeGreaterThan(10);
    texts.push(...msgs);
    expect(texts.length).toBeGreaterThan(150);
    for (const [where, t] of texts) clean(t, where);
  });
});

describe('P0 CLI surface', () => {
  const R = (mode: CliMode, p: PrivilegeLevel = 15) => ctx(mode, 'router', p);
  const S = (mode: CliMode, p: PrivilegeLevel = 15) => ctx(mode, 'switch', p);
  const PC = ctx('user-exec', 'pc', 15);

  const table: [MatchContext, string, string][] = [
    [R('user-exec', 1), 'enable', HANDLERS.execEnable],
    [R('user-exec', 1), 'exit', HANDLERS.execExit],
    [R('user-exec', 1), 'logout', HANDLERS.execLogout],
    [R('user-exec', 1), 'ping 10.0.0.2', HANDLERS.execPing],
    [R('user-exec', 1), 'traceroute 10.0.0.2', HANDLERS.execTraceroute],
    [R('user-exec', 1), 'show ip interface brief', HANDLERS.showIpIntBrief],
    [R('user-exec', 1), 'show interfaces', HANDLERS.showInterfaces],
    [R('user-exec', 1), 'show interfaces g0/0', HANDLERS.showInterfaces],
    [R('user-exec', 1), 'show arp', HANDLERS.showArp],
    [R('user-exec', 1), 'show ip arp', HANDLERS.showIpArp],
    [S('user-exec', 1), 'show mac address-table', HANDLERS.showMac],
    [R('user-exec', 1), 'show ip route', HANDLERS.showIpRoute],
    [R('user-exec', 1), 'show version', HANDLERS.showVersion],
    [R('user-exec', 1), 'show running-config', HANDLERS.showRunning],
    [R('user-exec', 1), 'show startup-config', HANDLERS.showStartup],
    [R('user-exec', 1), 'show history', HANDLERS.showHistory],
    [R('priv-exec'), 'disable', HANDLERS.execDisable],
    [R('priv-exec'), 'configure terminal', HANDLERS.execConfigure],
    [R('priv-exec'), 'copy running-config startup-config', HANDLERS.execCopyRunStart],
    [R('priv-exec'), 'write', HANDLERS.execWrite],
    [R('priv-exec'), 'write memory', HANDLERS.execWrite],
    [R('priv-exec'), 'erase startup-config', HANDLERS.execEraseStartup],
    [R('priv-exec'), 'reload', HANDLERS.execReload],
    [R('priv-exec'), 'clear arp-cache', HANDLERS.execClearArp],
    [S('priv-exec'), 'clear mac address-table dynamic', HANDLERS.execClearMac],
    [R('priv-exec'), 'debug arp', HANDLERS.execDebug],
    [R('priv-exec'), 'debug ip icmp', HANDLERS.execDebug],
    [R('priv-exec'), 'debug ip packet', HANDLERS.execDebug],
    [R('priv-exec'), 'debug ip routing', HANDLERS.execDebug],
    [S('priv-exec'), 'debug ethernet switching', HANDLERS.execDebug],
    [R('priv-exec'), 'undebug all', HANDLERS.execUndebugAll],
    [R('priv-exec'), 'no debug all', HANDLERS.execDebug],
    [R('priv-exec'), 'show running-config | section interface', HANDLERS.showRunning],
    [R('priv-exec'), 'show running-config | include ip', HANDLERS.showRunning],
    [R('priv-exec'), 'show running-config | exclude ip', HANDLERS.showRunning],
    [R('priv-exec'), 'show running-config | begin interface', HANDLERS.showRunning],
    [R('config'), 'hostname R1', HANDLERS.configHostname],
    [R('config'), 'interface g0/0', HANDLERS.configInterface],
    [R('config'), 'ip route 0.0.0.0 0.0.0.0 10.0.0.1', HANDLERS.configIpRoute],
    [R('config'), 'ip route 10.1.0.0 255.255.0.0 GigabitEthernet0/1', HANDLERS.configIpRoute],
    [R('config'), 'no ip route 0.0.0.0 0.0.0.0 10.0.0.1', HANDLERS.configIpRoute],
    [R('config'), 'banner motd Welcome to the lab', HANDLERS.configBanner],
    [R('config'), 'enable secret hunter2', HANDLERS.configEnableSecret],
    [R('config'), 'end', HANDLERS.execEnd],
    [R('config'), 'exit', HANDLERS.execExit],
    [R('config'), 'do show ip route', HANDLERS.showIpRoute],
    [R('config-if'), 'ip address 10.0.0.1 255.255.255.0', HANDLERS.ifIpAddress],
    [R('config-if'), 'no ip address', HANDLERS.ifIpAddress],
    [R('config-if'), 'shutdown', HANDLERS.ifShutdown],
    [R('config-if'), 'no shutdown', HANDLERS.ifShutdown],
    [R('config-if'), 'description WAN uplink', HANDLERS.ifDescription],
    [R('config-if'), 'duplex auto', HANDLERS.ifDuplex],
    [R('config-if'), 'duplex full', HANDLERS.ifDuplex],
    [R('config-if'), 'duplex half', HANDLERS.ifDuplex],
    [R('config-if'), 'speed auto', HANDLERS.ifSpeed],
    [R('config-if'), 'speed 10', HANDLERS.ifSpeed],
    [R('config-if'), 'speed 100', HANDLERS.ifSpeed],
    [R('config-if'), 'speed 1000', HANDLERS.ifSpeed],
    [R('config-if'), 'mac-address 0000.1111.2222', HANDLERS.ifMacAddress],
    [R('config-if'), 'end', HANDLERS.execEnd],
    [R('config-if'), 'exit', HANDLERS.execExit],
    [PC, 'ip address 10.0.0.1 255.255.255.0', HANDLERS.pcIpAddress],
    [PC, 'ip address 10.0.0.1 255.255.255.0 10.0.0.254', HANDLERS.pcIpAddress],
    [PC, 'no ip address', HANDLERS.pcIpAddress],
    [PC, 'ipconfig', HANDLERS.pcIpconfig],
    [PC, 'ping 10.0.0.2', HANDLERS.execPing],
    [PC, 'arp -a', HANDLERS.pcArp],
    [PC, 'show arp', HANDLERS.showArp],
    [PC, 'show ip interface brief', HANDLERS.showIpIntBrief],
    [PC, 'show interfaces', HANDLERS.showInterfaces],
    [PC, 'show running-config', HANDLERS.showRunning],
    [PC, 'show version', HANDLERS.showVersion],
    [PC, 'show history', HANDLERS.showHistory],
    [PC, 'exit', HANDLERS.execExit],
  ];

  it.each(table.map(([c, line, h]) => [line, KIND_OF.get(c), c.mode, c, h]))('%s (%s %s)', (_line, _kind, _mode, c, h) => {
    const r = matchCommand(GRAMMAR, c as MatchContext, _line as string);
    expect(r.ok, r.ok ? '' : r.error.message).toBe(true);
    if (r.ok) expect(r.spec.handler).toBe(h);
  });
});
