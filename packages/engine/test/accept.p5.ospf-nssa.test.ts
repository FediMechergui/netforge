import { describe, expect, it } from 'vitest';
import { labDocumentOf } from '../src/contracts/lab-document.js';
import type { OspfInterfaceRow, OspfLsaRow } from '../src/contracts/tables.js';
import { SEC } from '../src/contracts/time.js';
import { parseLabDocument } from '../src/io/lab-schema.js';
import { ospfLsaCodec } from '../src/pdu/codecs/ospf.js';
import { lsaChecksumAndLength } from '../src/core/ospf-lsa.js';
import { parseNssa, parseStaticPolicy } from '../src/protocols/ospf/external-policy.js';
import { evaluateLab } from '../src/sim/lab-checks.js';
import { enarsiOspfNssa as lab } from '../src/sim/scenarios/enarsi-nssa.js';
import { cable, configText, device, link, MASK30, ROUTER, section, topology } from '../src/sim/scenarios/kit.js';
import { createSimulation } from '../src/sim/simulation.js';

const partner = '192.0.2.0';
const first = 'GigabitEthernet0/0', second = 'GigabitEthernet0/1';
const source = 'ip route 192.0.2.0 255.255.255.0 GigabitEthernet0/1 10.30.14.2';
const area = '0.0.0.30';

function start(world = parseLabDocument(labDocumentOf(lab)).topology) {
  const sim = createSimulation({ seed: world.seed });
  sim.loadTopology(world);
  sim.runToIdle();
  function set(id: string, ...lines: string[]) {
    expect(sim.configure(id, lines).lines.filter(line => !line.ok)).toEqual([]);
  }
  function configure(id: string, ...lines: string[]) {
    set(id, ...lines);
    sim.runToIdle();
  }
  function solve() {
    for (const [device, lines] of Object.entries(lab.solution!)) set(device.toLowerCase(), ...lines);
    sim.runToIdle();
  }
  function show(id: string, command: string) {
    const session = sim.cli.open(id, 'console');
    sim.cli.exec(session, 'enable');
    const out = sim.cli.exec(session, command).output;
    sim.cli.close(session);
    return out;
  }
  const db = (id: string) => sim.device(id)!.tables.get<OspfLsaRow>('ospf-lsdb')!.rows().filter(r => !r.maxAge);
  const rib = (id: string, key = partner + '/24') => sim.device(id)!.tables.rib.get(key);
  const iface = (id: string) => sim.device(id)!.tables.get<OspfInterfaceRow>('ospf-interfaces')!.get(first);
  return { sim, solve, set, configure, show, db, rib, iface };
}

