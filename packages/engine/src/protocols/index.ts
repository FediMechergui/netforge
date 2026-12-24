/**
 * protocols/index.ts — the process registry (spec §4.8, ARCHITECTURE module map, ARCHITECTURE-P1 §8.1 W4, §8.2 W5).
 *
 * Maps every daemon name a `DeviceModel.processes` list can carry to its factory, so `device/catalog` can
 * resolve the list to live `Process` instances at boot:
 *  - P0 daemons: `eth-switch`, `arp`, `ipv4`, `icmpv4`, `host`;
 *  - P0.5 daemons: `hdlc` (serial framing and keepalives), `wlan-ap` and `wlan-client` (802.11 association and
 *    authorization), `cell-client` (cellular attach);
 *  - P1 daemons: `ipv6`, `nd`, `icmpv6` (SLAAC/DAD/NDP), `udp` and `tcp` (the socket layer), and the
 *    applications `dhcp-client`, `dhcp-server`, `dns-client`, `dns-server`, `http-client`, `http-server`,
 *    `traceroute`;
 *  - P2 daemons (ARCHITECTURE-P2 §2.1, §7 W4 catalog — the flip registers them): the L2 control plane `vlan`, `dtp`,
 *    `etherchannel`, `stp`, the address translator `nat`, the first-hop redundancy daemon `hsrp` [S2] and
 *    `dhcpv6-client`, `dhcpv6-server`; and (§7 W6 catalog, with the wireless models) the lightweight access point's
 *    `capwap-wtp` and the wireless controller's `capwap-ac`;
 *  - P3 daemons (ARCHITECTURE-P3 §2.1, §7 W4 step 2 — the catalog flip registers them): the seven MUST daemons
 *    `ospf`, `acl`, `cdp`, `lldp`, `ntp`, `restconf`, `traffic`, and the approved items' daemons `ppp` [S19], `gre`
 *    [S18], `vty` and `vty-client` [S13], `logger` [S24], `syslog-server` [S25], `eigrp` [C1] and `ike` [C13];
 *    and (§7 W6, the second catalog flip, alone) the NF-Py script host `script-host` [S32] of the `programmable`
 *    NF-DEVHOST. The unapproved ospfv3, tftp, snmp-agent and snmp-manager never join.
 * Keys follow the canonical daemon order (`PROCESS_ORDER` in contracts/catalog.ts), so this object lists every
 * name that order does. Every factory is re-exported for direct use. Each daemon is silent without configuration
 * or a request (ARCHITECTURE-P1 §5.3), so registering them never changes P0 scenario traffic.
 */
import type { ProcessName } from '../contracts/ids.js';
import type { ProcessFactory } from '../contracts/process.js';
import { createWlanAp } from './wlan-ap.js';
import { createWlanClient } from './wlan-client.js';
import { createCapwapWtp } from './capwap-wtp.js';
import { createCellClient } from './cell-client.js';
import { createHdlc } from './hdlc.js';
import { createEthSwitch } from './eth-switch.js';
import { createVlan } from './vlan.js';
import { createDtp } from './dtp.js';
import { createEtherchannel } from './etherchannel.js';
import { createStp } from './stp.js';
import { createArp } from './arp.js';
import { createIpv4 } from './ipv4.js';
import { createNat } from './nat.js';
import { createIcmpv4 } from './icmpv4.js';
import { createHost } from './host.js';
import { createIpv6 } from './ipv6.js';
import { createNd } from './nd.js';
import { createIcmpv6 } from './icmpv6.js';
import { createUdp } from './udp.js';
import { createTcp } from './tcp.js';
import { createHsrp } from './hsrp.js';
import { createDhcpClient } from './dhcp-client.js';
import { createDhcpServer } from './dhcp-server.js';
import { createDhcpv6Client } from './dhcpv6-client.js';
import { createDhcpv6Server } from './dhcpv6-server.js';
import { createDnsClient } from './dns-client.js';
import { createDnsServer } from './dns-server.js';
import { createHttpClient } from './http-client.js';
import { createHttpServer } from './http-server.js';
import { createTraceroute } from './traceroute.js';
import { createCapwapAc } from './capwap-ac.js';
import { createPpp } from './ppp.js';
import { createCdp } from './cdp.js';
import { createLldp } from './lldp.js';
import { createAcl } from './acl.js';
import { createGre } from './gre.js';
import { createVty } from './vty.js';
import { createVtyClient } from './vty-client.js';
import { createLogger } from './logger.js';
import { createNtp } from './ntp.js';
import { createSyslogServer } from './syslog-server.js';
import { createOspf } from './ospf.js';
import { createEigrp } from './eigrp.js';
import { createIke } from './ike.js';
import { createRestconf } from './restconf.js';
import { createTraffic } from './traffic.js';
import { createScriptHost } from './script-host.js';
import { createTftp } from './tftp.js';
import { createSnmpAgent } from './snmp-agent.js';
import { createSnmpManager } from './snmp-manager.js';
import { createOspfv3 } from './ospfv3.js';
import { createIpfix } from './ipfix.js';
import { createFtpServer } from './ftp-server.js';
import { createFtpClient } from './ftp-client.js';

