/**
 * app.snmp-agent — [S33] the SNMP v2c agent (ARCHITECTURE-P3C §3.5, §4.1–§4.3, §5; §7 W2b svc, the agent item;
 * rulings RC6 (c), Q10 / legal L1–L2), on real worlds of `staged.world` at stage 'P3c' with the agent factory
 * (rule 13: the factory joins the registry at the W4b flip), against a FAKE manager: a tiny `snmp-manager` daemon on
 * the NF-SERVER that owns two UDP sockets (an ephemeral request socket and 162 for traps) and records every datagram
 * it receives, decoded with the W1b codec. The real manager is the W3a1 item.
 *
 *  • GET of the system group exact (sysDescr, sysObjectID `…32473.1.<model index>` (RC6 (c)), sysUpTime, sysName,
 *    sysLocation, sysContact, ifNumber, ipForwarding); the response leaves from the address the request went to;
 *  • the exceptions: noSuchObject, noSuchInstance, endOfMibView; a GETNEXT walk of ifDescr in ifIndex order, the
 *    loopback after the physical ports (`ifIndexOf`);
 *  • GETBULK with nonRepeaters and maxRepetitions, capped at SNMP_MAX_BULK;
 *  • an unknown community answers nothing (and draws authenticationFailure when enabled); the community ACL drops
 *    silently; v1 and malformed messages are dropped and counted;
 *  • SET: noAccess on a ro community; sysName / sysLocation / ifAdminStatus through configure with `origin {via:
 *    'snmp'}`; wrongType, notWritable, wrongValue at the failing index, nothing changed;
 *  • traps: linkDown / linkUp with ifIndex, ifAdminStatus, ifOperStatus; coldStart once at boot only when a host and
 *    the kind are configured at boot; no host, no trap; request ids count from 1;
 *  • the switch: `snmp-server community` wakes the dormant transport; the owner row (§4.3);
 *  • silence: `snmp-server host` and `enable traps` alone open nothing and send nothing;
 *  • the pure pieces: `snmpAgentConfigOf`, `snmpModelIndex`.
 */
import { describe, expect, it } from 'vitest';
import type { IpAddress } from '../src/contracts/addr.js';
import type { DeviceId, LinkId, ProcessName } from '../src/contracts/ids.js';
import { UDP_PORT_SNMP, UDP_PORT_SNMP_TRAP, type FieldValue, type PduView } from '../src/contracts/pdu.js';
import type { Action, Process, SnmpValue } from '../src/contracts/process.js';
import type { Simulation } from '../src/contracts/simulation.js';
import { SEC, type SimTime } from '../src/contracts/time.js';
import type { TraceEvent } from '../src/contracts/trace.js';
import type { ProcessEvent } from '../src/contracts/transport.js';
import { createConfigAst } from '../src/cli/config-ast.js';
import { MIB_ENTERPRISE_NUMBER, MIB_TRAP_OIDS, SNMP_MAX_BULK, mibSysDescr, mibSysObjectId } from '../src/automation/mib/model.js';
import { ALL_MODEL_INPUTS } from '../src/device/catalog/index.js';
import { imageHeader } from '../src/io/schema.js';
import { SNMP_ERROR_STATUS, SNMP_VERSION, parseSnmpVarbinds, snmpCodec, snmpVarbindsText, type SnmpVarbind } from '../src/pdu/codecs/snmp.js';
import { transportWakeLine } from '../src/protocols/ip-upper.js';
import { SNMP_AGENT_SOCKET, SNMP_TRAP_KINDS, createSnmpAgent, snmpAgentConfigOf, snmpModelIndex } from '../src/protocols/snmp-agent.js';
import { P3C_STORAGE, createStagedSimulation } from './staged.world.js';

const NMS = '10.0.0.100';
const R1 = '10.0.0.1';
const SW1 = '10.0.0.2';
const MGR: ProcessName = 'snmp-manager';
const REQ_SOCKET = 'snmp-manager#req';
const TRAP_SOCKET = 'snmp-manager#162';

const SYSTEM = '1.3.6.1.2.1.1';
const IF_ENTRY = '1.3.6.1.2.1.2.2.1';
const oid = {
  sysDescr: `${SYSTEM}.1.0`,
  sysObjectID: `${SYSTEM}.2.0`,
  sysUpTime: `${SYSTEM}.3.0`,
  sysContact: `${SYSTEM}.4.0`,
  sysName: `${SYSTEM}.5.0`,
  sysLocation: `${SYSTEM}.6.0`,
  ifNumber: '1.3.6.1.2.1.2.1.0',
  ifDescr: (i: number) => `${IF_ENTRY}.2.${i}`,
  ifAdminStatus: (i: number) => `${IF_ENTRY}.7.${i}`,
  ifOperStatus: (i: number) => `${IF_ENTRY}.8.${i}`,
  ipForwarding: '1.3.6.1.2.1.4.1.0',
  snmpTrapOID: '1.3.6.1.6.3.1.1.4.1.0',
};
const nul = (o: string): SnmpVarbind => ({ oid: o, value: { type: 'null' } });
const octets = (s: string): SnmpValue => ({ type: 'octets', value: s });
const integer = (n: number): SnmpValue => ({ type: 'integer', value: n });

// ── the fake manager ─────────────────────────────────────────────────────────

interface Received {
  readonly t: SimTime;
  readonly socket: string;
  readonly from: IpAddress;
  readonly fromPort: number;
  readonly fields: Record<string, FieldValue>;
}
const RECEIVED = new Map<DeviceId, Received[]>();

