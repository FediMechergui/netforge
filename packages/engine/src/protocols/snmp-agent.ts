import { readRecoverableSecret } from '../cli/secrets.js';
/**
 * protocols/snmp-agent.ts — [S33] the SNMP v2c agent of a router or managed switch: GET, GETNEXT and GETBULK over the
 * MIB subset, SET through the configure seam, and SNMPv2-Trap notifications (ARCHITECTURE-P3C §3.5, §4.1–§4.3, §5;
 * §7 W2b svc, the agent item; rulings RC6 (c), Q10 / legal L1–L2). The manager is its own daemon (W3a1).
 *
 * Silence (§4.3): until a `snmp-server community …` line is stored the agent opens no socket, arms nothing and sends
 * nothing, whatever other `snmp-server` lines say (`snmp-server host` alone wakes nothing, not even a coldStart). On a
 * managed switch the community line also wakes the dormant transport (D22, `DORMANT_TRANSPORT_OWNERS`). The agent
 * never arms a timer.
 *
 * Requests (UDP 161, the socket `snmp-agent#161`, bound to 0.0.0.0 while a community is configured):
 *  • a message that is not of the subset (`malformed`), a v1 message (D10: refused) and a v3 message ([C23], not this
 *    item) are dropped with a debug line and counted; so is a PDU that is not a request (response, trap, report);
 *  • the community is checked first: an unknown one is answered by nothing and, with `snmp-server enable traps snmp
 *    authentication`, draws an `authenticationFailure` trap to every host;
 *  • then the community's access list, through `acl.check` (answered by `acl.verdict`): a deny is dropped silently
 *    (a debug line only); without the acl daemon the list is not checked (the vty precedent);
 *  • GET by exact OID (`noSuchObject` / `noSuchInstance`), GETNEXT in OID order (`endOfMibView` past the end), GETBULK
 *    with `nonRepeaters` and `maxRepetitions`, capped at `SNMP_MAX_BULK` varbinds (automation/mib/model.ts);
 *  • SET: a read-only community answers `noAccess`; an `rw` one plans every varbind (`planMibSet`: sysName, sysContact,
 *    sysLocation, ifAdminStatus; anything else `notWritable`, a wrong type `wrongType`, a bad value `wrongValue`, at the
 *    first failing varbind's index, nothing changed), then sends ONE `configure` action with `origin {via: 'snmp',
 *    address: <manager>}` and answers when its `config.result` arrives: noError with the request's varbinds, or
 *    `genErr` at index 1 when a line was refused;
 *  • the response leaves from the address the request was sent to, to the manager's port.
 *
 * Traps (UDP 162, from the agent's socket): `snmp-server host <a> [traps] version 2c <community>` names a receiver,
 * `snmp-server enable traps [snmp [linkdown] [linkup] [coldstart] [authentication]]` the kinds (no kind word, or no
 * `snmp` word, enables all four). Varbinds: sysUpTime.0, snmpTrapOID.0, then ifIndex, ifAdminStatus and ifOperStatus for
 * a link trap. coldStart is sent once per boot, at boot completion — as soon as a host has a route (a port coming up
 * at boot) — and only when a host and the coldstart kind are configured at boot. linkDown / linkUp follow every oper
 * change of an interface. A trap toward a host with no route is not sent (a debug line), so it draws no drop. Traps
 * are unacknowledged. Request ids of traps count from 1 (§4.1: from state, no rng).
 *
 * The device view (`MibDeviceView`): sysDescr names the NF model and the NF-OS version (the image's version on a
 * model with storage, else NFOS 1.0); sysObjectID is `1.3.6.1.4.1.32473.1.<model index>`, the model index being the
 * model's 1-based position in the catalog's model list counting NF models only (RC6 (c); `MIB_ENTERPRISE_NUMBER`,
 * legal L1); sysUpTime counts centiseconds from boot completion (`init`); sysName is the hostname. Interfaces are
 * numbered by the shared rule (device/if-index.ts `ifIndexTable` / `ifIndexOf`): the physical ports (no console, aux
 * or USB line) in port order, then the virtual interfaces in the order of their first creation since boot. The
 * runtime supplies its authoritative creation order through `ProcessCtx.ifIndexSource`; hand-built contexts without
 * that optional seam fall back to tracking virtual interfaces at boot and at each configuration delta.
 *
 * Debug category: `snmp` (one line per refused or dropped message, per SET, per trap).
 *
 * stateSnapshot (kind 'snmp-agent'): { listening, communities: [{name, access, acl?}], location, contact, hosts:
 *   [{address, community}], traps: [kind…], counters: { inPkts, outPkts, malformed, badVersions, badCommunityNames,
 *   aclDenied, getRequests, getNexts, getBulks, setRequests, traps } }.
 *
 * ponytail: IPv4 managers only; v2c only (v3 is [C23]); no `view`, no `informs`; ifOutErrors counts the frames given up
 * after excessive collisions (the one transmit error the port model keeps).
 */
