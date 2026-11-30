/** W4a acceptance: manager-to-agent operations over the real UDP transport. */
import { describe, expect, it } from 'vitest';
import type { HostAppRequest, Simulation } from '../src/contracts/simulation.js';
import type { SnmpResultEvent } from '../src/contracts/transport.js';
import type { ProcessCtx } from '../src/contracts/process.js';
import type { FieldValue } from '../src/contracts/pdu.js';
import type { SnmpTrapRow } from '../src/contracts/tables.js';
import { SEC } from '../src/contracts/time.js';
import { createSnmpAgent, SNMP_AGENT_SOCKET } from '../src/protocols/snmp-agent.js';
import { createSnmpManager, SNMP_MANAGER_MAX_JOBS } from '../src/protocols/snmp-manager.js';
import { snmpCodec, snmpVarbindsText } from '../src/pdu/codecs/snmp.js';
import { createStagedSimulation } from './staged.world.js';

const SYS_NAME = '1.3.6.1.2.1.1.5.0';
const IF_DESCR = '1.3.6.1.2.1.2.2.1.2';
type Fields = Record<string, FieldValue>;
const CONTEXTS = new WeakMap<Simulation, ProcessCtx>();
function world(traps = false, reply?: (fields: Fields) => Fields): Simulation {
  let managerCtx: ProcessCtx | undefined;
  const sim = createStagedSimulation({ seed: 33, stage: 'P3c', factories: {
    'snmp-agent': () => {
      const agent = createSnmpAgent();
      if (reply === undefined) return agent;
      return { ...agent, onEvent(ctx, ev) {
        if (ev.kind !== 'sock.datagram') return agent.onEvent!(ctx, ev);
        const incoming = snmpCodec.decode(ev.data, 0, ev.data.length).fields;
        return [{ type: 'request', to: 'udp', req: { kind: 'udp.send', socket: SNMP_AGENT_SOCKET, dst: ev.from, dstPort: ev.fromPort, app: [{ proto: 'snmp', fields: reply({ ...incoming, pdu: 'response', errorStatus: 0, errorIndex: 0 }) }] } }];
      } };
    },
    'snmp-manager': () => {
      const manager = createSnmpManager();
      return { ...manager, init(ctx) { managerCtx = ctx; return manager.init!(ctx); } };
    },
  } });
  sim.addDevice({ id: 'nms', type: 'server.nfserver', name: 'NMS', startupConfig: `hostname NMS\n!\ninterface GigabitEthernet0\n ip address 10.0.0.100 255.255.255.0\n!\n${traps ? 'service snmptrap on\n!\n' : ''}end\n` });
  sim.addDevice({ id: 'r1', type: 'router.nf2911', name: 'R1', startupConfig: `hostname R1\n!\ninterface GigabitEthernet0/0\n ip address 10.0.0.1 255.255.255.0\n no shutdown\n!\nsnmp-server community RO ro\n!\nsnmp-server community RW rw\n!\n${traps ? 'snmp-server host 10.0.0.100 version 2c TRAPS\n!\nsnmp-server enable traps snmp coldstart linkup linkdown\n!\n' : ''}end\n` });
  sim.addLink({ id: 'link', a: { device: 'r1', port: 'GigabitEthernet0/0' }, b: { device: 'nms', port: 'GigabitEthernet0' } });
  sim.runFor(100 * SEC);
  CONTEXTS.set(sim, managerCtx!);
  return sim;
}
interface State { pending: unknown[]; results: SnmpResultEvent[]; listening: boolean; counters: Record<string, number> }
const state = (sim: Simulation): State => sim.device('nms')!.processes.get('snmp-manager')!.stateSnapshot().state as unknown as State;
function ask(sim: Simulation, extra: Partial<Extract<HostAppRequest, { app: 'snmp' }>> = {}): SnmpResultEvent {
  const ticket = sim.hostRequest('nms', { app: 'snmp', op: 'get', target: '10.0.0.1', version: '2c', community: 'RO', oid: SYS_NAME, ...extra });
  sim.runFor(7 * SEC);
  return state(sim).results.find((r) => r.token === ticket.requestId)!;
}