/** A manager that only listens: an ephemeral request socket and the trap socket, every datagram decoded and kept. */
function createFakeManager(): Process {
  const received: Received[] = [];
  const open = (socket: string, localPort?: number): Action => ({
    type: 'request', to: 'udp', req: { kind: 'udp.open', owner: MGR, socket, family: 4, localAddr: '0.0.0.0', ...(localPort !== undefined ? { localPort } : {}) },
  });
  return {
    name: MGR,
    init(ctx): Action[] {
      RECEIVED.set(ctx.deviceId, received);
      return [open(REQ_SOCKET), open(TRAP_SOCKET, UDP_PORT_SNMP_TRAP)];
    },
    onPdu(_ctx, pdu, port): Action[] {
      return [{ type: 'drop', pdu, reason: 'unsupported-protocol', port }];
    },
    onTimer: () => [],
    onConfig: () => [],
    onEvent(ctx, ev: ProcessEvent): Action[] {
      if (ev.kind === 'sock.datagram') received.push({ t: ctx.now, socket: ev.socket, from: ev.from, fromPort: ev.fromPort, fields: snmpCodec.decode(ev.data, 0, ev.data.length).fields });
      return [];
    },
    stateSnapshot: () => ({ process: MGR, state: { received: received.length } }),
    debugEvents: () => [],
  };
}

const FACTORIES = { 'snmp-agent': createSnmpAgent, [MGR]: createFakeManager };

function startup(sections: readonly (readonly string[])[]): string {
  const out: string[] = [];
  for (const s of sections) out.push(...s, '!');
  out.push('end', '');
  return out.join('\n');
}

interface WorldOpts {
  readonly r1Lines?: readonly (readonly string[])[];
  readonly sw1Lines?: readonly string[];
}
const LINKS = new WeakMap<Simulation, { readonly r1b: LinkId }>();

/** NMS 10.0.0.100 (NF-SERVER) — SW1 (NF-C2960, Vlan1 10.0.0.2) — R1 (NF-2911, Gi0/0 10.0.0.1; Gi0/1 also on SW1). */
function world(seed: number, opts: WorldOpts = {}): Simulation {
  const sim = createStagedSimulation({ seed, stage: 'P3c', factories: FACTORIES });
  sim.addDevice({
    id: 'nms', type: 'server.nfserver', name: 'NMS',
    startupConfig: startup([['hostname NMS'], ['interface GigabitEthernet0', ` ip address ${NMS} 255.255.255.0`], ['ip default-gateway 10.0.0.1']]),
  });
  sim.addDevice({
    id: 'r1', type: 'router.nf2911', name: 'R1',
    startupConfig: startup([
      ['hostname R1'],
      ['interface GigabitEthernet0/0', ` ip address ${R1} 255.255.255.0`, ' no shutdown'],
      ['interface GigabitEthernet0/1', ' description second link to SW1', ' no shutdown'],
      ...(opts.r1Lines ?? []),
    ]),
  });
  sim.addDevice({
    id: 'sw1', type: 'switch.nfc2960', name: 'SW1',
    startupConfig: startup([['hostname SW1'], ['interface Vlan1', ` ip address ${SW1} 255.255.255.0`, ' no shutdown'], ['ip default-gateway 10.0.0.1'], ...(opts.sw1Lines ?? []).map((l) => [l])]),
  });
  sim.addLink({ a: { device: 'nms', port: 'GigabitEthernet0' }, b: { device: 'sw1', port: 'FastEthernet0/1' } });
  sim.addLink({ a: { device: 'r1', port: 'GigabitEthernet0/0' }, b: { device: 'sw1', port: 'GigabitEthernet0/1' } });
  const r1b = sim.addLink({ a: { device: 'r1', port: 'GigabitEthernet0/1' }, b: { device: 'sw1', port: 'FastEthernet0/2' } });
  LINKS.set(sim, { r1b });
  // boot, then spanning tree's listening and learning on SW1's ports
  sim.runFor(100 * SEC);
  return sim;
}

const RO = 'snmp-server community NMS-RO ro';
const RW = 'snmp-server community NMS-RW rw';
const HOST = `snmp-server host ${NMS} version 2c NMS-TRAP`;

interface Request {
  readonly pdu: 'get' | 'getnext' | 'getbulk' | 'set';
  readonly community?: string;
  readonly varbinds: readonly SnmpVarbind[];
  readonly nonRepeaters?: number;
  readonly maxRepetitions?: number;
  readonly version?: number;
  readonly dst?: IpAddress;
}
let nextId = 1000;

/** One request from the fake manager's socket, run for a second; the response (if any) as the manager decoded it. */
function ask(sim: Simulation, req: Request): Received | undefined {
  const requestId = ++nextId;
  const fields: Record<string, FieldValue> = {
    version: req.version ?? SNMP_VERSION.v2c, community: req.community ?? 'NMS-RO', pdu: req.pdu, requestId, varbinds: snmpVarbindsText(req.varbinds),
  };
  if (req.pdu === 'getbulk') {
    fields.nonRepeaters = req.nonRepeaters ?? 0;
    fields.maxRepetitions = req.maxRepetitions ?? 0;
  }
  sim.device('nms')!.applyActions(MGR, [{ type: 'request', to: 'udp', req: { kind: 'udp.send', socket: REQ_SOCKET, dst: req.dst ?? R1, dstPort: UDP_PORT_SNMP, app: [{ proto: 'snmp', fields }] } }], sim.now);
  sim.runFor(1 * SEC);
  return RECEIVED.get('nms')!.find((r) => r.socket === REQ_SOCKET && r.fields.requestId === requestId);
}

