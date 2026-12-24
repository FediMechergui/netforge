/**
 * Protocol vocabulary: one typed source for protocol names, packet shapes, badge letters, colours and
 * layer classes (ARCHITECTURE-P1 §7 "Vocabulary"). The canvas packet layer, the packet inspector, the
 * provenance chips, the hex view legend and the sim-mode filter chips all read this table.
 *
 * Every protocol has a non-colour channel (§7): the pair (shape, letter) is unique, and letters are unique
 * on their own, so two protocols never look alike when colour is not perceived. P0 shapes are kept:
 * ARP diamond, ICMPv4 capsule, everything else of P0 a hexagon.
 *
 * `PROTOCOL_VOCAB` is keyed by every literal member of the engine's `ProtoName`, so adding a protocol to the
 * contract is a compile error here until it gets a vocabulary entry. All wording is original (§1.6).
 */
import type { BuildStage, ProtoName } from '@netforge/engine';
import type { ThemeColors } from '../canvas/scene.js';

/** Theme colour keys a vocabulary entry may name (resolved to numbers by the canvas theme). */
export type ColorToken = Extract<keyof ThemeColors, 'text' | 'textDim' | 'accent' | 'ok' | 'warn' | 'err' | 'purple' | 'yellow' | 'blueDeep'>;

type LiteralMember<T> = T extends string ? (string extends T ? never : T) : never;

/** The closed set of protocol names the engine knows (the literal members of `ProtoName`). */
export type KnownProto = LiteralMember<ProtoName>;

/** Packet glyph shapes the canvas can draw. */
export const PACKET_SHAPES = ['diamond', 'capsule', 'ring-capsule', 'hexagon', 'octagon', 'square', 'triangle', 'circle', 'pentagon'] as const;
/** One packet glyph shape. */
export type PacketShape = (typeof PACKET_SHAPES)[number];

/** Where a protocol sits in the stack (used to group filter chips and legend rows). */
export type ProtocolLayer = 'link' | 'framing' | 'network' | 'control' | 'transport' | 'application' | 'data';

/** Presentation data for one protocol. */
export interface ProtocolVocab {
  readonly proto: string;
  /** Display name. */
  readonly label: string;
  /** Badge letter(s) drawn on the packet glyph; unique across protocols. */
  readonly letter: string;
  readonly shape: PacketShape;
  readonly color: ColorToken;
  readonly layer: ProtocolLayer;
  readonly since: BuildStage;
  /** One-sentence explanation for tooltips. */
  readonly hint: string;
  /** CSS class carrying the layer tint in inspector views. */
  readonly className: string;
  /** Framing glue that is skipped when naming the meaningful protocol of a frame. */
  readonly transparent?: boolean;
}

function entry(
  proto: KnownProto,
  label: string,
  letter: string,
  shape: PacketShape,
  color: ColorToken,
  layer: ProtocolLayer,
  since: BuildStage,
  hint: string,
  transparent?: boolean,
): ProtocolVocab {
  const base = { proto, label, letter, shape, color, layer, since, hint, className: `p-${proto}` };
  return Object.freeze(transparent ? { ...base, transparent } : base);
}