import { isIpv4, type IpAddress } from '../contracts/addr.js';
import type { ConfigNode } from '../contracts/config.js';
import type { PortId, ProcessName } from '../contracts/ids.js';
import { IPPROTO_UDP, UDP_PORT_SNMP, UDP_PORT_SNMP_TRAP, type FieldValue } from '../contracts/pdu.js';
import type { PortView } from '../contracts/port.js';
import type { Action, DebugEvent, PacketTuple, Process, ProcessCtx, StateView } from '../contracts/process.js';
import type { ProcessEvent, SocketId } from '../contracts/transport.js';
import { configTextLinesOf } from '../cli/config-text.js';
import { ALL_MODEL_INPUTS } from '../device/catalog/index.js';
import { shortPortName } from '../device/catalog/names.js';
import { ipForwardingEnabled } from './ipv4.js';
import { ifIndexOf, ifIndexTable, type IfIndexSource } from '../device/if-index.js';
import {
  mibGet,
  mibGetBulk,
  mibGetNext,
  mibSysDescr,
  mibSysObjectId,
  mibTrapVarbinds,
  planMibSet,
  type MibDeviceView,
  type MibIfKind,
  type MibInterfaceView,
  type MibSetError,
  type MibTrapName,
  type MibVarbind,
} from '../automation/mib/model.js';
import { SNMP_ERROR_STATUS, SNMP_VERSION, parseSnmpVarbinds, snmpCodec, snmpVarbindsText, type SnmpVarbind } from '../pdu/codecs/snmp.js';
import { readSnmpV3Config, type SnmpConfiguredUser } from './snmp-config.js';
import { createSnmpUsm, sameSnmpBytes, snmpEngineId, USM_ERRORS, type UsmError } from './snmp-usm.js';
import { SEC } from '../contracts/time.js';

const NAME: ProcessName = 'snmp-agent';
/** @since P3c [S33] The daemon's name (`PROCESS_ORDER`: after tftp, §2.1; derived from the W4b flip on). */
export const SNMP_AGENT_DAEMON: ProcessName = NAME;
/** @since P3c [S33] Debug category. */
export const SNMP_AGENT_DEBUG = 'snmp';
/** @since P3c [S33] The agent's socket: 0.0.0.0:161 (requests in, responses and traps out). */
export const SNMP_AGENT_SOCKET: SocketId = 'snmp-agent#161';
/** @since P3c [S33] The NF-OS version `sysDescr` names on a model without storage (cli `show version`'s NFOS_VERSION). */
export const SNMP_AGENT_NFOS_VERSION = '1.0';
/** @since P3c [S33] The trap kinds, in the order `snmp-server enable traps snmp …` lists them. */
export const SNMP_TRAP_KINDS: readonly MibTrapName[] = Object.freeze(['linkDown', 'linkUp', 'coldStart', 'authenticationFailure']);
const TRAP_WORDS: Readonly<Record<string, MibTrapName>> = Object.freeze({
  linkdown: 'linkDown',
  linkup: 'linkUp',
  coldstart: 'coldStart',
  authentication: 'authenticationFailure',
});
const DEBUG_RING = 256;
const CENTISECOND_NS = 10_000_000;

// ── configuration ────────────────────────────────────────────────────────────

/** @since P3c [S33] One `snmp-server community <name> [ro|rw] [<acl>]` line. */
export interface SnmpCommunityConfig {
  readonly name: string;
  readonly access: 'ro' | 'rw';
  readonly acl?: string;
}

/** @since P3c [S33] One `snmp-server host <address> [traps] version 2c <community>` line. */
export interface SnmpTrapHostConfig {
  readonly address: IpAddress;
  readonly community: string;
}