const varbindsOf = (r: Received | undefined): SnmpVarbind[] => parseSnmpVarbinds(typeof r?.fields.varbinds === 'string' ? r.fields.varbinds : '');
const traps = (sim: Simulation, since = 0): Received[] => RECEIVED.get('nms')!.filter((r) => r.socket === TRAP_SOCKET && r.t >= since);
const trapName = (r: Received): string | undefined => varbindsOf(r).find((vb) => vb.oid === oid.snmpTrapOID)?.value.type === 'oid' ? (varbindsOf(r)[1]!.value as { value: string }).value : undefined;

interface AgentState {
  readonly listening: boolean;
  readonly communities: readonly { name: string; access: string; acl?: string }[];
  readonly hosts: readonly { address: string; community: string }[];
  readonly traps: readonly string[];
  readonly counters: {
    readonly inPkts: number;
    readonly outPkts: number;
    readonly malformed: number;
    readonly badVersions: number;
    readonly badCommunityNames: number;
    readonly aclDenied: number;
    readonly getRequests: number;
    readonly getNexts: number;
    readonly getBulks: number;
    readonly setRequests: number;
    readonly traps: number;
  };
}
const agent = (sim: Simulation, dev: DeviceId): AgentState => sim.device(dev)!.processes.get('snmp-agent')!.stateSnapshot().state as unknown as AgentState;
const udpSockets = (sim: Simulation, dev: DeviceId): { id: string }[] => ((sim.device(dev)!.processes.get('udp')!.stateSnapshot().state as { sockets: { id: string }[] }).sockets);

/** The SNMP fields of a UDP datagram built by `dev` since `cursor` (decoded from the UDP payload), with its ports. */
function snmpPackets(sim: Simulation, dev: DeviceId, cursor = 0): { t: SimTime; dstPort: number; fields: Record<string, FieldValue> }[] {
  const out: { t: SimTime; dstPort: number; fields: Record<string, FieldValue> }[] = [];
  for (const e of sim.trace(cursor).events) {
    if (e.kind !== 'pduCreated' || e.process !== 'udp' || e.device !== dev) continue;
    const p: PduView | undefined = sim.pdu(e.pdu.id);
    const udp = p?.layer('udp');
    if (p === undefined || udp === undefined) continue;
    const dstPort = p.get('udp.dstPort') as number;
    if (dstPort !== UDP_PORT_SNMP && dstPort !== UDP_PORT_SNMP_TRAP && (p.get('udp.srcPort') as number) !== UDP_PORT_SNMP) continue;
    const start = udp.offset + udp.headerLength;
    const end = udp.offset + udp.length - (udp.trailerLength ?? 0);
    out.push({ t: e.t, dstPort, fields: snmpCodec.decode(p.bytes, start, end - start).fields });
  }
  return out;
}

/** `shutdown` / `no shutdown` on `port` of `dev`, typed on a console session (so the change runs at the simulation clock). */
function shut(sim: Simulation, dev: DeviceId, port: string, down: boolean): void {
  const s = sim.cli.open(dev, 'console');
  for (const line of ['enable', 'configure terminal', `interface ${port}`, down ? 'shutdown' : 'no shutdown', 'end']) expect(sim.cli.exec(s, line).error).toBeUndefined();
  sim.cli.close(s);
}

/** The index RC6 (c) names: the model's 1-based position among the catalog's NF models. */
function expectedModelIndex(type: string): number {
  const nf = ALL_MODEL_INPUTS.filter((m) => m.model.startsWith('NF-')).map((m) => m.type);
  return nf.indexOf(type) + 1;
}

// ── GET and the exceptions ───────────────────────────────────────────────────

