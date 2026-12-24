import { aclDynamicHandlers } from './acl-dynamic.js';
import {privateVlanHandlers} from './private-vlan.js';
import { zoneHandlers } from './zones.js';
import { ndInspectionHandlers } from './nd-inspection.js';
import { telemetryHandlers } from './telemetry.js';
import { ftpHandlers } from './ftp.js';
import { vpnHandlers } from './vpn.js';
import { pppoeHandlers } from './pppoe.js';
import { aaaHandlers } from './aaa.js';
import { controlHandlers } from './control-plane.js';
/**
 * cli/handlers/index.ts — the command handler registry (spec §7.2; ARCHITECTURE "cli/handlers/*", ARCHITECTURE-P1
 * §8.1 W3 cli, §8.2 W5 cli).
 *
 * Maps every handler id of `cli/grammar/index.ts` (`HANDLERS`) to its implementation: EXEC (`exec.ts`), global and
 * shared interface configuration (`config.ts`), every `show` output template (`show.ts`), the host shell (`pc.ts`,
 * `host.ts`, `host-net.ts`), serial lines (`serial.ts`), switchport (`switchport.ts`), radio lines (`wireless.ts`)
 * and the P1 features: IPv6 (`ipv6.ts`), DHCP (`dhcp.ts`), DNS (`dns.ts`), web services (`services.ts`), the socket
 * listing (`transport.ts`), path traces (`traceroute.ts`) and passwords and lines (`line-auth.ts`); the P2 registry
 * (`P2_HANDLER_REGISTRY`); and (ARCHITECTURE-P3 §7 W2 cli) the P3 MUST registry (`P3_HANDLER_REGISTRY`: `ospf.ts`, the
 * P3 part of `acl.ts`, `hardening.ts`, `qos.ts`, `discovery.ts`, `time.ts`, `api.ts`, `ssh.ts`) and the approved items'
 * (`P3_APPROVED_HANDLERS`, `p3-approved.ts`). The CLI runtime looks handlers up here by `CommandSpec.handler`.
 *
 * `exec.debug`, `exec.undebug-all` and `exec.do` are bound to the runtime at construction time
 * (`createRuntimeHandlers` in `exec.ts`) and are merged over this registry by `createCliRuntime`, so they are
 * intentionally absent here.
 */
import { ipv6GuardHandlers } from './ipv6-guard.js';
import { fragmentHandlers } from './ip-fragments.js';
import type { CommandHandler } from '../../contracts/cli.js';
import { configHandlers } from './config.js';
import { dhcpHandlers } from './dhcp.js';
import { dnsHandlers } from './dns.js';
import { execHandlers } from './exec.js';
import { hostHandlers } from './host.js';
import { hostNetHandlers } from './host-net.js';
import { ipv6Handlers } from './ipv6.js';
import { lineAuthHandlers } from './line-auth.js';
import { pcHandlers } from './pc.js';
import { routingHandlers } from './routing.js';
import { serialHandlers } from './serial.js';
import { servicesHandlers } from './services.js';
import { diagnosticHandlers } from './diagnostics.js';
import { showHandlers } from './show.js';
import { subifHandlers } from './subif.js';
import { switchportHandlers, switchportP2Handlers } from './switchport.js';
import { tracerouteHandlers } from './traceroute.js';
import { transportHandlers } from './transport.js';
import { vlanHandlers } from './vlan.js';
import { wirelessHandlers } from './wireless.js';
import { spanningTreeHandlers } from './spanning-tree.js';
import { etherchannelHandlers } from './etherchannel.js';
import { portSecurityHandlers } from './port-security.js';
import { errdisableHandlers } from './errdisable.js';
import { natHandlers } from './nat.js';
import { aclHandlers } from './acl.js';
import { dhcpv6Handlers } from './dhcpv6.js';
import { pathHandlers } from './path-control.js';
import { hsrpHandlers } from './hsrp.js';
import { wlcHandlers } from './wlc.js';
import { ospfHandlers } from './ospf.js';
import { aclP3Handlers } from './acl.js';
import { hardeningHandlers } from './hardening.js';
import { qosHandlers } from './qos.js';
import { discoveryHandlers } from './discovery.js';
import { timeHandlers } from './time.js';
import { apiHandlers } from './api.js';
import { sshHandlers } from './ssh.js';
import { P3_APPROVED_HANDLERS } from './p3-approved.js';
// P3c (ARCHITECTURE-P3C §7 W0): one registry per W3a builder area, registered empty
import { ospf6Handlers } from './ospf6.js';
import { acl6Handlers } from './acl6.js';
import { hardeningP3cHandlers } from './hardening-p3c.js';
import { filesHandlers } from './files.js';
import { snmpHandlers } from './snmp.js';
import { monitorHandlers } from './monitor.js';

