import { describe, expect, it } from 'vitest';
import type { FieldValue } from '../src/contracts/pdu.js';
import type { SnmpV3User } from '../src/contracts/process.js';
import type { HostAppRequest, Simulation } from '../src/contracts/simulation.js';
import type { SnmpResultEvent } from '../src/contracts/transport.js';
import { SEC } from '../src/contracts/time.js';
import { createSnmpAgent } from '../src/protocols/snmp-agent.js';
import { createSnmpManager } from '../src/protocols/snmp-manager.js';
import { snmpCodec, snmpVarbindsText } from '../src/pdu/codecs/snmp.js';
import { createSnmpUsm, snmpEngineId, USM_ERRORS } from '../src/protocols/snmp-usm.js';
import { createStagedSimulation } from './staged.world.js';

const OID = '1.3.6.1.2.1.1.5.0';
const USER: SnmpV3User = { name: 'monitor', level: 'authPriv', authProto: 'md5', authKey: 'auth-secret', privKey: 'priv-secret' };
type Request = Extract<HostAppRequest, { app: 'snmp' }>;
function world(switchAgent = false) {
  const incoming: Uint8Array[] = [];
  const sim = createStagedSimulation({ seed: 3633, stage: 'P3c', factories: { 'snmp-agent': () => {
    const agent = createSnmpAgent();
    return { ...agent, onEvent(ctx, ev) { if (ev.kind === 'sock.datagram') incoming.push(ev.data.slice()); return agent.onEvent!(ctx, ev); } };
  }, 'snmp-manager': createSnmpManager } });
  sim.addDevice({ id: 'nms', name: 'NMS', type: 'server.nfserver', startupConfig: 'hostname NMS\n!\ninterface GigabitEthernet0\n ip address 10.0.0.100 255.255.255.0\n!\nend\n' });
  sim.addDevice({ id: 'r', name: 'AGENT', type: switchAgent ? 'switch.nfc2960' : 'router.nf2911', startupConfig: switchAgent
    ? 'hostname AGENT\n!\ninterface Vlan1\n ip address 10.0.0.1 255.255.255.0\n no shutdown\n!\ninterface FastEthernet0/1\n switchport mode access\n spanning-tree portfast\n!\nend\n'
    : 'hostname AGENT\n!\ninterface GigabitEthernet0/0\n ip address 10.0.0.1 255.255.255.0\n no shutdown\n!\nend\n' });
  sim.addLink({ a: { device: 'nms', port: 'GigabitEthernet0' }, b: { device: 'r', port: switchAgent ? 'FastEthernet0/1' : 'GigabitEthernet0/0' } });
  sim.runFor(70 * SEC);
  expect(sim.configure('r', ['service password-encryption', 'snmp-server group OPS v3 noauth', 'snmp-server user monitor OPS v3 auth md5 auth-secret priv aes 128 priv-secret', 'snmp-server group PRIVATE v3 priv', 'snmp-server user locked PRIVATE v3 auth md5 auth-secret priv aes 128 priv-secret']).ok).toBe(true);
  return { sim, incoming };
}
function result(sim: Simulation, extra: Partial<Request> = {}) {
  const ticket = sim.hostRequest('nms', { app: 'snmp', version: '3', user: USER, op: 'get', target: '10.0.0.1', oid: OID, ...extra });
  sim.runFor(7 * SEC);
  const state = sim.device('nms')!.processes.get('snmp-manager')!.stateSnapshot().state;
  return (state['results'] as unknown as SnmpResultEvent[]).find((r) => r.token === ticket.requestId)!;
}
describe('SNMPv3 acceptance on real UDP, CLI, configuration and MIB', () => {
  it.each([false, true])('discovers a v3-only %s switch, reads and writes all security levels, hides authPriv bytes', (switchAgent) => {
    const { sim, incoming } = world(switchAgent);
    for (const level of ['noAuthNoPriv', 'authNoPriv', 'authPriv'] as const) {
      expect(result(sim, { user: { ...USER, level } })).toMatchObject({ ok: true, varbinds: [{ oid: OID, value: { type: 'octets', value: 'AGENT' } }] });
      const wire = incoming[incoming.length - 1]!, fields = snmpCodec.decode(wire, 0, wire.length).fields;
      expect(fields.encrypted instanceof Uint8Array).toBe(level === 'authPriv');
      expect(fields.varbinds === undefined).toBe(level === 'authPriv');
      expect(new TextDecoder().decode(wire)).not.toContain(USER.authKey);
      expect(new TextDecoder().decode(wire)).not.toContain(USER.privKey);
    }
    expect(result(sim, { op: 'set', value: { type: 'octets', value: 'UPDATED' } }).ok).toBe(true);
    expect(result(sim)).toMatchObject({ ok: true, varbinds: [{ value: { value: 'UPDATED' } }] });
    expect(result(sim, { op: 'walk', oid: '1.3.6.1.2.1.1' }).varbinds.length).toBeGreaterThan(4);
    expect(result(sim, { op: 'getbulk', oid: '1.3.6.1.2.1.1', maxRepetitions: 3 }).varbinds).toHaveLength(3);
    expect(JSON.stringify(sim.device('r')!.processes.get('snmp-agent')!.stateSnapshot())).not.toContain(USER.authKey);
  });
  it('reports wrong credentials and group-level downgrade without changing the MIB', () => {
    const { sim } = world();
    for (const [change, error] of [[{ authKey: 'wrong-key' }, 'wrongDigest'], [{ privKey: 'wrong-key' }, 'decryptionError'], [{ name: 'absent' }, 'unknownUserName'], [{ name: 'locked', level: 'noAuthNoPriv' }, 'unsupportedSecurityLevel']] as const) {
      expect(result(sim, { user: { ...USER, ...change }, op: 'set', value: { type: 'octets', value: 'BAD' } })).toMatchObject({ ok: false, error: `USM ${error} (unauthenticated report)` });
    }
    expect(result(sim)).toMatchObject({ ok: true, varbinds: [{ value: { value: 'AGENT' } }] });
  });
  it('uses the host command and SHA simulation and applies the engine time window', () => {
    const { sim, incoming } = world();
    expect(sim.configure('r', ['snmp-server user shamon OPS v3 auth sha auth-secret']).ok).toBe(true);
    const session = sim.cli.open('nms', 'console'), before = sim.trace(0).next;
    expect(sim.cli.exec(session, `snmpget -v3 -l authNoPriv -u shamon -a sha -A auth-secret 10.0.0.1 ${OID}`).error).toBeUndefined(); sim.runFor(7 * SEC);
    expect(sim.trace(before).events.filter((e) => e.kind === 'cliOutput').map((e) => e.text).join('')).toContain('AGENT');
    const last = incoming[incoming.length - 1]!, lastFields = snmpCodec.decode(last, 0, last.length).fields;
    const fields = createSnmpUsm().protect({ msgId: 901, requestId: 901, pdu: 'get', varbinds: snmpVarbindsText([{ oid: OID, value: { type: 'null' } }]) }, USER, { id: snmpEngineId('r'), boots: Number(lastFields.engineBoots), time: 1000 }, 5, true);
    const nms = sim.device('nms')!;
    nms.applyActions('sim', [{ type: 'request', to: 'udp', req: { kind: 'udp.open', owner: 'snmp-manager', socket: 'probe-usm', family: 4, localAddr: '0.0.0.0', localPort: 49000 } }], sim.now);
    sim.runFor(SEC); const cursor = sim.trace(0).next;
    nms.applyActions('sim', [{ type: 'request', to: 'udp', req: { kind: 'udp.send', socket: 'probe-usm', dst: '10.0.0.1', dstPort: 161, data: snmpCodec.encode(fields, new Uint8Array()) } }], sim.now); sim.runFor(SEC);
    const reports: Record<string, FieldValue>[] = [];
    for (const event of sim.trace(cursor).events) if (event.kind === 'pduCreated') {
      const packet = sim.pdu(event.pdu.id), layer = packet?.layers.find((l) => l.proto === 'snmp');
      if (layer?.fields.pdu === 'report') reports.push({ ...layer.fields });
    }
    expect(reports.some((r) => String(r.varbinds).includes(USM_ERRORS.notInTimeWindow))).toBe(true);
  });
});