describe('app.snmp-agent: GET (§3.5 step 2)', () => {
  it('reports current forwarding and the image actually booted after an upgrade', () => {
    const sim = world(71, { r1Lines: [[RO]] });
    const r1 = sim.device('r1')!;
    const forwarding = () => varbindsOf(ask(sim, { pdu: 'get', varbinds: [nul(oid.ipForwarding)] }))[0]!.value;
    expect(forwarding()).toEqual(integer(1));
    expect(r1.applyConfigLine([], ['ip', 'routing'], true).ok).toBe(true);
    expect(forwarding()).toEqual(integer(2));
    expect(r1.applyConfigLine([], ['ip', 'routing'], false).ok).toBe(true);
    expect(forwarding()).toEqual(integer(1));
    r1.applyActions('sim', [{ type: 'storage', op: 'write', fs: 'flash', path: 'nf2900-15.9.bin', file: { content: imageHeader(40 * 1024 * 1024) } }], sim.now);
    expect(r1.applyConfigLine([], ['boot', 'system', 'flash:nf2900-15.9.bin'], false).ok).toBe(true);
    r1.saveConfig();
    r1.reload(sim.now);
    sim.runFor(100 * SEC);
    expect(r1.runningImage?.()?.version).toBe('15.9');
    expect(varbindsOf(ask(sim, { pdu: 'get', varbinds: [nul(oid.sysDescr)] }))[0]!.value).toEqual(octets(mibSysDescr('NF-2911', '15.9')));
  });
  it('serves the system group exactly, from the address the request was sent to', () => {
    const sim = world(1, { r1Lines: [[RO], ['snmp-server location Rack 4, row B'], ['snmp-server contact noc@example.net'], ['interface Loopback0', ' ip address 1.1.1.1 255.255.255.255']] });
    expect(agent(sim, 'r1').listening).toBe(true);
    expect(udpSockets(sim, 'r1').some((s) => s.id === SNMP_AGENT_SOCKET)).toBe(true);
    const r = ask(sim, { pdu: 'get', varbinds: [oid.sysDescr, oid.sysObjectID, oid.sysUpTime, oid.sysContact, oid.sysName, oid.sysLocation, oid.ifNumber, oid.ipForwarding].map(nul) });
    expect(r).toBeDefined();
    expect(r!.from).toBe(R1);
    expect(r!.fromPort).toBe(UDP_PORT_SNMP);
    expect(r!.fields).toMatchObject({ version: SNMP_VERSION.v2c, community: 'NMS-RO', pdu: 'response', errorStatus: 0, errorIndex: 0 });
    const vbs = varbindsOf(r);
    const index = expectedModelIndex('router.nf2911');
    expect(index).toBeGreaterThan(0);
    expect(snmpModelIndex('router.nf2911')).toBe(index);
    expect(vbs.map((vb) => vb.oid)).toEqual([oid.sysDescr, oid.sysObjectID, oid.sysUpTime, oid.sysContact, oid.sysName, oid.sysLocation, oid.ifNumber, oid.ipForwarding]);
    expect(vbs[0]!.value).toEqual(octets(mibSysDescr('NF-2911', P3C_STORAGE['router.nf2911']!.image.version)));
    expect(vbs[1]!.value).toEqual({ type: 'oid', value: mibSysObjectId(index) });
    expect((vbs[1]!.value as { value: string }).value).toBe(`1.3.6.1.4.1.${MIB_ENTERPRISE_NUMBER}.1.${index}`);
    const up = vbs[2]!.value as { type: string; value: number };
    expect(up.type).toBe('timeticks');
    expect(up.value).toBeGreaterThan(0);
    expect(up.value).toBeLessThanOrEqual(Math.floor(sim.now / 10_000_000));
    expect(vbs[3]!.value).toEqual(octets('noc@example.net'));
    expect(vbs[4]!.value).toEqual(octets('R1'));
    expect(vbs[5]!.value).toEqual(octets('Rack 4, row B'));
    expect(vbs[6]!.value).toEqual(integer(5)); // Gi0/0, Gi0/1, Se0/0/0, Se0/0/1, Loopback0 (no console)
    expect(vbs[7]!.value).toEqual(integer(1));
    expect(agent(sim, 'r1').counters).toMatchObject({ inPkts: 1, outPkts: 1, getRequests: 1 });
  });

  it('answers noSuchObject, noSuchInstance and endOfMibView', () => {
    const sim = world(2, { r1Lines: [[RO]] });
    const r = ask(sim, { pdu: 'get', varbinds: [nul('1.3.6.1.2.1.99.1.0'), nul(`${SYSTEM}.1.1`), nul(oid.ifDescr(99)), nul(oid.snmpTrapOID)] });
    expect(varbindsOf(r).map((vb) => vb.value.type)).toEqual(['noSuchObject', 'noSuchInstance', 'noSuchInstance', 'noSuchObject']);
    const past = ask(sim, { pdu: 'getnext', varbinds: [nul('1.3.6.1.2.1.31.1.1.1.1.4'), nul('1.3.6.1.6')] });
    expect(varbindsOf(past)).toEqual([{ oid: '1.3.6.1.2.1.31.1.1.1.1.4', value: { type: 'endOfMibView' } }, { oid: '1.3.6.1.6', value: { type: 'endOfMibView' } }]);
  });

  it('a GETNEXT walk of ifDescr lists the interfaces in ifIndex order and leaves the column after the loopback', () => {
    const sim = world(3, { r1Lines: [[RO], ['interface Loopback0', ' ip address 1.1.1.1 255.255.255.255']] });
    const seen: SnmpVarbind[] = [];
    let cur = `${IF_ENTRY}.2`;
    for (let i = 0; i < 10; i++) {
      const vb = varbindsOf(ask(sim, { pdu: 'getnext', varbinds: [nul(cur)] }))[0]!;
      if (!vb.oid.startsWith(`${IF_ENTRY}.2.`)) {
        expect(vb.oid).toBe(`${IF_ENTRY}.3.1`); // ifType.1
        break;
      }
      seen.push(vb);
      cur = vb.oid;
    }
    expect(seen).toEqual([
      { oid: oid.ifDescr(1), value: octets('GigabitEthernet0/0') },
      { oid: oid.ifDescr(2), value: octets('GigabitEthernet0/1') },
      { oid: oid.ifDescr(3), value: octets('Serial0/0/0') },
      { oid: oid.ifDescr(4), value: octets('Serial0/0/1') },
      { oid: oid.ifDescr(5), value: octets('Loopback0') },
    ]);
    expect(agent(sim, 'r1').counters.getNexts).toBe(6);
  });

  it('GETBULK honours nonRepeaters and maxRepetitions and stops at SNMP_MAX_BULK varbinds', () => {
    const sim = world(4, { r1Lines: [[RO]] });
    const r = ask(sim, { pdu: 'getbulk', nonRepeaters: 1, maxRepetitions: 2, varbinds: [nul(`${SYSTEM}.1`), nul(`${IF_ENTRY}.2`), nul(`${IF_ENTRY}.7`)] });
    expect(r!.fields).toMatchObject({ pdu: 'response', errorStatus: 0, errorIndex: 0 });
    expect(varbindsOf(r)).toEqual([
      { oid: oid.sysDescr, value: octets(mibSysDescr('NF-2911', P3C_STORAGE['router.nf2911']!.image.version)) },
      { oid: oid.ifDescr(1), value: octets('GigabitEthernet0/0') },
      { oid: oid.ifAdminStatus(1), value: integer(1) },
      { oid: oid.ifDescr(2), value: octets('GigabitEthernet0/1') },
      { oid: oid.ifAdminStatus(2), value: integer(1) },
    ]);
    const big = ask(sim, { pdu: 'getbulk', nonRepeaters: 0, maxRepetitions: 100, varbinds: [nul('1.3.6.1.2.1')] });
    expect(varbindsOf(big)).toHaveLength(SNMP_MAX_BULK);
    expect(varbindsOf(big)[0]!.oid).toBe(oid.sysDescr);
    expect(agent(sim, 'r1').counters.getBulks).toBe(2);
  });
});