/** Every known protocol, exhaustive over the literal members of `ProtoName`. */
export const PROTOCOL_VOCAB: Readonly<Record<KnownProto, ProtocolVocab>> = Object.freeze({
  ethernet: entry('ethernet', 'Ethernet', 'E', 'hexagon', 'textDim', 'link', 'P0', 'Wired LAN frame addressed from one MAC address to another.'),
  arp: entry('arp', 'ARP', 'A', 'diamond', 'yellow', 'control', 'P0', 'Asks which MAC address owns an IPv4 address on the local network.'),
  ipv4: entry('ipv4', 'IPv4', '4', 'hexagon', 'ok', 'network', 'P0', 'Carries data between networks using 32-bit addresses.'),
  icmpv4: entry('icmpv4', 'ICMP', 'I', 'capsule', 'accent', 'control', 'P0', 'Echo tests and error reports that travel alongside IPv4.'),
  udp: entry('udp', 'UDP', 'U', 'triangle', 'purple', 'transport', 'P0', 'Single datagrams between ports, with no delivery guarantee.'),
  tcp: entry('tcp', 'TCP', 'T', 'square', 'purple', 'transport', 'P0', 'A reliable, ordered byte stream between two ports.'),
  payload: entry('payload', 'Data', 'D', 'hexagon', 'text', 'data', 'P0', 'Bytes that no decoder interprets any further.'),
  hdlc: entry('hdlc', 'HDLC', 'H', 'hexagon', 'err', 'link', 'P0.5', 'Framing used on serial lines between routers; it carries no MAC addresses.'),
  dot11: entry('dot11', '802.11', 'W', 'circle', 'blueDeep', 'link', 'P0.5', 'Wireless LAN frame exchanged over the air between a station and an access point.'),
  'dot11-mgmt': entry('dot11-mgmt', '802.11 management', 'M', 'circle', 'blueDeep', 'control', 'P0.5', 'Scanning, authentication and association messages of a wireless network.'),
  llc: entry('llc', 'LLC/SNAP', 'L', 'hexagon', 'textDim', 'framing', 'P0.5', 'Short header naming the payload type inside a wireless data frame.', true),
  eapol: entry('eapol', 'EAPOL key', 'K', 'diamond', 'warn', 'control', 'P0.5', 'Key handshake that authorises a wireless station before it may send data.'),
  ipv6: entry('ipv6', 'IPv6', '6', 'octagon', 'ok', 'network', 'P1', 'Carries data between networks using 128-bit addresses.'),
  'ipv6-hopopts': entry('ipv6-hopopts', 'IPv6 hop-by-hop options', 'HB', 'octagon', 'textDim', 'network', 'P1', 'Options every router on the path is asked to examine.'),
  'ipv6-route': entry('ipv6-route', 'IPv6 routing header', 'RH', 'octagon', 'textDim', 'network', 'P1', 'Lists intermediate stops the sender requested.'),
  'ipv6-frag': entry('ipv6-frag', 'IPv6 fragment header', 'FH', 'octagon', 'textDim', 'network', 'P1', 'Marks one piece of a packet the sender split up.'),
  'ipv6-dstopts': entry('ipv6-dstopts', 'IPv6 destination options', 'DO', 'octagon', 'textDim', 'network', 'P1', 'Options meant only for the final receiver.'),
  icmpv6: entry('icmpv6', 'ICMPv6', 'I6', 'ring-capsule', 'accent', 'control', 'P1', 'Echo tests, error reports and neighbour discovery for IPv6.'),
  dhcp: entry('dhcp', 'DHCP', 'DH', 'capsule', 'yellow', 'application', 'P1', 'Hands out addresses, gateways and name servers to hosts that ask.'),
  dns: entry('dns', 'DNS', 'N', 'capsule', 'warn', 'application', 'P1', 'Turns host names into addresses.'),
  http: entry('http', 'HTTP', 'HT', 'pentagon', 'accent', 'application', 'P1', 'Requests and responses of web pages.'),
  // ── P2 (ARCHITECTURE-P2 §2.3, §6; W1 web-inspector). Control frames (spanning tree, LACP, trunk negotiation, port
  // aggregation, standby hellos) use the hexagon shape of spec §9.1; the dot1q label matches the P1 ethertype name,
  // so the 0x8100 rendering is unchanged, and dot1q is framing glue like LLC (transparent, §2.3). ──
  dot1q: entry('dot1q', '802.1Q VLAN tag', 'Q', 'hexagon', 'textDim', 'framing', 'P2',
    'The four bytes a trunk adds to say which VLAN a frame belongs to; they come off again before an access port.', true),
  stp: entry('stp', 'Spanning tree', 'ST', 'hexagon', 'warn', 'control', 'P2',
    'Bridge messages switches exchange to elect a root and block the spare paths of a loop.'),
  lacp: entry('lacp', 'LACP', 'LA', 'hexagon', 'purple', 'control', 'P2', 'Link aggregation messages that decide which parallel links join one bundle.'),
  dtp: entry('dtp', 'Trunk negotiation', 'DT', 'hexagon', 'yellow', 'control', 'P2', 'Lets two switch ports agree whether the link between them becomes a trunk.'),
  dhcpv6: entry('dhcpv6', 'DHCPv6', 'D6', 'capsule', 'yellow', 'application', 'P2', 'Hands out IPv6 addresses and name servers to hosts that ask.'),
  capwap: entry('capwap', 'CAPWAP', 'CW', 'pentagon', 'blueDeep', 'application', 'P2',
    'Carries control messages and client traffic between access points and their controller.'),
  hsrp: entry('hsrp', 'HSRP', 'HS', 'hexagon', 'ok', 'control', 'P2',
    'Hello messages of routers that share one virtual gateway address, so one can stand in for the other.'),
  pagp: entry('pagp', 'Port aggregation', 'PG', 'hexagon', 'accent', 'control', 'P2', 'A second way for two switches to agree on a bundle of parallel links.'),
  // ── P3 (ARCHITECTURE-P3 §2.3, §6; real wording, W1 web-inspector). Control frames — routing, discovery, the PPP
  // control protocols and their authentication, IKE — use the hexagon shape of spec §9.1; letters stay unique. The
  // labels of the formerly reserved names (NTP, Telnet, SSH, Syslog) are the ones RESERVED_PROTOCOL_VOCAB used, so
  // `protocolLabel` answers as it did before they were decoded (R22 then dropped them from that table). CDP is a name
  // only: its frames use NetForge's own format (D23). ──
  ospf: entry('ospf', 'OSPF', 'O', 'hexagon', 'ok', 'control', 'P3', 'Link-state routing messages routers exchange to build one map of their area.'),
  'ospf-lsa': entry('ospf-lsa', 'OSPF LSA', 'OL', 'hexagon', 'textDim', 'control', 'P3', 'One entry of the link-state map: a router, a shared network or an outside route.'),
  cdp: entry('cdp', 'CDP', 'CD', 'hexagon', 'warn', 'control', 'P3',
    "Discovery messages, in NetForge's own format, that tell a device's directly connected neighbours who it is."),
  lldp: entry('lldp', 'LLDP', 'LD', 'hexagon', 'blueDeep', 'control', 'P3',
    'The standard (IEEE 802.1AB) discovery messages a device sends to its directly connected neighbours.'),
  ntp: entry('ntp', 'NTP', 'NT', 'capsule', 'yellow', 'application', 'P3', 'Time requests and answers that keep device clocks in step.'),
  telnet: entry('telnet', 'Telnet', 'TN', 'pentagon', 'warn', 'application', 'P3', 'A remote terminal session sent in the clear, passwords included.'),
  ssh: entry('ssh', 'SSH', 'SH', 'pentagon', 'ok', 'application', 'P3', 'A remote terminal session whose contents are protected on the wire (the protection is simulated).'),
  gre: entry('gre', 'GRE', 'G', 'octagon', 'textDim', 'network', 'P3', 'A tunnel header that carries one packet inside another across a provider network.'),
  ppp: entry('ppp', 'PPP', 'P', 'hexagon', 'err', 'link', 'P3', 'Framing of a serial point-to-point link that can check who is at the other end.'),
  lcp: entry('lcp', 'PPP link control', 'LC', 'hexagon', 'err', 'control', 'P3', 'Messages that open a PPP link and agree its options.'),
  pap: entry('pap', 'PAP', 'PA', 'hexagon', 'warn', 'control', 'P3', 'PPP authentication that sends the name and password in the clear.'),
  chap: entry('chap', 'CHAP', 'CH', 'hexagon', 'ok', 'control', 'P3', 'PPP authentication by challenge and response; the password itself never travels.'),
  ipcp: entry('ipcp', 'IPCP', 'IC', 'hexagon', 'accent', 'control', 'P3', 'Messages that set up IPv4 over a PPP link.'),
  ipv6cp: entry('ipv6cp', 'IPv6CP', 'C6', 'hexagon', 'accent', 'control', 'P3', 'Messages that set up IPv6 over a PPP link.'),
  syslog: entry('syslog', 'Syslog', 'SY', 'capsule', 'textDim', 'application', 'P3', 'Log messages a device sends to a central log server.'),
  eigrp: entry('eigrp', 'EIGRP', 'EG', 'hexagon', 'purple', 'control', 'P3',
    'Advanced distance-vector routing messages; each router keeps feasible successors ready for an instant failover.'),
  esp: entry('esp', 'ESP', 'ES', 'octagon', 'purple', 'network', 'P3', 'The encrypted envelope of an IPsec tunnel (the encryption is simulated).'),
  ikev2: entry('ikev2', 'IKEv2', 'IK', 'hexagon', 'yellow', 'control', 'P3', 'Messages two tunnel ends exchange to agree keys and security associations.'),
  // ── P3c (ARCHITECTURE-P3C §2.3, §9.2 W0 item 1): [S6] OSPFv3; [S29] TFTP and [S33] SNMP leave the reserved vocabulary
  // (the P3a R22 precedent); their codecs arrive in W1a/W1b, until then their traffic decodes as raw data ──
  ospf6: entry('ospf6', 'OSPFv3', 'O6', 'hexagon', 'purple', 'control', 'P3c', 'Link-state routing messages for IPv6 between neighbouring routers.'),
  'ospf6-lsa': entry('ospf6-lsa', 'OSPFv3 LSA', 'OA', 'hexagon', 'textDim', 'control', 'P3c', 'One entry of the IPv6 link-state map: a router, a network, a prefix or an outside route.'),
  tftp: entry('tftp', 'TFTP', 'TF', 'capsule', 'accent', 'application', 'P3c', 'A simple file transfer, used to back up configurations and copy images.'),
  snmp: entry('snmp', 'SNMP', 'SN', 'capsule', 'yellow', 'application', 'P3c', 'Management requests, answers and alerts between a manager and a device.'),
  ftp: entry('ftp', 'FTP', 'FT', 'capsule', 'accent', 'application', 'P4', 'File Transfer Protocol. The control session negotiates a separate connection for file data.'),
  'pppoe-discovery': entry('pppoe-discovery', 'PPPoE discovery', 'PD', 'hexagon', 'accent', 'link', 'P4', 'A subscriber selects an access concentrator and opens or closes an Ethernet session.'),
  'pppoe-session': entry('pppoe-session', 'PPPoE session', 'PS', 'hexagon', 'yellow', 'link', 'P4', 'The Ethernet session carries a PPP control message or a network packet.'),
});