describe('OSPF NSSA external advertisements', () => {
  it('encodes the area-local body and verifies the wire checksum independently', () => {
    const addr = '10.30.12.1';
    const fields = { lsType: 7, lsid: partner, advRouter: '1.1.1.1', options: 8, seq: 0x80000001,
      mask: '255.255.255.0', metric: 35, e2: false, forward: addr, tag: 4294967295 };
    const packet = ospfLsaCodec.encode(fields, new Uint8Array());
    const computed = lsaChecksumAndLength({ type: 7, lsid: partner, advRouter: fields.advRouter, options: 8,
      seq: fields.seq, mask: fields.mask, metric: 35, external: { e2: false, forward: addr, tag: fields.tag } });
    expect(packet).toHaveLength(36);
    expect(ospfLsaCodec.decode(packet, 0, packet.length).fields).toMatchObject({ ...fields, ...computed, checksumValid: true });
    packet[35] = 0xfe; // Flip one tag bit. 0xff and 0x00 are equivalent modulo 255 for Fletcher.
    expect(ospfLsaCodec.decode(packet, 0, packet.length).fields.checksumValid).toBe(false);
  });

  it('rejects bad options and impossible areas without mutating the selected process', () => {
    for (const text of ['translate', 'translate type7 unknown', 'metric 7', 'default-information-originate metric-type 3',
      'default-information-originate metric 16777215', 'no-summary no-summary']) expect(parseNssa(text.split(' '))).toBeUndefined();
    for (const text of ['tag 4294967296', 'metric -1', 'metric 16777215', 'subnets tag 1 tag 2', 'connected']) {
      expect(parseStaticPolicy(text.split(' '))).toBeUndefined();
    }
    const { sim, show } = start();
    const before = show('r2', 'show running-config');
    for (const line of ['area 0 nssa', 'area 30 stub', 'area 30 nssa translate type7 nope', 'redistribute static metric-type 4']) {
      expect(sim.configure('r2', ['router ospf 1', line]).ok, line).toBe(false);
    }
    expect(show('r2', 'show running-config')).toBe(before);
  });

  it('refuses stub peers, grades the recovered route and distinguishes a working suppression shortcut', () => {
    const { sim, solve, configure, show, db, rib, iface } = start();
    expect(iface('r1')?.rejected?.reason).toContain('N bit');
    expect(evaluateLab(sim, lab).score).toBe(0);
    solve();
    expect(iface('r2')).toMatchObject({ nssaTranslator: 'elected', areaType: 'nssa', adjacent: 1 });
    expect(rib('r1', '0.0.0.0/0')).toMatchObject({ routeType: 'N2', metric: 8 });
    expect(rib('r2')).toMatchObject({ routeType: 'N2', metric: 35 });
    expect(rib('r3')).toMatchObject({ routeType: 'E2', metric: 35 });
    expect(db('r1').some(r => r.type === 5 || r.type === 4)).toBe(false);
    expect(db('r3').some(r => r.type === 7)).toBe(false);
    expect(show('r2', 'show ip ospf database nssa-external')).toContain('Propagation bit set');
    expect(show('r2', 'show ip ospf')).toContain('Type 7 translator elected');
    expect(show('r3', 'show ip ospf database external')).toContain('Forwarding address 10.30.12.1, tag 230');
    const original = sim.position();
    expect(evaluateLab(sim, lab).score).toBe(100);
    expect(sim.position()).toEqual(original);
    const copy = start(sim.exportTopology());
    expect(copy.rib('r3')).toMatchObject({ routeType: 'E2', metric: 35 });
    configure('r2', 'router ospf 1', 'area 30 nssa translate type7 suppress-fa');
    const grade = evaluateLab(sim, lab);
    expect(grade.score).toBe(75);
    expect(grade.results.filter(r => !r.pass).map(r => r.task)).toEqual(['translate']);
    expect(show('r3', 'show ip ospf database external')).toContain('Forwarding address 0.0.0.0, tag 230');
  }, 90_000);

  it('withdraws on a live handoff failure, recovers, then honors deletion and removal of redistribution', () => {
    const { solve, configure, db, rib, iface } = start();
    solve();
    configure('r1', 'interface ' + second, 'shutdown');
    expect(rib('r1')).toBeUndefined();
    expect(rib('r2')).toBeUndefined();
    expect(rib('r3')).toBeUndefined();
    expect(iface('r2')?.adjacent).toBe(1);
    expect(db('r3').some(r => r.type === 5 && r.lsid === partner)).toBe(false);
    configure('r1', 'interface ' + second, 'no shutdown');
    expect(rib('r3')?.metric).toBe(35);
    configure('r1', 'no ' + source);
    expect(rib('r3')).toBeUndefined();
    configure('r1', source);
    expect(rib('r3')?.metric).toBe(35);
    configure('r1', 'router ospf 1', 'no redistribute static');
    expect(rib('r1')?.source).toBe('S');
    expect(rib('r2')).toBeUndefined();
    expect(rib('r3')).toBeUndefined();
  }, 45_000);

  it('retains local routes with a clear P bit and changes metric types and summary policy live', () => {
    const { solve, configure, db, rib, show } = start();
    solve();
    configure('r1', 'router ospf 1', 'redistribute static subnets nssa-only metric-type 1 metric 9');
    expect(rib('r2')).toMatchObject({ routeType: 'N1', metric: 10 });
    expect(rib('r3')).toBeUndefined();
    expect(db('r2').find(r => r.type === 7 && r.lsid === partner)?.options).toBe(0);
    configure('r1', 'router ospf 1', 'redistribute static subnets metric-type 1 metric 9 tag 7');
    expect(rib('r3')).toMatchObject({ routeType: 'E1', metric: 11 });
    expect(show('r2', 'show ip route ospf')).toContain('O N1');
    configure('r2', 'router ospf 1', 'area 30 nssa no-summary', 'area 30 default-cost 14');
    expect(rib('r1', '0.0.0.0/0')).toMatchObject({ routeType: 'IA', metric: 15 });
    expect(rib('r1', '10.30.23.0/30')).toBeUndefined();
    configure('r2', 'router ospf 1', 'no area 30 nssa no-summary');
    expect(rib('r1', '0.0.0.0/0')).toMatchObject({ routeType: 'N2', metric: 8 });
    expect(rib('r1', '10.30.23.0/30')?.routeType).toBe('IA');
  }, 45_000);

  it('keeps an ABR’s own static export independent of translations and of its NSSA redistribution switch', () => {
    const { solve, configure, rib, db } = start();
    const remote = '203.0.113.0/24';
    solve();
    configure('r2', 'ip route 203.0.113.0 255.255.255.0 GigabitEthernet0/1 10.30.23.2', 'router ospf 1',
      'redistribute static metric 11 tag 301');
    expect(rib('r1', remote)).toMatchObject({ routeType: 'N2', metric: 11 });
    expect(rib('r3', remote)).toMatchObject({ routeType: 'E2', metric: 11 });
    expect(db('r1').find(r => r.lsid === '203.0.113.0')).toMatchObject({ type: 7, options: 0, external: { tag: 301 } });
    configure('r2', 'router ospf 1', 'area 30 nssa no-redistribution');
    expect(rib('r1', remote)).toBeUndefined();
    expect(rib('r3', remote)?.metric).toBe(11);
    expect(rib('r3')?.metric).toBe(35);
    expect(rib('r1', '0.0.0.0/0')?.metric).toBe(8);
    configure('r2', 'router ospf 1', 'no area 30 nssa no-redistribution');
    expect(rib('r1', remote)?.metric).toBe(11);
    configure('r2', 'router ospf 1', 'no redistribute static');
    expect(rib('r1', remote)).toBeUndefined();
    expect(rib('r3', remote)).toBeUndefined();
    expect(rib('r3')?.metric).toBe(35);
  }, 45_000);

  it('allocates separate IDs for overlapping prefixes and withdraws only the removed route', () => {
    const { solve, configure, rib, db } = start();
    solve();
    const narrow = source.replace('255.255.255.0', '255.255.255.128');
    configure('r1', narrow);
    for (const id of ['r2', 'r3']) {
      expect(rib(id)?.metric).toBe(35);
      expect(rib(id, partner + '/25')?.metric).toBe(35);
    }
    expect(db('r3').filter(r => r.type === 5 && r.advRouter === '2.2.2.2')).toHaveLength(2);
    configure('r1', 'no ' + narrow);
    expect(rib('r3', partner + '/25')).toBeUndefined();
    expect(rib('r3')?.metric).toBe(35);
  }, 45_000);
});