// ── communities, ACL, refused messages ───────────────────────────────────────

describe('app.snmp-agent: the community, the ACL and refused messages (§3.5 step 2, D10)', () => {
  it('an unknown community is answered by nothing; with traps enabled it draws authenticationFailure', () => {
    const sim = world(5, { r1Lines: [[RO], [HOST], ['snmp-server enable traps snmp authentication']] });
    const before = sim.now;
    expect(ask(sim, { pdu: 'get', community: 'public', varbinds: [nul(oid.sysName)] })).toBeUndefined();
    const t = traps(sim, before);
    expect(t).toHaveLength(1);
    expect(t[0]!.fields).toMatchObject({ version: SNMP_VERSION.v2c, community: 'NMS-TRAP', pdu: 'trap', errorStatus: 0, errorIndex: 0 });
    const vbs = varbindsOf(t[0]);
    expect(vbs.map((vb) => vb.oid)).toEqual([oid.sysUpTime, oid.snmpTrapOID]);
    expect(vbs[1]!.value).toEqual({ type: 'oid', value: MIB_TRAP_OIDS.authenticationFailure });
    expect(agent(sim, 'r1').counters).toMatchObject({ badCommunityNames: 1, traps: 1, outPkts: 1 });
  });

  it('without the authentication kind an unknown community draws nothing at all', () => {
    const sim = world(6, { r1Lines: [[RO], [HOST], ['snmp-server enable traps snmp linkdown linkup']] });
    const cursor = sim.trace(0).next;
    const sent = agent(sim, 'r1').counters.traps; // the boot's linkUp traps (link traps follow every oper change)
    expect(ask(sim, { pdu: 'get', community: 'public', varbinds: [nul(oid.sysName)] })).toBeUndefined();
    expect(snmpPackets(sim, 'r1', cursor)).toEqual([]);
    expect(agent(sim, 'r1').counters).toMatchObject({ badCommunityNames: 1, traps: sent });
  });

  it('the community access list: a deny is dropped silently, a permit is served', () => {
    const sim = world(7, { r1Lines: [['snmp-server community NMS-RO ro 10'], ['access-list 10 permit host 10.0.0.99']] });
    const cursor = sim.trace(0).next;
    expect(ask(sim, { pdu: 'get', varbinds: [nul(oid.sysName)] })).toBeUndefined();
    expect(snmpPackets(sim, 'r1', cursor)).toEqual([]);
    expect(agent(sim, 'r1').counters).toMatchObject({ aclDenied: 1, getRequests: 0 });
    sim.device('r1')!.applyConfigLine([], ['access-list', '10', 'permit', 'host', NMS], false);
    const r = ask(sim, { pdu: 'get', varbinds: [nul(oid.sysName)] });
    expect(varbindsOf(r)).toEqual([{ oid: oid.sysName, value: octets('R1') }]);
    expect(agent(sim, 'r1').counters).toMatchObject({ aclDenied: 1, getRequests: 1 });
  });

  it('a v1 message and a malformed message are dropped and counted', () => {
    const sim = world(8, { r1Lines: [[RO]] });
    const cursor = sim.trace(0).next;
    expect(ask(sim, { pdu: 'get', version: SNMP_VERSION.v1, varbinds: [nul(oid.sysName)] })).toBeUndefined();
    sim.device('nms')!.applyActions(MGR, [{ type: 'request', to: 'udp', req: { kind: 'udp.send', socket: REQ_SOCKET, dst: R1, dstPort: UDP_PORT_SNMP, data: new Uint8Array([0x30, 0x03, 0x02, 0x01]) } }], sim.now);
    sim.runFor(1 * SEC);
    expect(snmpPackets(sim, 'r1', cursor)).toEqual([]);
    expect(agent(sim, 'r1').counters).toMatchObject({ inPkts: 2, badVersions: 1, malformed: 1, outPkts: 0 });
    expect(sim.trace(cursor).events.filter((e) => e.kind === 'debug' && e.event.process === 'snmp-agent' && e.event.category === 'snmp')).toHaveLength(2);
  });
});

// ── SET ──────────────────────────────────────────────────────────────────────