/** @since P3c [S33] What the `snmp-server` lines of a running configuration ask the agent for. */
export interface SnmpAgentConfig {
  /** In configuration order, each name once (the last line of a name wins). */
  readonly communities: readonly SnmpCommunityConfig[];
  readonly location: string;
  readonly contact: string;
  /** v2c receivers in configuration order (v1 and v3 hosts are not this agent's). */
  readonly hosts: readonly SnmpTrapHostConfig[];
  /** The enabled trap kinds, in `SNMP_TRAP_KINDS` order. */
  readonly traps: readonly MibTrapName[];
}

/** @since P3c [S33] Read the global `snmp-server` lines of `root`. */
export function snmpAgentConfigOf(root: ConfigNode): SnmpAgentConfig {
  const communities = new Map<string, SnmpCommunityConfig>();
  const hosts: SnmpTrapHostConfig[] = [];
  const traps = new Set<MibTrapName>();
  let location = '';
  let contact = '';
  for (const l of configTextLinesOf(root)) {
    const t = l.tokens;
    if (l.context.length !== 0 || l.negate || t[0] !== 'snmp-server') continue;
    switch (t[1]) {
      case 'community': {
        const name = t[2] === undefined ? undefined : readRecoverableSecret(t[2]);
        if (name === undefined) break;
        let i = 3;
        let access: 'ro' | 'rw' = 'ro';
        if (t[i] === 'ro' || t[i] === 'rw') access = t[i++] as 'ro' | 'rw';
        const acl = t[i];
        communities.delete(name);
        communities.set(name, acl !== undefined ? { name, access, acl } : { name, access });
        break;
      }
      case 'location':
        location = t.slice(2).join(' ');
        break;
      case 'contact':
        contact = t.slice(2).join(' ');
        break;
      case 'host': {
        const address = t[2];
        if (address === undefined || !isIpv4(address)) break;
        let i = 3;
        if (t[i] === 'traps') i++;
        if (t[i] === 'informs') break;
        if (t[i] === 'version') {
          if (t[i + 1] !== '2c') break; // v1 is refused (D10); v3 hosts are [C23]'s
          i += 2;
        }
        const community = t[i] === undefined ? undefined : readRecoverableSecret(t[i]!);
        if (community !== undefined) hosts.push({ address, community });
        break;
      }
      case 'enable': {
        if (t[2] !== 'traps') break;
        const kinds = t.slice(4).map((w) => TRAP_WORDS[w]).filter((k): k is MibTrapName => k !== undefined);
        if (t[3] === undefined || (t[3] === 'snmp' && t.length === 4)) for (const k of SNMP_TRAP_KINDS) traps.add(k);
        else if (t[3] === 'snmp') for (const k of kinds) traps.add(k);
        break;
      }
      default:
        break;
    }
  }
  return {
    communities: [...communities.values()],
    location,
    contact,
    hosts,
    traps: SNMP_TRAP_KINDS.filter((k) => traps.has(k)),
  };
}

// ── the device view ──────────────────────────────────────────────────────────

let modelIndexes: ReadonlyMap<string, number> | undefined;

/**
 * @since P3c [S33] RC6 (c): the model index of `sysObjectID` — the model's 1-based position in the catalog's model
 * list (`ALL_MODEL_INPUTS`, palette order), counting NF models only; undefined for a type the catalog does not list.
 */
export function snmpModelIndex(type: string): number | undefined {
  if (modelIndexes === undefined) {
    const m = new Map<string, number>();
    for (const input of ALL_MODEL_INPUTS) if (input.model.startsWith('NF-') && !m.has(input.type)) m.set(input.type, m.size + 1);
    modelIndexes = m;
  }
  return modelIndexes.get(type);
}

/** Ports that are not interfaces of the ifTable (the console, aux and USB lines; device/device.ts `ifIndexSource`). */
const NOT_AN_INTERFACE: ReadonlySet<string> = new Set(['console', 'usb']);

function ifKindOf(view: PortView): MibIfKind {
  if (view.spec.kind === 'virtual') return /^Loopback/.test(view.id) ? 'loopback' : 'virtual';
  return view.spec.kind === 'serial' ? 'serial' : 'ethernet';
}