export { createWlanAp } from './wlan-ap.js';
export { createWlanClient } from './wlan-client.js';
export { createCapwapWtp } from './capwap-wtp.js';
export { createCellClient } from './cell-client.js';
export { createHdlc } from './hdlc.js';
export { createEthSwitch } from './eth-switch.js';
export { createVlan } from './vlan.js';
export { createDtp } from './dtp.js';
export { createEtherchannel } from './etherchannel.js';
export { createStp } from './stp.js';
export { createArp } from './arp.js';
export { createIpv4 } from './ipv4.js';
export { createNat } from './nat.js';
export { createIcmpv4 } from './icmpv4.js';
export { createHost } from './host.js';
export { createIpv6 } from './ipv6.js';
export { createNd } from './nd.js';
export { createIcmpv6 } from './icmpv6.js';
export { createUdp } from './udp.js';
export { createTcp } from './tcp.js';
export { createHsrp } from './hsrp.js';
export { createDhcpClient } from './dhcp-client.js';
export { createDhcpServer } from './dhcp-server.js';
export { createDhcpv6Client } from './dhcpv6-client.js';
export { createDhcpv6Server } from './dhcpv6-server.js';
export { createDnsClient } from './dns-client.js';
export { createDnsServer } from './dns-server.js';
export { createHttpClient } from './http-client.js';
export { createHttpServer } from './http-server.js';
export { createTraceroute } from './traceroute.js';
export { createCapwapAc } from './capwap-ac.js';
export { createPpp } from './ppp.js';
export { createCdp } from './cdp.js';
export { createLldp } from './lldp.js';
export { createAcl } from './acl.js';
export { createGre } from './gre.js';
export { createVty } from './vty.js';
export { createVtyClient } from './vty-client.js';
export { createLogger } from './logger.js';
export { createNtp } from './ntp.js';
export { createSyslogServer } from './syslog-server.js';
export { createOspf } from './ospf.js';
export { createEigrp } from './eigrp.js';
export { createIke } from './ike.js';
export { createRestconf } from './restconf.js';
export { createTraffic } from './traffic.js';
export { createScriptHost } from './script-host.js';
export { createTftp } from './tftp.js';
export { createSnmpAgent } from './snmp-agent.js';
export { createSnmpManager } from './snmp-manager.js';
export { createOspfv3 } from './ospfv3.js';
export { createIpfix } from './ipfix.js';
export { createFtpServer } from './ftp-server.js';
export { createFtpClient } from './ftp-client.js';

/** Daemon name → factory, in canonical daemon order (`PROCESS_ORDER`). Frozen: the registry is static data. */
export const PROCESS_FACTORIES: Readonly<Record<ProcessName, ProcessFactory>> = Object.freeze({
  'wlan-ap': createWlanAp,
  'wlan-client': createWlanClient,
  'capwap-wtp': createCapwapWtp,
  'cell-client': createCellClient,
  hdlc: createHdlc,
  ppp: createPpp, // P3 [S19]
  'eth-switch': createEthSwitch,
  vlan: createVlan,
  dtp: createDtp,
  etherchannel: createEtherchannel,
  stp: createStp,
  cdp: createCdp, // P3
  lldp: createLldp, // P3
  arp: createArp,
  ipv4: createIpv4,
  nat: createNat,
  acl: createAcl, // P3
  gre: createGre, // P3 [S18]
  icmpv4: createIcmpv4,
  host: createHost,
  ipv6: createIpv6,
  nd: createNd,
  icmpv6: createIcmpv6,
  udp: createUdp,
  tcp: createTcp,
  vty: createVty, // P3 [S13]
  'vty-client': createVtyClient, // P3 [S13]
  logger: createLogger, // P3 [S24]
  ntp: createNtp, // P3
  tftp: createTftp,
  'snmp-agent': createSnmpAgent,
  'snmp-manager': createSnmpManager,
  'syslog-server': createSyslogServer, // P3 [S25]
  hsrp: createHsrp,
  ospf: createOspf, // P3
  ospfv3: createOspfv3,
  eigrp: createEigrp, // P3 [C1]
  ike: createIke, // P3 [C13]
  'dhcp-client': createDhcpClient,
  'dhcp-server': createDhcpServer,
  'dhcpv6-client': createDhcpv6Client,
  'dhcpv6-server': createDhcpv6Server,
  'dns-client': createDnsClient,
  'dns-server': createDnsServer,
  'http-client': createHttpClient,
  'http-server': createHttpServer,
  restconf: createRestconf, // P3
  traceroute: createTraceroute,
  traffic: createTraffic, // P3
  'capwap-ac': createCapwapAc,
  'script-host': createScriptHost, // P3 [S32], the W6 flip
  ipfix: createIpfix, // P4 SEC-07
  'ftp-client': createFtpClient,
  'ftp-server': createFtpServer,
});

/** Registered daemon names, in registry (canonical daemon) order. */
export const REGISTERED_PROCESSES: readonly ProcessName[] = Object.freeze(Object.keys(PROCESS_FACTORIES));

/** Resolve a daemon name to its factory (undefined for unknown names). */
export function processFactory(name: ProcessName): ProcessFactory | undefined {
  return Object.prototype.hasOwnProperty.call(PROCESS_FACTORIES, name) ? PROCESS_FACTORIES[name] : undefined;
}
