import { describe, expect, it } from 'vitest';
import { labDocumentOf } from '../src/contracts/lab-document.js';
import { createPduFactory } from '../src/pdu/factory.js';
import { ZoneFirewall, ZONE_LIMIT } from '../src/protocols/zone-firewall.js';
import { SEC } from '../src/contracts/time.js';
import type { ZoneState } from '../src/contracts/zones.js';
import { parseLabDocument } from '../src/io/lab-schema.js';
import { evaluateLab } from '../src/sim/lab-checks.js';
import { defZones as lab, zoneSolution } from '../src/sim/scenarios/def-zones.js';
import { createSimulation } from '../src/sim/simulation.js';

function world() {
  const topology = parseLabDocument(labDocumentOf(lab)).topology;
  const sim = createSimulation({seed: topology.seed});
  sim.loadTopology(topology);
  const edge = sim.device('edge')!;
  sim.runFor(edge.model.bootNs + SEC);
  sim.runToIdle();
  const consoleId = sim.cli.open('edge', 'console');
  const exec = (line: string) => sim.cli.exec(consoleId, line);
  exec('enable');
  const command = (line: string) => {
    const result = exec(line);
    expect(result.error, line + ' ' + result.output).toBeUndefined();
    return result.output;
  };
  const configure = (...lines: string[]) => expect(sim.configure(edge.id, lines).lines.filter(l => !l.ok)).toEqual([]);
  const ping = (from = 'desk') => {
    const id = sim.cli.open(from, 'console');
    expect(sim.cli.exec(id, 'ping ' + (from === 'desk' ? '10.0.2.20' : '10.0.1.10')).error).toBeUndefined();
    sim.runFor(5 * SEC);
  };
  const state = () => edge.stateSnapshots().find(s => s.process === 'ipv4')!.state.zones as ZoneState;
  const grade = () => evaluateLab(sim, lab);
  return {sim, edge, exec, command, configure, ping, state, grade};
}

const alter = (action: string) => ['policy-map type inspect VISITS', 'class type inspect PORTAL', action, 'exit', 'exit'];
const report = 'show policy-map type inspect zone-pair';

function packetRig() {
  const {configure, edge} = world();
  configure(...zoneSolution, 'class-map type inspect match-any PORTAL', 'match protocol dns', 'exit');
  const zone = new ZoneFirewall();
  zone.configure({config: edge.running});
  const pdus = createPduFactory();
  let now = SEC;
  function packet(proto: 'icmpv4' | 'tcp' | 'udp', reverse = false,
    options: {flags?: string; seq?: number; port?: number; client?: number; fragment?: boolean; offset?: number} = {}) {
    const [src, dst] = reverse ? ['10.0.2.20', '10.0.1.10'] : ['10.0.1.10', '10.0.2.20'];
    const [input, output] = reverse ? ['GigabitEthernet0/1', 'GigabitEthernet0/0'] : ['GigabitEthernet0/0', 'GigabitEthernet0/1'];
    const port = options.port ?? (proto === 'tcp' ? 80 : 53), client = options.client ?? 20000;
    const protocol = proto === 'icmpv4' ? 1 : proto === 'tcp' ? 6 : 17;
    const pdu = pdus.build([
      {proto: 'ipv4', fields: {src, dst, protocol, ttl: 32, flags: options.fragment ? 1 : 0, fragOffset: options.offset ?? 0}},
      {proto, fields: proto === 'icmpv4' ? {type: reverse ? 0 : 8, code: 0, id: 7, seq: options.seq ?? 1} :
        {srcPort: reverse ? port : client, dstPort: reverse ? client : port, ...(proto === 'tcp' ? {flags: options.flags ?? 'S'} : {})}},
    ], {born: now, origin: 'edge'});
    const plan = zone.decide({now}, pdu, input!, output!)!;
    zone.commit(plan);
    return plan.event;
  }
  const tcp = (flags: string, reverse = false) => packet('tcp', reverse, {flags}).action;
  const advance = (seconds: number) => { now += seconds * SEC; zone.timer(now); };
  return {packet, tcp, advance, zone, state: () => zone.snapshot()!};
}