function dualBorder() {
  const serial = 'Serial0/0/0';
  const iface = (name: string, address: string, ...commands: string[]) =>
    section('interface ' + name, ['ip address ' + address + ' ' + MASK30, 'ip ospf network point-to-point', 'no shutdown', ...commands]);
  const border = (id: number) => device('r' + id, ROUTER, 'R' + id, 460, id * 100, configText([
    ['hostname R' + id], iface(first, '10.0.1' + id + '.2', ...(id === 5 ? ['shutdown'] : [])),
    iface(second, '10.0.25.' + (id === 2 ? 1 : 2)),
    section('router ospf 1', ['router-id ' + Array(4).fill(id).join('.'), 'area 30 nssa',
      'network 10.0.1' + id + '.0 0.0.0.3 area 30', 'network 10.0.25.0 0.0.0.3 area 0']),
  ]));
  return topology(521, [
    device('r1', ROUTER, 'R1', 230, 215, configText([
      ['hostname R1'], iface(first, '10.0.12.1'), iface(second, '10.0.15.1'), iface(serial, '10.0.14.1', 'clock rate 64000'),
      ['ip route 192.0.2.0 255.255.255.0 Serial0/0/0 10.0.14.2'],
      section('router ospf 1', ['router-id 1.1.1.1', 'network 10.0.12.0 0.0.0.3 area 30',
        'network 10.0.15.0 0.0.0.3 area 30', 'area 30 nssa', 'redistribute static subnets']),
    ])), border(2), border(5),
    device('r4', ROUTER, 'R4', 20, 215, configText([['hostname R4'], iface(serial, '10.0.14.2')])),
  ], [link('left', 'r1', first, 'r2', first), link('right', 'r1', second, 'r5', first),
    link('core', 'r2', second, 'r5', second), cable('partner', 'r1', serial, 'r4', serial, 'serial-dce')], [], 'Translator handover', { profile: 'P3' });
}

it('elects a higher-ID translator, overlaps for the stability interval, honors forced translation and survives border loss', () => {
  const { sim, set, configure, db, iface } = start(dualBorder());
  const originators = () => db('r2').filter(r => r.type === 5 && r.lsid === partner).map(r => r.advRouter).sort();
  expect(originators()).toEqual(['2.2.2.2']);
  set('r5', 'interface ' + first, 'no shutdown');
  sim.runFor(30 * SEC);
  expect(iface('r2')?.nssaTranslator).toBe('retiring');
  expect(originators()).toEqual(['2.2.2.2', '5.5.5.5']);
  sim.runFor(60 * SEC);
  expect(iface('r2')?.nssaTranslator).toBe('standby');
  expect(originators()).toEqual(['5.5.5.5']);
  configure('r2', 'router ospf 1', 'area 30 nssa translate type7 always');
  sim.runFor(65 * SEC);
  expect(iface('r2')?.nssaTranslator).toBe('forced');
  expect(iface('r5')?.nssaTranslator).toBe('standby');
  expect(db('r5').find(r => r.type === 1 && r.scope === area && r.advRouter === '2.2.2.2')?.flags?.nt).toBe(true);
  expect(originators()).toEqual(['2.2.2.2']);
  configure('r2', 'router ospf 1', 'no area 30 nssa translate type7');
  sim.runFor(60 * SEC);
  expect(originators()).toEqual(['5.5.5.5']);
  configure('r5', 'interface ' + first, 'shutdown');
  sim.runFor(60 * SEC);
  expect(originators()).toEqual(['2.2.2.2']);
}, 60_000);