/** Known protocol names in table order. */
export const KNOWN_PROTOS: readonly KnownProto[] = Object.freeze(Object.keys(PROTOCOL_VOCAB) as KnownProto[]);

/** Presentation of a reserved protocol: its port is registered but it decodes as raw data (D1). */
export interface ReservedProtocolVocab {
  readonly proto: string;
  readonly label: string;
  readonly hint: string;
}

const RESERVED_HINT = 'Reserved name: this release shows its traffic as raw data.';

function reserved(proto: string, label: string): ReservedProtocolVocab {
  return Object.freeze({ proto, label, hint: RESERVED_HINT });
}

/**
 * Reserved protocols listed in the engine dispatch table. @since P3 (ARCHITECTURE-P3 §9.2 ruling R22; W2 web) NTP,
 * SSH, Telnet and Syslog are decoded now (`PROTOCOL_VOCAB` has them), so they are no longer listed here. @since P3c
 * (ARCHITECTURE-P3C §9.2 W0 item 1) TFTP and SNMP moved to `PROTOCOL_VOCAB` as well.
 */
export const RESERVED_PROTOCOL_VOCAB: Readonly<Record<string, ReservedProtocolVocab>> = Object.freeze({
  smtp: reserved('smtp', 'SMTP'),
  pop3: reserved('pop3', 'POP3'),
  imap: reserved('imap', 'IMAP'),
});