describe('app.snmp-agent: SET through the configure seam (§3.5 step 3)', () => {
  it('a read-only community answers noAccess and changes nothing', () => {
    const sim = world(9, { r1Lines: [[RO]] });
    const r = ask(sim, { pdu: 'set', varbinds: [{ oid: oid.sysName, value: octets('HACKED') }] });
    expect(r!.fields).toMatchObject({ pdu: 'response', errorStatus: SNMP_ERROR_STATUS.noAccess, errorIndex: 1 });
    expect(sim.device('r1')!.running.render()).toContain('hostname R1');
  });

  it('sysName and ifAdminStatus become configuration with origin {via: snmp}', () => {
    const sim = world(10, { r1Lines: [[RW]] });
    const cursor = sim.trace(0).next;
    const r = ask(sim, { pdu: 'set', community: 'NMS-RW', varbinds: [{ oid: oid.sysName, value: octets('R1-SNMP') }, { oid: oid.ifAdminStatus(2), value: integer(2) }] });
    expect(r!.fields).toMatchObject({ pdu: 'response', community: 'NMS-RW', errorStatus: 0, errorIndex: 0 });
    expect(varbindsOf(r)).toEqual([{ oid: oid.sysName, value: octets('R1-SNMP') }, { oid: oid.ifAdminStatus(2), value: integer(2) }]);
    const text = sim.device('r1')!.running.render();
    expect(text).toContain('hostname R1-SNMP');
    expect(text).toMatch(/interface GigabitEthernet0\/1\n(?: .*\n)* shutdown\n/);
    const changes = sim.trace(cursor).events.filter((e): e is Extract<TraceEvent, { kind: 'configChange' }> => e.kind === 'configChange' && e.device === 'r1');
    expect(changes.length).toBeGreaterThanOrEqual(2);
    for (const c of changes) expect(c.origin).toEqual({ via: 'snmp', address: NMS });
    // the agent reads the new values back
    const back = ask(sim, { pdu: 'get', community: 'NMS-RW', varbinds: [nul(oid.sysName), nul(oid.ifAdminStatus(2)), nul(oid.ifOperStatus(2))] });
    expect(varbindsOf(back).map((vb) => vb.value)).toEqual([octets('R1-SNMP'), integer(2), integer(2)]);
    expect(agent(sim, 'r1').counters.setRequests).toBe(1);
  });

  it('SET sysLocation stores the headless CLI line and answers noError', () => {
    const sim = world(19, { r1Lines: [[RW], ['snmp-server location here']] });
    const r = ask(sim, { pdu: 'set', community: 'NMS-RW', varbinds: [{ oid: oid.sysLocation, value: octets('closet 2') }] });
    expect(r!.fields).toMatchObject({ pdu: 'response', errorStatus: SNMP_ERROR_STATUS.noError, errorIndex: 0 });
    expect(sim.device('r1')!.running.render()).toContain('snmp-server location closet 2');
    expect(agent(sim, 'r1').counters.setRequests).toBe(1);
  });

  it('wrongType, notWritable and wrongValue name the failing index and change nothing', () => {
    const sim = world(11, { r1Lines: [[RW], ['snmp-server location here']] });
    const wrongType = ask(sim, { pdu: 'set', community: 'NMS-RW', varbinds: [{ oid: oid.sysName, value: integer(5) }] });
    expect(wrongType!.fields).toMatchObject({ errorStatus: SNMP_ERROR_STATUS.wrongType, errorIndex: 1 });
    const notWritable = ask(sim, { pdu: 'set', community: 'NMS-RW', varbinds: [{ oid: oid.sysLocation, value: octets('there') }, { oid: oid.ifDescr(1), value: octets('x') }] });
    expect(notWritable!.fields).toMatchObject({ errorStatus: SNMP_ERROR_STATUS.notWritable, errorIndex: 2 });
    const wrongValue = ask(sim, { pdu: 'set', community: 'NMS-RW', varbinds: [{ oid: oid.ifAdminStatus(1), value: integer(3) }] });
    expect(wrongValue!.fields).toMatchObject({ errorStatus: SNMP_ERROR_STATUS.wrongValue, errorIndex: 1 });
    const text = sim.device('r1')!.running.render();
    expect(text).toContain('hostname R1');
    expect(text).toContain('snmp-server location here');
    expect(text).not.toMatch(/interface GigabitEthernet0\/[01]\n(?: .*\n)* shutdown\n/); // the serial lines are shut by default
  });
});

// ── traps ────────────────────────────────────────────────────────────────────