/**
 * @since P3c (ARCHITECTURE-P3C §7 W0, W3a) The handlers of the P3c fragments (`P3C_HANDLER_IDS`), one registry per W3a
 * builder area; each builder fills its own file, so no one edits this index after W0.
 */
export const P3C_HANDLER_REGISTRY: Record<string, CommandHandler> = {
  ...ospf6Handlers, // [S6]
  ...acl6Handlers, // [S11]
  ...hardeningP3cHandlers, // [S14] [S15] [S16]
  ...filesHandlers, // [S29] [S30] [S31]
  ...snmpHandlers, // [S33] [C23]
  ...monitorHandlers, // [S34]
};

/**
 * @since P2 (ARCHITECTURE-P2 §7 W2, W3 and W5 cli) The handlers of the P2 fragments (`P2_HANDLERS` ids): VLANs, the
 * P2 switchport lines and switching show commands, subinterfaces and ranges, the routing switches (W2); spanning tree,
 * EtherChannel, port security, err-disable recovery, NAT, access lists, DHCPv6 and [S2] HSRP (W3); the wireless
 * controller and lightweight access point lines and `show capwap` (W5).
 */
export const P2_HANDLER_REGISTRY: Record<string, CommandHandler> = {
  ...vlanHandlers,
  ...switchportP2Handlers,
  ...subifHandlers,
  ...routingHandlers,
  ...spanningTreeHandlers,
  ...etherchannelHandlers,
  ...portSecurityHandlers,
  ...errdisableHandlers,
  ...natHandlers,
  ...aclHandlers,
  ...dhcpv6Handlers,
  ...hsrpHandlers,
  ...pathHandlers,
  ...wlcHandlers,
};

/**
 * @since P3 (ARCHITECTURE-P3 §7 W2 cli part 1) The handlers of the P3 MUST fragments (`P3_HANDLERS` ids): OSPF, the P3
 * access-list lines and shows, access-layer hardening, QoS marking and the host-shell flows, CDP and LLDP, the clock and
 * NTP, the device API and `rest`, SSH and vty access.
 */
export const P3_HANDLER_REGISTRY: Record<string, CommandHandler> = {
  ...ospfHandlers,
  ...aclP3Handlers,
  ...hardeningHandlers,
  ...qosHandlers,
  ...discoveryHandlers,
  ...timeHandlers,
  ...apiHandlers,
  ...sshHandlers,
};

/** Handler id → handler, for every command in the grammar that needs no runtime binding. */
export const HANDLER_REGISTRY: Record<string, CommandHandler> = {
  ...execHandlers,
  ...configHandlers,
  ...showHandlers,
  ...diagnosticHandlers,
  ...pcHandlers,
  ...hostHandlers,
  ...hostNetHandlers,
  ...serialHandlers,
  ...switchportHandlers,
  ...wirelessHandlers,
  ...ipv6Handlers,
  ...dhcpHandlers,
  ...dnsHandlers,
  ...servicesHandlers,
  ...transportHandlers,
  ...tracerouteHandlers,
  ...lineAuthHandlers,
  ...P2_HANDLER_REGISTRY,
  // P3 (ARCHITECTURE-P3 §7 W2 cli): the MUST handlers (cli part 1), then the approved items' (cli part 2)
  ...P3_HANDLER_REGISTRY,
  ...P3_APPROVED_HANDLERS,
  // P3c (ARCHITECTURE-P3C §7 W0)
  ...P3C_HANDLER_REGISTRY,
  ...fragmentHandlers,
  ...privateVlanHandlers,
  ...aclDynamicHandlers,
  ...ipv6GuardHandlers,
  ...ndInspectionHandlers,
  ...zoneHandlers,
  ...telemetryHandlers,
  ...ftpHandlers,
  ...vpnHandlers,
  ...pppoeHandlers,
  ...aaaHandlers,
  ...controlHandlers,
};