describe('SNMP manager on real staged agent and UDP transport', () => {
  it('receives real link transitions and authentication failures, while a community ACL stays silent', () => {
    const sim = world(true);
    const initialTraps = sim.device('nms')!.tables.get<SnmpTrapRow>('snmp-traps')!.rows();
    expect(initialTraps.filter((r) => r.trap === 'coldStart')).toHaveLength(1);
    sim.addDevice({ id: 'host', type: 'pc.nfpc', name: 'HOST' });
    sim.addLink({ id: 'edge', a: { device: 'r1', port: 'GigabitEthernet0/1' }, b: { device: 'host', port: 'GigabitEthernet0' } });
    expect(sim.configure('r1', ['snmp-server enable traps snmp authentication', 'interface GigabitEthernet0/1', 'no shutdown']).ok).toBe(true);
    sim.runFor(5 * SEC);
    expect(sim.configure('r1', ['interface GigabitEthernet0/1', 'shutdown']).ok).toBe(true);
    sim.runFor(2 * SEC);
    const traps = () => sim.device('nms')!.tables.get<SnmpTrapRow>('snmp-traps')!.rows();
    expect(traps().slice(initialTraps.length).map((r) => r.trap)).toEqual(['linkUp', 'linkDown']);
    expect(ask(sim, { community: 'wrong' }).error).toBe('request timed out');
    expect(traps().some((r) => r.trap === 'authenticationFailure')).toBe(true);
    expect(sim.configure('r1', ['access-list 10 permit host 10.0.0.99', 'snmp-server community RO ro 10']).ok).toBe(true);
    const before = traps();
    expect(ask(sim).error).toBe('request timed out');
    expect(traps()).toEqual(before);
    const cli = sim.cli.open('r1', 'console'); sim.cli.exec(cli, 'enable'); sim.cli.exec(cli, 'configure terminal');
    expect(sim.cli.exec(cli, 'snmp-server host 10.0.0.100 version 1 TRAPS').error).toBeDefined();
  });
  it('stays silent until requested, then returns GET, exceptions and bounded GETBULK results to the GUI ticket', () => {
    const sim = world();
    expect(state(sim)).toMatchObject({ listening: false, pending: [], results: [], counters: { sent: 0 } });
    expect(ask(sim)).toMatchObject({ ok: true, varbinds: [{ oid: SYS_NAME, value: { type: 'octets', value: 'R1' } }] });
    expect(ask(sim, { oid: '1.3.6.1.4.1.32473.99.0' })).toMatchObject({ ok: true, varbinds: [{ value: { type: 'noSuchObject' } }] });
    const bulk = ask(sim, { op: 'getbulk', oid: '1.3.6.1.2.1', maxRepetitions: 5 });
    expect(bulk.ok).toBe(true);
    expect(bulk.varbinds).toHaveLength(5);
    const nonRepeater = ask(sim, { op: 'getbulk', oid: '1.3.6.1.2.1', maxRepetitions: 5, nonRepeaters: 1 });
    expect(nonRepeater.varbinds).toHaveLength(1);
    expect(state(sim).pending).toEqual([]);
  });

  it('walks the requested subtree in numeric OID order and stops on leaving it or at endOfMibView', () => {
    const sim = world();
    const walk = ask(sim, { op: 'walk', oid: IF_DESCR });
    expect(walk.ok).toBe(true);
    expect(walk.varbinds.map((r) => r.oid)).toEqual([1, 2, 3, 4].map((n) => `${IF_DESCR}.${n}`));
    expect(walk.varbinds.map((r) => r.value)).toEqual(['GigabitEthernet0/0', 'GigabitEthernet0/1', 'Serial0/0/0', 'Serial0/0/1'].map((value) => ({ type: 'octets', value })));
    expect(ask(sim, { op: 'walk', oid: '2.999' })).toMatchObject({ ok: true, varbinds: [] });
  });

  it('changes agent configuration through SET and preserves error names and indices for denied writes', () => {
    const sim = world();
    expect(ask(sim, { op: 'set', community: 'RO', value: { type: 'octets', value: 'Denied' } })).toMatchObject({ ok: false, error: 'noAccess', errorIndex: 1 });
    expect(ask(sim, { op: 'set', community: 'RW', value: { type: 'integer', value: 9 } })).toMatchObject({ ok: false, error: 'wrongType', errorIndex: 1 });
    expect(ask(sim, { op: 'set', community: 'RW', value: { type: 'octets', value: 'Campus' } }).ok).toBe(true);
    expect(ask(sim).varbinds[0]!.value).toEqual({ type: 'octets', value: 'Campus' });
  });

  it('retries twice at two-second intervals, finishes at six seconds, and leaves no pending job or socket', () => {
    const sim = world();
    const before = sim.now;
    const cursor = sim.trace(0).next;
    const answer = ask(sim, { community: 'wrong' });
    expect(answer).toMatchObject({ ok: false, error: 'request timed out', varbinds: [] });
    expect(state(sim)).toMatchObject({ pending: [], counters: { sent: 3, retries: 2, timeouts: 1 } });
    const sends = sim.trace(cursor).events.filter((e) => e.kind === 'pduCreated' && e.device === 'nms' && e.pdu.proto === 'snmp');
    expect(sends.map((e) => e.t - before)).toEqual([0, 2 * SEC, 4 * SEC]);
    const done = sim.trace(cursor).events.find((e) => e.kind === 'debug' && e.event.process === 'snmp-manager' && e.event.message.includes('request timed out'));
    expect(done!.t - before).toBe(6 * SEC);
    const sockets = sim.device('nms')!.processes.get('udp')!.stateSnapshot().state as { sockets: { id: string }[] };
    expect(sockets.sockets.some((s) => s.id.startsWith('snmp-manager#'))).toBe(false);
  });

  it('rejects malformed input and caps simultaneous operations without unbounded work', () => {
    const sim = world();
    expect(ask(sim, { oid: 'invalid' }).error).toBe('invalid OID');
    expect(ask(sim, { op: 'set' }).error).toBe('SET requires a typed value');
    expect(ask(sim, { op: 'getbulk', maxRepetitions: 100 }).ok).toBe(false);
    for (let n = 0; n <= SNMP_MANAGER_MAX_JOBS; n++) sim.hostRequest('nms', { app: 'snmp', op: 'get', target: '10.0.0.1', version: '2c', community: 'wrong', oid: SYS_NAME });
    expect(state(sim).pending).toHaveLength(SNMP_MANAGER_MAX_JOBS);
    expect(state(sim).results.at(-1)!.error).toBe('too many concurrent SNMP operations');
    sim.runFor(7 * SEC);
    expect(state(sim).pending).toEqual([]);
  });

  it('receives opt-in coldStart notifications and retains only the latest 64 traps', () => {
    const sim = world(true);
    const table = sim.device('nms')!.tables.get<SnmpTrapRow>('snmp-traps')!;
    expect(table.rows().some((r) => r.trap === 'coldStart')).toBe(true);
    for (let n = 0; n < 70; n++) {
      sim.device('r1')!.applyActions('sim', [{ type: 'request', to: 'udp', req: { kind: 'udp.send', socket: SNMP_AGENT_SOCKET, dst: '10.0.0.100', dstPort: 162, app: [{ proto: 'snmp', fields: { version: 1, community: 'TRAPS', pdu: 'trap', requestId: n + 1, varbinds: snmpVarbindsText([{ oid: '1.3.6.1.6.3.1.1.4.1.0', value: { type: 'oid', value: '1.3.6.1.6.3.1.1.5.3' } }]) } }] } }], sim.now);
      sim.runFor(SEC / 100);
    }
    const rows = table.rows();
    expect(rows).toHaveLength(64);
    expect(rows.every((r) => r.trap === 'linkDown' && r.from === '10.0.0.1' && r.community === 'TRAPS')).toBe(true);
    expect(rows.at(-1)!.seq - rows[0]!.seq).toBe(63);
    const nms = sim.device('nms')!;
    nms.applyActions('sim', [], sim.now);
    nms.applyConfigLine([], ['service', 'snmptrap', 'off'], false);
    expect(state(sim).listening).toBe(false);
  });

  it('keeps the trap listener bound after more than 162 operations', () => {
    const sim = world(true);
    for (let n = 0; n < 165; n++) expect(ask(sim).ok).toBe(true);
    expect(state(sim).listening).toBe(true);
    const sockets = sim.device('nms')!.processes.get('udp')!.stateSnapshot().state as { sockets: { id: string }[] };
    expect(sockets.sockets.filter((s) => s.id === 'snmp-manager#162')).toHaveLength(1);
  });

  it.each([
    ['get', '', 'invalid response varbinds'],
    ['get', snmpVarbindsText([{ oid: `${SYS_NAME}.1`, value: { type: 'octets', value: 'unrelated' } }]), 'invalid response varbinds'],
    ['getnext', snmpVarbindsText([{ oid: SYS_NAME, value: { type: 'octets', value: 'same' } }]), 'invalid response varbinds'],
    ['walk', snmpVarbindsText([{ oid: SYS_NAME, value: { type: 'octets', value: 'same' } }]), 'walk did not advance to a greater OID'],
    ['getbulk', snmpVarbindsText([1, 2, 3].map((n) => ({ oid: `${SYS_NAME}.${n}`, value: { type: 'integer' as const, value: n } }))), 'invalid response varbinds'],
  ] as const)('refuses a malformed successful %s response', (op, varbinds, error) => {
    const sim = world(false, (fields) => ({ ...fields, varbinds }));
    expect(ask(sim, { op, maxRepetitions: 2 })).toMatchObject({ ok: false, error });
    expect(state(sim).pending).toEqual([]);
  });

  it.each(['requestId', 'community'] as const)('ignores a response with a mismatched %s until the bounded timeout', (key) => {
    const sim = world(false, (fields) => ({ ...fields, [key]: key === 'requestId' ? 999 : 'another-community' }));
    expect(ask(sim)).toMatchObject({ ok: false, error: 'request timed out' });
    expect(state(sim).counters).toMatchObject({ sent: 3, ignored: 3 });
  });

  it('ignores unrelated and stale ICMP quotes but ends on an error about the active request', () => {
    const sim = world();
    const ticket = sim.hostRequest('nms', { app: 'snmp', op: 'get', target: '10.0.0.1', version: '2c', community: 'wrong', oid: SYS_NAME });
    sim.runFor(SEC);
    const ctx = CONTEXTS.get(sim)!;
    const nms = sim.device('nms')!;
    const socket = 'snmp-manager#op:1';
    const sendError = (dst: string, port: number, id: number) => {
      nms.applyActions('sim', [], sim.now);
      const pdu = ctx.newPdu([
        { proto: 'ipv4', fields: { src: '10.0.0.1', dst: '10.0.0.100', protocol: 1, ttl: 64 } },
        { proto: 'icmpv4', fields: { type: 3, code: 3 } },
        { proto: 'ipv4', fields: { src: '10.0.0.100', dst, protocol: 17, ttl: 64 } },
        { proto: 'udp', fields: { srcPort: 49152, dstPort: port } },
        { proto: 'snmp', fields: { version: 1, community: 'wrong', pdu: 'get', requestId: id, varbinds: snmpVarbindsText([{ oid: SYS_NAME, value: { type: 'null' } }]) } },
      ]);
      nms.applyActions('sim', [{ type: 'event', to: 'snmp-manager', ev: { kind: 'sock.error', socket, code: 'port-unreachable', icmp: { type: 3, code: 3, quotedDstPort: port, pdu } } }], sim.now);
    };
    sendError('10.0.0.99', 161, 1);
    sendError('10.0.0.1', 999, 1);
    sendError('10.0.0.1', 161, 99);
    expect(state(sim).pending).toHaveLength(1);
    sendError('10.0.0.1', 161, 1);
    expect(state(sim).pending).toEqual([]);
    expect(state(sim).results.find((r) => r.token === ticket.requestId)).toMatchObject({ ok: false, error: 'port-unreachable' });
  });

  it('completes an aborted terminal job once and ignores its late response and timer', () => {
    const sim = world();
    const ctx = CONTEXTS.get(sim)!;
    const nms = sim.device('nms')!;
    const manager = nms.processes.get('snmp-manager')!;
    const session = sim.cli.open('nms', 'console');
    nms.applyActions('sim', [{ type: 'request', to: 'snmp-manager', req: { kind: 'snmp.op', owner: 'cli', session, token: 'terminal', op: 'get', target: '10.0.0.1', version: '2c', community: 'wrong', oid: SYS_NAME } }], sim.now);
    sim.runFor(SEC);
    const abort = manager.onRequest!(ctx, { kind: 'job.abort', session });
    expect(abort.filter((a) => a.type === 'cliDone')).toEqual([{ type: 'cliDone', session }]);
    expect(abort.filter((a) => a.type === 'cliOutput')).toEqual([{ type: 'cliOutput', session, text: '% SNMP: operation cancelled\n' }]);
    nms.applyActions('snmp-manager', abort, sim.now);
    const fields = { version: 1, community: 'wrong', pdu: 'response', requestId: 1, errorStatus: 0, errorIndex: 0, varbinds: snmpVarbindsText([{ oid: SYS_NAME, value: { type: 'octets', value: 'late' } }]) };
    const pdu = ctx.newPdu([{ proto: 'ipv4', fields: { src: '10.0.0.1', dst: '10.0.0.100', protocol: 17, ttl: 64 } }, { proto: 'udp', fields: { srcPort: 161, dstPort: 49152 } }, { proto: 'snmp', fields }]);
    expect(manager.onEvent!(ctx, { kind: 'sock.datagram', socket: 'snmp-manager#op:1', from: '10.0.0.1', fromPort: 161, to: '10.0.0.100', iface: 'GigabitEthernet0', data: snmpCodec.encode(fields, new Uint8Array()), pdu })).toEqual([]);
    expect(manager.onTimer(ctx, 'snmp-req:snmp-manager#op:1')).toEqual([]);
    expect(state(sim).results.filter((r) => r.token === 'terminal')).toHaveLength(1);
  });
});