describe('app.snmp-agent: traps (§3.5 step 4)', () => {
  it('linkDown and linkUp carry ifIndex, ifAdminStatus and ifOperStatus; request ids count from 1', () => {
    const sim = world(12, { r1Lines: [[RO], [HOST], ['snmp-server enable traps snmp linkdown linkup']] });
    expect(traps(sim)).toEqual([]); // the boot's linkUp traps left while SW1's ports were still listening
    const sent = agent(sim, 'r1').counters.traps;
    expect(snmpPackets(sim, 'r1').filter((p) => p.dstPort === UDP_PORT_SNMP_TRAP).map((p) => p.fields.requestId)).toEqual(Array.from({ length: sent }, (_, i) => i + 1));
    const before = sim.now;
    shut(sim, 'r1', 'GigabitEthernet0/1', true);
    sim.runFor(2 * SEC);
    shut(sim, 'r1', 'GigabitEthernet0/1', false);
    sim.runFor(5 * SEC);
    const t = traps(sim, before);
    expect(t.map(trapName)).toEqual([MIB_TRAP_OIDS.linkDown, MIB_TRAP_OIDS.linkUp]);
    expect(t.map((r) => r.fields.requestId)).toEqual([sent + 1, sent + 2]);
    expect(t[0]!.fields).toMatchObject({ community: 'NMS-TRAP', pdu: 'trap' });
    expect(t[0]!.fromPort).toBe(UDP_PORT_SNMP);
    expect(varbindsOf(t[0]).slice(2)).toEqual([{ oid: `${IF_ENTRY}.1.2`, value: integer(2) }, { oid: oid.ifAdminStatus(2), value: integer(2) }, { oid: oid.ifOperStatus(2), value: integer(2) }]);
    expect(varbindsOf(t[1]).slice(2)).toEqual([{ oid: `${IF_ENTRY}.1.2`, value: integer(2) }, { oid: oid.ifAdminStatus(2), value: integer(1) }, { oid: oid.ifOperStatus(2), value: integer(1) }]);
    expect(agent(sim, 'r1').counters.traps).toBe(sent + 2);
  });

  it('delivers coldStart once to each receiver as its separate link becomes reachable', () => {
    const sim = createStagedSimulation({ seed: 72, stage: 'P3c', factories: FACTORIES });
    sim.addDevice({ id: 'r1', type: 'router.nf2911', name: 'R1', startupConfig: startup([
      ['hostname R1'], [RO], ['snmp-server enable traps snmp coldstart'],
      ['snmp-server host 10.0.1.100 version 2c NMS-TRAP'], ['snmp-server host 10.0.2.100 version 2c NMS-TRAP'],
      ['interface GigabitEthernet0/0', ' ip address 10.0.1.1 255.255.255.0', ' no shutdown'],
      ['interface GigabitEthernet0/1', ' ip address 10.0.2.1 255.255.255.0', ' no shutdown'],
    ]) });
    for (const [id, subnet, port] of [['nms', 1, 'GigabitEthernet0/0'], ['nms2', 2, 'GigabitEthernet0/1']] as const) {
      sim.addDevice({ id, type: 'server.nfserver', name: id, startupConfig: startup([
        [`hostname ${id}`], ['interface GigabitEthernet0', ` ip address 10.0.${subnet}.100 255.255.255.0`],
      ]) });
      sim.addLink({ a: { device: id, port: 'GigabitEthernet0' }, b: { device: 'r1', port } });
    }
    sim.runFor(100 * SEC);
    const cold = (id: string) => RECEIVED.get(id)!.filter((r) => r.socket === TRAP_SOCKET && trapName(r) === MIB_TRAP_OIDS.coldStart);
    expect(cold('nms')).toHaveLength(1);
    expect(cold('nms2')).toHaveLength(1);
    shut(sim, 'r1', 'GigabitEthernet0/1', true);
    shut(sim, 'r1', 'GigabitEthernet0/1', false);
    sim.runFor(10 * SEC);
    expect(cold('nms')).toHaveLength(1);
    expect(cold('nms2')).toHaveLength(1);
  });

  it('coldStart goes once at boot, only with a host and the kind configured at boot', () => {
    const sim = world(13, { r1Lines: [[RO], [HOST], ['snmp-server enable traps snmp coldstart']] });
    const cold = snmpPackets(sim, 'r1').filter((p) => p.dstPort === UDP_PORT_SNMP_TRAP);
    expect(cold).toHaveLength(1);
    const vbs = parseSnmpVarbinds(cold[0]!.fields.varbinds as string);
    expect(vbs).toHaveLength(2);
    expect(vbs[1]!.value).toEqual({ type: 'oid', value: MIB_TRAP_OIDS.coldStart });
    expect(cold[0]!.fields.requestId).toBe(1);
    // never again: a link flap sends nothing (linkDown/linkUp are not enabled), and no second coldStart
    shut(sim, 'r1', 'GigabitEthernet0/1', true);
    sim.runFor(5 * SEC);
    expect(snmpPackets(sim, 'r1').filter((p) => p.dstPort === UDP_PORT_SNMP_TRAP)).toHaveLength(1);
    // configured after boot: no coldStart
    const late = world(14, { r1Lines: [[RO]] });
    late.device('r1')!.applyConfigLine([], HOST.split(' '), false);
    late.device('r1')!.applyConfigLine([], ['snmp-server', 'enable', 'traps'], false);
    late.runFor(5 * SEC);
    expect(snmpPackets(late, 'r1').filter((p) => p.dstPort === UDP_PORT_SNMP_TRAP)).toEqual([]);
  });

  it('without a host no trap leaves, whatever the kinds say', () => {
    const sim = world(15, { r1Lines: [[RO], ['snmp-server enable traps']] });
    expect(agent(sim, 'r1').traps).toEqual([...SNMP_TRAP_KINDS]);
    shut(sim, 'r1', 'GigabitEthernet0/1', true);
    sim.runFor(5 * SEC);
    expect(snmpPackets(sim, 'r1').filter((p) => p.dstPort === UDP_PORT_SNMP_TRAP)).toEqual([]);
    expect(agent(sim, 'r1').counters.traps).toBe(0);
  });
});

// ── the switch and the dormant transport (D22, §4.3) ─────────────────────────