describe('Firewall packet transitions', () => {
  it('requires a TCP handshake, closes after two FINs and a final ACK, and processes resets', () => {
    const {tcp, state, advance} = packetRig();
    expect(tcp('A')).toBe('drop');
    expect(tcp('SF')).toBe('drop');
    expect(tcp('S')).toBe('inspect');
    expect(tcp('A', true)).toBe('drop');
    expect(tcp('SA', true)).toBe('return');
    expect(tcp('A')).toBe('inspect');
    expect(state().sessions[0]?.phase).toBe('established');
    advance(16);
    expect(tcp('PA', true)).toBe('return');
    expect(tcp('FA')).toBe('inspect');
    expect(tcp('FA', true)).toBe('return');
    expect(tcp('A')).toBe('inspect');
    expect(tcp('A', true)).toBe('drop');
    expect(state().sessions).toEqual([]);
    tcp('S');
    expect(tcp('RA', true)).toBe('return');
    expect(state().counters.closed).toBe(2);
    tcp('S');
    advance(15);
    expect(state().counters.expired).toBe(1);
  });

  it('checks echo sequence numbers, refuses duplicates and drops fragments before opening state', () => {
    const {packet, state} = packetRig();
    expect(packet('icmpv4', false, {fragment: true}).action).toBe('drop');
    expect(packet('udp', false, {offset: 8}).action).toBe('drop');
    expect(state().sessions.length).toBe(0);
    expect(packet('icmpv4').action).toBe('inspect');
    expect(packet('icmpv4', true, {seq: 7}).action).toBe('drop');
    expect(packet('icmpv4', true).action).toBe('return');
    expect(packet('icmpv4', true).action).toBe('drop');
    expect(state().counters.returned).toBe(1);
  });

  it('limits UDP replies by port and refreshes only the correct session before the idle deadline', () => {
    const {packet, state, zone, advance} = packetRig();
    expect(packet('udp').action).toBe('inspect');
    packet('udp', false, {client: 21000});
    advance(25);
    expect(packet('udp', true, {port: 54}).action).toBe('drop');
    expect(packet('udp', true).action).toBe('return');
    advance(5);
    expect(state().sessions.map(s => s.srcPort)).toEqual([20000]);
    expect(state().counters.expired).toBe(1);
    zone.down('GigabitEthernet0/1');
    expect(packet('udp', true).action).toBe('drop');
    expect(state().counters.revoked).toBe(1);
  });

  it('limits session and decision memory, keeping existing flows available under pressure', () => {
    const {packet, state, advance} = packetRig();
    for (let i = 0; i < ZONE_LIMIT; i++) packet('udp', false, {client: 20000 + i});
    expect(packet('udp', false, {client: 40000}).reason).toBe('Session table full');
    expect(packet('udp', true).action).toBe('return');
    expect(state().sessions.length).toBe(ZONE_LIMIT);
    expect(state().recent.length).toBe(48);
    advance(30);
    expect(state().sessions.length).toBe(0);
    expect(state().counters.expired).toBe(ZONE_LIMIT);
  });
});