/** Human names of the protocol layers. */
export const PROTOCOL_LAYER_LABELS: Readonly<Record<ProtocolLayer, string>> = Object.freeze({
  link: 'Link',
  framing: 'Framing',
  network: 'Network',
  control: 'Control',
  transport: 'Transport',
  application: 'Application',
  data: 'Data',
});

/** Fallback used for protocol names outside the known set (plugins, unexpected input). */
export const GENERIC_PROTOCOL: ProtocolVocab = Object.freeze({
  proto: 'other',
  label: 'Other',
  letter: '?',
  shape: 'hexagon',
  color: 'warn',
  layer: 'data',
  since: 'P0',
  hint: 'A protocol this view has no description for.',
  className: 'p-other',
});

/** True when `proto` names a protocol of the known set. */
export function isKnownProto(proto: string): proto is KnownProto {
  return Object.prototype.hasOwnProperty.call(PROTOCOL_VOCAB, proto);
}

/** Vocabulary entry of a protocol, or `GENERIC_PROTOCOL` for unknown names. */
export function protocolVocab(proto: string): ProtocolVocab {
  return isKnownProto(proto) ? PROTOCOL_VOCAB[proto] : GENERIC_PROTOCOL;
}

/** Display name of any protocol name (known, reserved, or the raw name itself). */
export function protocolLabel(proto: string): string {
  if (isKnownProto(proto)) return PROTOCOL_VOCAB[proto].label;
  const r = RESERVED_PROTOCOL_VOCAB[proto];
  return r ? r.label : proto;
}

/** Packet glyph shape for a protocol. */
export function packetShapeFor(proto: string): PacketShape {
  return protocolVocab(proto).shape;
}

/** Badge letter(s) for a protocol. */
export function protocolLetter(proto: string): string {
  return protocolVocab(proto).letter;
}

/** CSS class for a protocol's tint (`p-other` when unknown). */
export function protocolClassName(proto: string): string {
  return protocolVocab(proto).className;
}