function interfaceView(view: PortView, ifIndex: number, operUp?: boolean): MibInterfaceView {
  const kind = ifKindOf(view);
  const out: { -readonly [K in keyof MibInterfaceView]: MibInterfaceView[K] } = {
    ifIndex,
    descr: view.id,
    name: view.spec.short !== '' ? view.spec.short : shortPortName(view.id) ?? view.id,
    kind,
    mtu: view.mtu,
    speedBps: view.speedBps ?? view.spec.speedBps,
    adminUp: view.adminUp,
    operUp: operUp ?? view.operUp,
    inOctets: view.counters.inBytes,
    inErrors: view.counters.inErrors,
    outOctets: view.counters.outBytes,
    outErrors: view.counters.excessiveCollisions ?? 0,
  };
  if (kind === 'ethernet' || kind === 'virtual') out.physAddress = view.mac;
  return out;
}

// ── the daemon ───────────────────────────────────────────────────────────────

type Datagram = Extract<ProcessEvent, { kind: 'sock.datagram' }>;
type Fields = Record<string, FieldValue>;
type RequestPdu = 'get' | 'getnext' | 'getbulk' | 'set';

/** One request the agent accepted the community of (waiting for its ACL verdict or its configure result). */
interface Pending {
  readonly ev: Datagram;
  readonly community: SnmpCommunityConfig;
  /** @since P3c Present only for a USM request; the synthetic community never leaves the daemon. */
  readonly v3?: { readonly user: SnmpConfiguredUser; readonly msgId: number };
  readonly pdu: RequestPdu;
  readonly requestId: number;
  readonly varbinds: readonly SnmpVarbind[];
  readonly nonRepeaters: number;
  readonly maxRepetitions: number;
}

const ERROR_OF: Readonly<Record<MibSetError, number>> = Object.freeze({
  notWritable: SNMP_ERROR_STATUS.notWritable,
  wrongType: SNMP_ERROR_STATUS.wrongType,
  wrongValue: SNMP_ERROR_STATUS.wrongValue,
  noAccess: SNMP_ERROR_STATUS.noAccess,
});