describe('SEC-06 zone firewall', () => {
  it('grades an imported lesson, positive and negative probes and a stateless near miss without changing the live network', () => {
    const {grade, configure, sim, state} = world();
    expect(state()).toBeUndefined();
    expect(grade().score).toBe(0);
    configure(...zoneSolution);
    sim.runToIdle();
    const before = sim.position();
    expect(grade().score).toBe(100);
    expect(sim.position()).toEqual(before);
    expect(state().recent).toEqual([]);
    configure(...alter('pass'));
    const wrong = grade();
    expect(wrong.score).toBe(65);
    expect(wrong.results.filter(r => !r.pass).map(r => r.task)).toEqual(['inspect']);
    configure(...alter('inspect'), 'class-map type inspect match-any PORTAL', 'match protocol tcp', 'exit');
    expect(grade().results.filter(r => !r.pass).map(r => r.task)).toEqual(['limit']);
  });

  it('restores the saved policy from a topology export without carrying over live permissions', () => {
    const {configure, sim, edge, command, ping, state} = world();
    configure(...zoneSolution);
    ping();
    expect(state().sessions).toHaveLength(1);
    command('write memory');
    sim.runToIdle();
    const saved = sim.exportTopology();
    const copy = createSimulation({seed: saved.seed});
    copy.loadTopology(saved);
    copy.runFor(edge.model.bootNs + SEC);
    copy.runToIdle();
    const restored = copy.device('edge')!.stateSnapshots().find(p => p.process === 'ipv4')!.state.zones as ZoneState;
    expect(restored.sessions).toEqual([]);
    expect(restored.recent).toEqual([]);
    expect(evaluateLab(copy, lab).score).toBe(100);
  });

  it('admits only the matching echo replies, keeps decision evidence and ages sessions on simulated time', () => {
    const {configure, command, ping, state, sim} = world();
    configure(...zoneSolution);
    expect(command('show zone security')).toContain('STAFF  GigabitEthernet0/0');
    expect(command('show zone-pair security')).toContain('STAFF -> SERVICES  policy VISITS');
    ping();
    expect(state().counters).toMatchObject({inspected: 5, returned: 5, dropped: 0});
    expect(command(report + ' sessions')).toContain('sent 5, replies 5');
    expect(state().sessions[0]).toMatchObject({phase: 'replied', pending: []});
    ping('web');
    expect(state().counters.dropped).toBeGreaterThan(0);
    expect(command(report)).toContain('Last denial: SERVICES -> STAFF');
    sim.runFor(11 * SEC);
    expect(command(report + ' sessions')).toContain('No active sessions.');
    expect(state().counters.expired).toBe(1);
    expect(state().recent.at(-1)).toMatchObject({action: 'drop', reason: 'No zone pair for this direction'});
  });

  it('preserves same-name QoS policies and rejects dangling references and duplicate directions', () => {
    const {command, exec, configure, edge, state, ping} = world();
    configure(...zoneSolution, 'class-map match-all PORTAL', 'match protocol icmp', 'exit',
      'policy-map VISITS', 'class PORTAL', 'set dscp ef', 'exit', 'exit');
    expect(command('show policy-map VISITS')).toContain('PORTAL');
    expect(edge.running.render()).toContain('class class-default\n  drop log');
    command('configure terminal');
    for (const line of ['no zone security STAFF', 'no class-map type inspect PORTAL', 'no policy-map type inspect VISITS',
      'zone-pair security TWO source STAFF destination SERVICES', 'zone-pair security LOCAL source STAFF destination STAFF']) {
      expect(exec(line).error, line).toBeDefined();
    }
    command('end');
    ping();
    configure('interface gi0/0', 'description Safe change', 'exit');
    expect(state().sessions.length).toBe(1);
    configure('zone-pair security OUTBOUND', 'no service-policy type inspect VISITS', 'exit');
    expect(state().sessions).toEqual([]);
    expect(state().counters.revoked).toBe(1);
    configure('no zone-pair security OUTBOUND', 'no policy-map type inspect VISITS', 'no class-map type inspect PORTAL',
      'interface gi0/0', 'no zone-member security STAFF', 'exit', 'no zone security STAFF');
    expect(state().zones).toEqual(['SERVICES']);
    expect(command('show policy-map VISITS')).toContain('PORTAL');
    ping();
    expect(state().recent.at(-1)?.action).toBe('drop');
  });

  it('applies first match, named ACL qualifiers and the last fallback even when configured first', () => {
    const {configure, state, ping} = world();
    configure('ip access-list extended DESKS', 'permit ip host 10.0.1.10 any', 'exit',
      'class-map type inspect match-all DESK-PING', 'match protocol icmp', 'match access-group name DESKS', 'exit',
      'policy-map type inspect VISITS', 'class class-default', 'drop log', 'exit',
      'class type inspect DESK-PING', 'drop', 'exit', 'exit', ...zoneSolution);
    ping();
    expect(state().recent.at(-1)).toMatchObject({action: 'drop', rule: 'DESK-PING', logged: false});
    configure('no ip access-list extended DESKS');
    ping();
    expect(state().sessions[0]?.returned).toBe(5);
    expect(state().recent.at(-1)?.rule).toBe('PORTAL');
  });

  it('never grants session permissions for traffic denied by an outbound ACL', () => {
    const {configure, state, ping} = world();
    configure(...zoneSolution, 'ip access-list extended BLOCK', 'deny ip any any', 'exit',
      'interface gi0/1', 'ip access-group BLOCK out', 'exit');
    ping();
    expect(state().sessions).toEqual([]);
    expect(state().counters.inspected).toBe(0);
    configure('interface gi0/1', 'no ip access-group BLOCK out', 'exit');
    ping();
    expect(state().sessions[0]?.returned).toBe(5);
  });

  it('tracks the internal address across outside translation and preserves both directions', () => {
    const {configure, state, ping} = world();
    configure(...zoneSolution, 'interface gi0/0', 'ip nat inside', 'exit', 'interface gi0/1', 'ip nat outside', 'exit',
      'access-list 1 permit 10.0.1.0 0.0.0.255', 'ip nat inside source list 1 interface GigabitEthernet0/1 overload');
    ping();
    expect(state().sessions[0]).toMatchObject({src: '10.0.1.10', returned: 5});
    ping('web');
    expect(state().recent.at(-1)?.action).toBe('drop');
  });
});