describe('app.snmp-agent: a managed switch', () => {
  it('`snmp-server community` wakes the dormant transport and the switch answers (ipForwarding 2)', () => {
    const sim = world(16, { sw1Lines: [RO] });
    const r = ask(sim, { pdu: 'get', dst: SW1, varbinds: [nul(oid.sysName), nul(oid.ipForwarding), nul(oid.ifNumber)] });
    expect(r).toBeDefined();
    expect(r!.from).toBe(SW1);
    const physical = sim.device('sw1')!.model.ports.filter((p) => p.kind !== 'console' && p.kind !== 'usb').length;
    expect(varbindsOf(r).map((vb) => vb.value)).toEqual([octets('SW1'), integer(2), integer(physical + 1)]); // + Vlan1
    const vlan = varbindsOf(ask(sim, { pdu: 'get', dst: SW1, varbinds: [nul(oid.ifDescr(physical + 1))] }));
    expect(vlan).toEqual([{ oid: oid.ifDescr(physical + 1), value: octets('Vlan1') }]);
  });

  it('`snmp-server community` is a DORMANT_TRANSPORT_OWNERS line; `snmp-server host` alone is not (§4.3)', () => {
    const ast = createConfigAst();
    ast.set([], HOST.split(' '));
    expect(transportWakeLine(ast.root)).toBeUndefined();
    ast.set([], RO.split(' '));
    expect(transportWakeLine(ast.root)?.service).toBe('snmp-agent');
  });
});

// ── silence (§4.3) ───────────────────────────────────────────────────────────

describe('app.snmp-agent: silence', () => {
  it('without a community line: no socket, no trap, no debug line in 600 s, even with host and trap lines', () => {
    const sim = world(17, { r1Lines: [[HOST], ['snmp-server enable traps']], sw1Lines: [HOST] });
    sim.runFor(500 * SEC);
    for (const dev of ['r1', 'sw1']) {
      expect(sim.device(dev)!.processes.has('snmp-agent')).toBe(true);
      expect(agent(sim, dev)).toMatchObject({ listening: false, communities: [], hosts: [{ address: NMS, community: 'NMS-TRAP' }] });
      expect(udpSockets(sim, dev).some((s) => s.id.startsWith('snmp-agent'))).toBe(false);
      expect(snmpPackets(sim, dev)).toEqual([]);
    }
    expect(sim.trace(0).events.some((e) => e.kind === 'debug' && e.event.process === 'snmp-agent')).toBe(false);
    expect(traps(sim)).toEqual([]);
    expect(ask(sim, { pdu: 'get', varbinds: [nul(oid.sysName)] })).toBeUndefined();
    expect(agent(sim, 'r1').counters.inPkts).toBe(0);
  });

  it('removing the last community line closes the socket', () => {
    const sim = world(18, { r1Lines: [[RO]] });
    sim.device('r1')!.applyConfigLine([], RO.split(' '), true);
    sim.runFor(1 * SEC);
    expect(agent(sim, 'r1').listening).toBe(false);
    expect(udpSockets(sim, 'r1').some((s) => s.id === SNMP_AGENT_SOCKET)).toBe(false);
    expect(ask(sim, { pdu: 'get', varbinds: [nul(oid.sysName)] })).toBeUndefined();
  });
});

// ── the pure pieces ──────────────────────────────────────────────────────────

describe('app.snmp-agent: snmpAgentConfigOf and snmpModelIndex', () => {
  it('reads the snmp-server lines: ro by default, the last line of a name wins, v1 and inform hosts are skipped', () => {
    const ast = createConfigAst();
    for (const l of [
      'snmp-server community A',
      'snmp-server community B rw 10',
      'snmp-server community A rw',
      'snmp-server location first floor',
      'snmp-server contact ops',
      'snmp-server host 10.0.0.100 version 2c T1',
      'snmp-server host 10.0.0.101 traps version 2c T2',
      'snmp-server host 10.0.0.102 version 1 T3',
      'snmp-server host 10.0.0.103 informs version 2c T4',
      'snmp-server host 10.0.0.104 T5',
      'snmp-server enable traps snmp linkup authentication',
    ]) ast.set([], l.split(' '));
    expect(snmpAgentConfigOf(ast.root)).toEqual({
      communities: [{ name: 'A', access: 'rw' }, { name: 'B', access: 'rw', acl: '10' }], // the AST keeps a name's place; its last line wins
      location: 'first floor',
      contact: 'ops',
      hosts: [{ address: '10.0.0.100', community: 'T1' }, { address: '10.0.0.101', community: 'T2' }, { address: '10.0.0.104', community: 'T5' }],
      traps: ['linkUp', 'authenticationFailure'],
    });
    const bare = createConfigAst();
    bare.set([], ['snmp-server', 'enable', 'traps']);
    expect(snmpAgentConfigOf(bare.root).traps).toEqual([...SNMP_TRAP_KINDS]);
    const snmp = createConfigAst();
    snmp.set([], ['snmp-server', 'enable', 'traps', 'snmp']);
    expect(snmpAgentConfigOf(snmp.root).traps).toEqual([...SNMP_TRAP_KINDS]);
    const other = createConfigAst();
    other.set([], ['snmp-server', 'enable', 'traps', 'ospf']);
    expect(snmpAgentConfigOf(other.root).traps).toEqual([]);
  });

  it('the model index is the position among the catalog’s NF models (RC6 (c))', () => {
    for (const m of ALL_MODEL_INPUTS) {
      if (m.model.startsWith('NF-')) expect(snmpModelIndex(m.type)).toBe(expectedModelIndex(m.type));
      else expect(snmpModelIndex(m.type)).toBeUndefined();
    }
    expect(snmpModelIndex('no.such')).toBeUndefined();
  });
});