/** Create the SNMP agent ([S33]; silent until a `snmp-server community` line). */
export function createSnmpAgent(): Process {
  const ring: DebugEvent[] = [];
  /** acl.check token → the request waiting for its verdict. */
  const checking = new Map<string, Pending>();
  /** configure token → the SET waiting for its config.result. */
  const setting = new Map<string, Pending>();
  /** The virtual interfaces in the order of their first creation since boot (removed ones kept). */
  const virtualSeen: PortId[] = [];
  const virtualKnown = new Set<PortId>();
  let cfg: SnmpAgentConfig = { communities: [], location: '', contact: '', hosts: [], traps: [] };
  let listening = false;
  let bootAt = 0;
  let coldStartPending: SnmpTrapHostConfig[] = [];
  let nextToken = 0;
  let trapRequestId = 0;
  let v3 = readSnmpV3Config({ key: '', args: [], children: [] });
  const usm = createSnmpUsm();
  let privacySerial = 0;
  const reports = new Map<UsmError, number>();
  const clock = (ctx: ProcessCtx) => ({ id: snmpEngineId(ctx.deviceId), boots: Math.min(0x7ffffffe, Math.floor(bootAt / SEC) + 1), time: Math.floor((ctx.now - bootAt) / SEC) });
  const counters = {
    inPkts: 0,
    outPkts: 0,
    malformed: 0,
    badVersions: 0,
    badCommunityNames: 0,
    aclDenied: 0,
    getRequests: 0,
    getNexts: 0,
    getBulks: 0,
    setRequests: 0,
    traps: 0,
  };

  function debug(ctx: ProcessCtx, message: string, data?: Record<string, unknown>): void {
    ctx.debug(SNMP_AGENT_DEBUG, message, data);
    const ev: DebugEvent = data
      ? { at: ctx.now, device: ctx.deviceId, process: NAME, category: SNMP_AGENT_DEBUG, message, data }
      : { at: ctx.now, device: ctx.deviceId, process: NAME, category: SNMP_AGENT_DEBUG, message };
    ring.push(ev);
    if (ring.length > DEBUG_RING) ring.splice(0, ring.length - DEBUG_RING);
  }

  /** Note the virtual interfaces that exist now and were not seen yet (port order among the new ones). */
  function noteVirtual(ctx: ProcessCtx): void {
    for (const view of ctx.ports.values()) {
      if (view.spec.kind !== 'virtual' || virtualKnown.has(view.id)) continue;
      virtualKnown.add(view.id);
      virtualSeen.push(view.id);
    }
  }

  /** The two lists of the shared interface index (device/if-index.ts), as the device runtime keeps them. */
  function ifSource(ctx: ProcessCtx): IfIndexSource {
    if (ctx.ifIndexSource !== undefined) return ctx.ifIndexSource();
    noteVirtual(ctx);
    const physical: PortId[] = [];
    for (const view of ctx.ports.values()) if (view.spec.kind !== 'virtual' && !NOT_AN_INTERFACE.has(view.spec.kind)) physical.push(view.id);
    return { physical, virtual: virtualSeen };
  }

  /** What the MIB readers need, read from the device now; `override` replaces one port's oper state (a link change). */
  function deviceView(ctx: ProcessCtx, override?: { port: PortId; up: boolean }): MibDeviceView {
    const interfaces: MibInterfaceView[] = [];
    for (const [port, ifIndex] of ifIndexTable(ifSource(ctx))) {
      const view = ctx.ports.get(port);
      if (view === undefined) continue; // removed since boot: it keeps its number, but is not listed
      interfaces.push(interfaceView(view, ifIndex, override?.port === port ? override.up : undefined));
    }
    const index = snmpModelIndex(ctx.model.type);
    return {
      sysDescr: mibSysDescr(ctx.model.model, ctx.runningImage?.()?.version ?? ctx.model.storage?.image.version ?? SNMP_AGENT_NFOS_VERSION),
      sysObjectId: index !== undefined ? mibSysObjectId(index) : '0.0',
      upTime: Math.floor(Math.max(0, ctx.now - bootAt) / CENTISECOND_NS),
      contact: cfg.contact,
      name: ctx.hostname,
      location: cfg.location,
      routes: ipForwardingEnabled(ctx),
      interfaces,
    };
  }

  const toUdp = (req: Extract<Action, { type: 'request' }>['req']): Action => ({ type: 'request', to: 'udp', req });

  /** One SNMP message from the agent's socket. */
  function message(dst: IpAddress, port: number, fields: Fields, src?: IpAddress): Action {
    counters.outPkts++;
    const req: Extract<Action, { type: 'request' }>['req'] & { kind: 'udp.send' } = {
      kind: 'udp.send', socket: SNMP_AGENT_SOCKET, dst, dstPort: port, app: [{ proto: 'snmp', fields }],
    };
    if (src !== undefined) req.src = src;
    return toUdp(req);
  }

  /** Open or close the agent's socket to follow the configuration. */
  function sync(ctx: ProcessCtx): Action[] {
    cfg = snmpAgentConfigOf(ctx.config.root);
    v3 = readSnmpV3Config(ctx.config.root);
    const want = cfg.communities.length > 0 || v3.users.some((u) => v3.groups.some((g) => g.name === u.group));
    if (!want) coldStartPending = [];
    if (want === listening) return [];
    listening = want;
    if (want) {
      debug(ctx, `serving SNMP on UDP ${UDP_PORT_SNMP}`, { socket: SNMP_AGENT_SOCKET });
      return [toUdp({ kind: 'udp.open', owner: NAME, socket: SNMP_AGENT_SOCKET, family: 4, localAddr: '0.0.0.0', localPort: UDP_PORT_SNMP })];
    }
    debug(ctx, 'stopped serving SNMP', { socket: SNMP_AGENT_SOCKET });
    checking.clear();
    return [toUdp({ kind: 'udp.close', socket: SNMP_AGENT_SOCKET })];
  }

  // ── traps ──

  /** One trap to every configured host that has a route; `ifIndex` for a link trap. */
  function trap(ctx: ProcessCtx, kind: MibTrapName, view: MibDeviceView, ifIndex?: number, hosts: readonly SnmpTrapHostConfig[] = cfg.hosts): Action[] {
    if (!listening || !cfg.traps.includes(kind) || cfg.hosts.length === 0) return [];
    const varbinds = snmpVarbindsText(mibTrapVarbinds(view, kind, ifIndex) as MibVarbind[]);
    const out: Action[] = [];
    for (const host of hosts) {
      if (ctx.sourceFor(host.address) === undefined) {
        debug(ctx, `${kind} trap not sent to ${host.address}: no route`, { trap: kind, host: host.address });
        continue;
      }
      trapRequestId++;
      counters.traps++;
      debug(ctx, `sent ${kind} trap to ${host.address}${ifIndex !== undefined ? ` (ifIndex ${ifIndex})` : ''}`, { trap: kind, host: host.address, requestId: trapRequestId });
      out.push(message(host.address, UDP_PORT_SNMP_TRAP, {
        version: SNMP_VERSION.v2c, community: host.community, pdu: 'trap', requestId: trapRequestId, errorStatus: 0, errorIndex: 0, varbinds,
      }));
    }
    return out;
  }

  /** The boot's coldStart, once a host can be reached. */
  function coldStart(ctx: ProcessCtx): Action[] {
    if (coldStartPending.length === 0) return [];
    if (!listening || !cfg.traps.includes('coldStart') || cfg.hosts.length === 0) {
      coldStartPending = [];
      return [];
    }
    const ready: SnmpTrapHostConfig[] = [];
    coldStartPending = coldStartPending.filter((host) => {
      if (!cfg.hosts.some((h) => h.address === host.address && h.community === host.community)) return false;
      if (ctx.sourceFor(host.address) === undefined) return true;
      ready.push(host);
      return false;
    });
    return ready.length === 0 ? [] : trap(ctx, 'coldStart', deviceView(ctx), undefined, ready);
  }

  // ── requests ──

  function respond(ctx: ProcessCtx, p: Pending, errorStatus: number, errorIndex: number, varbinds: readonly SnmpVarbind[]): Action[] {
    const src = isIpv4(p.ev.to) && ctx.ownAddress(p.ev.to) !== undefined ? p.ev.to : undefined;
    const fields = {
      version: SNMP_VERSION.v2c, community: p.community.name, pdu: 'response', requestId: p.requestId, errorStatus, errorIndex, varbinds: snmpVarbindsText(varbinds),
    };
    return [message(p.ev.from, p.ev.fromPort, p.v3 === undefined ? fields : usm.protect({ ...fields, msgId: p.v3.msgId }, p.v3.user, clock(ctx), ++privacySerial), src)];
  }

  function report(ctx: ProcessCtx, ev: Datagram, fields: Fields, error: UsmError): Action[] {
    if (typeof fields.msgFlags !== 'number' || (fields.msgFlags & 4) === 0) return [];
    const count = ((reports.get(error) ?? 0) + 1) >>> 0; reports.set(error, count);
    const c = clock(ctx);
    debug(ctx, `USM ${error} from ${ev.from}`, { from: ev.from });
    return [message(ev.from, ev.fromPort, {
      version: SNMP_VERSION.v3, msgId: typeof fields.msgId === 'number' ? fields.msgId : 0, msgFlags: 0,
      engineId: c.id, engineBoots: c.boots, engineTime: c.time, userName: '', contextEngineId: c.id,
      pdu: 'report', requestId: typeof fields.requestId === 'number' ? fields.requestId : 0,
      varbinds: snmpVarbindsText([{ oid: USM_ERRORS[error], value: { type: 'counter32', value: count } }]),
    }, isIpv4(ev.to) && ctx.ownAddress(ev.to) !== undefined ? ev.to : undefined)];
  }

  function serve(ctx: ProcessCtx, p: Pending): Action[] {
    switch (p.pdu) {
      case 'get': {
        counters.getRequests++;
        const view = deviceView(ctx);
        return respond(ctx, p, 0, 0, p.varbinds.map((vb) => ({ oid: vb.oid.replace(/^\./, ''), value: mibGet(view, vb.oid) })));
      }
      case 'getnext': {
        counters.getNexts++;
        const view = deviceView(ctx);
        return respond(ctx, p, 0, 0, p.varbinds.map((vb) => mibGetNext(view, vb.oid)));
      }
      case 'getbulk': {
        counters.getBulks++;
        const view = deviceView(ctx);
        return respond(ctx, p, 0, 0, mibGetBulk(view, p.varbinds.map((vb) => vb.oid), p.nonRepeaters, p.maxRepetitions));
      }
      case 'set':
        counters.setRequests++;
        return set(ctx, p);
    }
  }

  function set(ctx: ProcessCtx, p: Pending): Action[] {
    if (p.community.access !== 'rw') {
      debug(ctx, `set from ${p.ev.from} refused: the community is read-only`, { from: p.ev.from });
      return respond(ctx, p, SNMP_ERROR_STATUS.noAccess, 1, p.varbinds);
    }
    const view = deviceView(ctx);
    const lines: string[] = [];
    for (let i = 0; i < p.varbinds.length; i++) {
      const vb = p.varbinds[i] as SnmpVarbind;
      const plan = planMibSet(view, vb.oid, vb.value);
      if (!plan.ok) {
        debug(ctx, `set from ${p.ev.from} refused: ${plan.error} at ${vb.oid}`, { from: p.ev.from, error: plan.error, index: i + 1 });
        return respond(ctx, p, ERROR_OF[plan.error], i + 1, p.varbinds);
      }
      lines.push(...plan.lines);
    }
    if (lines.length === 0) return respond(ctx, p, 0, 0, p.varbinds);
    nextToken++;
    const token = `snmp:${nextToken}`;
    setting.set(token, p);
    debug(ctx, `set from ${p.ev.from}: ${lines.map((l) => l.trim()).join('; ')}`, { from: p.ev.from, token });
    return [{ type: 'configure', token, lines, indentation: true, origin: { via: 'snmp', address: p.ev.from } }];
  }

  function onDatagram(ctx: ProcessCtx, ev: Datagram): Action[] {
    if (ev.socket !== SNMP_AGENT_SOCKET || !listening) return [];
    counters.inPkts++;
    const layer = snmpCodec.decode(ev.data, 0, ev.data.length);
    let f = layer.fields;
    if (layer.error !== undefined || f.malformed === true) {
      counters.malformed++;
      debug(ctx, `dropped a malformed message from ${ev.from}:${ev.fromPort}${layer.error !== undefined ? ` (${layer.error})` : ''}`, { from: ev.from });
      return [];
    }
    let security: Pending['v3'];
    if (f.version === SNMP_VERSION.v3) {
      const c = clock(ctx);
      if (!sameSnmpBytes(f.engineId, c.id)) return report(ctx, ev, f, 'unknownEngineId');
      const user = v3.users.find((u) => u.name === f.userName), group = v3.groups.find((g) => g.name === user?.group);
      if (user === undefined || group === undefined) return report(ctx, ev, f, 'unknownUserName');
      const flags = typeof f.msgFlags === 'number' ? f.msgFlags : 0, rank = flags & 3;
      if (rank < (group.level === 'priv' ? 3 : group.level === 'auth' ? 1 : 0)) return report(ctx, ev, f, 'unsupportedSecurityLevel');
      const opened = usm.open(ev.data, f, user);
      if (!opened.ok) return report(ctx, ev, f, opened.error);
      if (rank !== 0 && (f.engineBoots !== c.boots || typeof f.engineTime !== 'number' || Math.abs(f.engineTime - c.time) > 150)) return report(ctx, ev, f, 'notInTimeWindow');
      const level = rank === 3 ? 'authPriv' : rank === 1 ? 'authNoPriv' : 'noAuthNoPriv';
      security = { user: { ...user, level }, msgId: typeof f.msgId === 'number' ? f.msgId : 0 };
      f = opened.fields;
    } else if (f.version !== SNMP_VERSION.v2c) {
      counters.badVersions++;
      debug(ctx, `dropped an SNMP ${f.version === SNMP_VERSION.v1 ? 'v1' : f.version === SNMP_VERSION.v3 ? 'v3' : 'unknown-version'} message from ${ev.from}: this agent answers v2c`, { from: ev.from, version: f.version });
      return [];
    }
    const pdu = f.pdu;
    if (pdu !== 'get' && pdu !== 'getnext' && pdu !== 'getbulk' && pdu !== 'set') {
      debug(ctx, `ignored a ${String(pdu)} PDU from ${ev.from}`, { from: ev.from });
      return [];
    }
    const name = typeof f.community === 'string' ? f.community : '';
    const community: SnmpCommunityConfig | undefined = security === undefined ? cfg.communities.find((c) => c.name === name) : { name: '', access: 'rw' };
    if (community === undefined) {
      counters.badCommunityNames++;
      debug(ctx, `unknown community from ${ev.from}: not answered`, { from: ev.from });
      return trap(ctx, 'authenticationFailure', deviceView(ctx));
    }
    let varbinds: SnmpVarbind[];
    try {
      varbinds = parseSnmpVarbinds(typeof f.varbinds === 'string' ? f.varbinds : '');
    } catch {
      counters.malformed++;
      return [];
    }
    const num = (v: FieldValue | undefined): number => (typeof v === 'number' ? v : 0);
    const p: Pending = {
      ev, community, pdu, requestId: num(f.requestId), varbinds,
      nonRepeaters: pdu === 'getbulk' ? num(f.nonRepeaters) : 0,
      maxRepetitions: pdu === 'getbulk' ? num(f.maxRepetitions) : 0,
      ...(security === undefined ? {} : { v3: security }),
    };
    if (community.acl !== undefined && ctx.model.processes.includes('acl') && isIpv4(ev.from) && isIpv4(ev.to)) {
      nextToken++;
      const token = `acl:${nextToken}`;
      checking.set(token, p);
      const tuple: PacketTuple = { family: 4, proto: IPPROTO_UDP, src: ev.from, dst: ev.to, srcPort: ev.fromPort, dstPort: UDP_PORT_SNMP };
      return [{ type: 'request', to: 'acl', req: { kind: 'acl.check', family: 4, list: community.acl, tuple, token, owner: NAME } }];
    }
    return serve(ctx, p);
  }

  function onVerdict(ctx: ProcessCtx, ev: Extract<ProcessEvent, { kind: 'acl.verdict' }>): Action[] {
    const p = checking.get(ev.token);
    if (p === undefined) return [];
    checking.delete(ev.token);
    if (!listening) return [];
    if (ev.action === 'deny') {
      counters.aclDenied++;
      debug(ctx, `access list ${p.community.acl ?? ''} denied ${p.ev.from}: dropped`, { from: p.ev.from, list: p.community.acl, seq: ev.seq });
      return [];
    }
    return serve(ctx, p);
  }

  function onConfigResult(ctx: ProcessCtx, ev: Extract<ProcessEvent, { kind: 'config.result' }>): Action[] {
    const p = setting.get(ev.token);
    if (p === undefined) return [];
    setting.delete(ev.token);
    const refused = ev.result.lines.some((l) => !l.ok);
    if (refused) debug(ctx, `set from ${p.ev.from}: a line was not accepted`, { from: p.ev.from, token: ev.token });
    if (!listening) return [];
    return refused ? respond(ctx, p, SNMP_ERROR_STATUS.genErr, 1, p.varbinds) : respond(ctx, p, 0, 0, p.varbinds);
  }

  return {
    name: NAME,

    init(ctx): Action[] {
      bootAt = ctx.now;
      noteVirtual(ctx);
      const out = sync(ctx);
      coldStartPending = listening && cfg.traps.includes('coldStart') ? [...cfg.hosts] : [];
      return [...out, ...coldStart(ctx)];
    },

    onPdu(_ctx, pdu, port): Action[] {
      return [{ type: 'drop', pdu, reason: 'unsupported-protocol', detail: 'the SNMP agent takes datagrams from its udp socket', port }];
    },

    onConfig(ctx, delta): Action[] {
      noteVirtual(ctx);
      if (delta.context.length !== 0 || delta.line[0] !== 'snmp-server') return [];
      return sync(ctx);
    },

    onLinkChange(ctx, port, up): Action[] {
      if (!listening) return [];
      const out = coldStart(ctx);
      const ifIndex = ifIndexOf(ifSource(ctx), port);
      if (ifIndex === undefined || ctx.ports.get(port) === undefined) return out;
      const kind: MibTrapName = up ? 'linkUp' : 'linkDown';
      if (!cfg.traps.includes(kind) || cfg.hosts.length === 0) return out;
      return [...out, ...trap(ctx, kind, deviceView(ctx, { port, up }), ifIndex)];
    },

    onTimer(): Action[] {
      return [];
    },

    onEvent(ctx, ev: ProcessEvent): Action[] {
      switch (ev.kind) {
        case 'sock.datagram':
          return onDatagram(ctx, ev);
        case 'acl.verdict':
          return onVerdict(ctx, ev);
        case 'config.result':
          return onConfigResult(ctx, ev);
        case 'sock.error':
          if (ev.socket === SNMP_AGENT_SOCKET) {
            debug(ctx, `socket error ${ev.code}${ev.detail !== undefined ? ` (${ev.detail})` : ''}`, { code: ev.code });
            if (ev.code === 'addr-in-use') listening = false;
          }
          return [];
        default:
          return [];
      }
    },

    stateSnapshot(): StateView {
      return {
        process: NAME,
        state: {
          listening,
          communities: cfg.communities.map((c) => ({ ...c })),
          location: cfg.location,
          contact: cfg.contact,
          hosts: cfg.hosts.map((h) => ({ ...h })),
          traps: [...cfg.traps],
          counters: { ...counters },
          ...(v3.users.length === 0 ? {} : { users: v3.users.map((u) => ({ name: u.name, group: u.group, level: u.level })), usmReports: Object.fromEntries(reports) }),
        },
      };
    },

    debugEvents(): readonly DebugEvent[] {
      return ring;
    },
  };
}

