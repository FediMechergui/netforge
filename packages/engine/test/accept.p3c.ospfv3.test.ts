/** W4a acceptance: shared-engine OSPFv3 with real IPv6 transport and inter-area forwarding. */
import { describe, expect, it } from 'vitest';
import type { Simulation } from '../src/contracts/simulation.js';
import type { Ospf6InterfaceRow, Ospf6LsaRow, Ospf6NeighborRow, OspfNeighborRow, Route6Row } from '../src/contracts/tables.js';
import { SEC } from '../src/contracts/time.js';
import { ND_DAD_TIMEOUT_NS } from '../src/contracts/services.js';
import { createOspfv3 } from '../src/protocols/ospfv3.js';
import { createStagedSimulation } from './staged.world.js';
import { addRouter, adminPort, GI0, GI1, setLine, startup } from './ospf.harness.js';
import { dualOspfTriangle } from './ospf-p3c.world.js';

function add6(sim: Simulation, n: number, area = 0, broadcast = false, process = true, uplinkPrefix = '12'): void {
  addRouter(sim, `r${n}`, `R${n}`, [
    ['ipv6 unicast-routing'],
    [`interface ${GI0}`, ` ipv6 address 2001:db8:${uplinkPrefix}::${n}/64`, ` ipv6 ospf 1 area ${area}`, ` ipv6 ospf network ${broadcast ? 'broadcast' : 'point-to-point'}`, ' no shutdown'],
    [`interface ${GI1}`, ` ipv6 address 2001:db8:${n}::1/64`, ` ipv6 ospf 1 area ${area}`, ' no shutdown'],
    ...(process ? [['ipv6 router ospf 1', ` router-id ${n}.${n}.${n}.${n}`, ` passive-interface ${GI1}`]] : []),
  ]);
  sim.addDevice({ id: `h${n}`, type: 'pc.nfpc', name: `H${n}`, startupConfig: startup([[`interface GigabitEthernet0`, ` ipv6 address 2001:db8:${n}::10/64`]]) });
  sim.addLink({ id: `lan${n}`, a: { device: `r${n}`, port: GI1 }, b: { device: `h${n}`, port: 'GigabitEthernet0' } });
}
function pair(process = true, factory = createOspfv3): Simulation {
  const sim = createStagedSimulation({ seed: 5340, stage: 'P3c', factories: { ospfv3: factory } });
  add6(sim, 1, 0, false, process); add6(sim, 2, 0, false, process);
  sim.addLink({ id: 'p2p', a: { device: 'r1', port: GI0 }, b: { device: 'r2', port: GI0 } });
  sim.runFor(100 * SEC);
  return sim;
}
const neighbors = (s: Simulation, d = 'r1'): Ospf6NeighborRow[] => s.device(d)!.tables.get<Ospf6NeighborRow>('ospf6-neighbors')!.rows();
const database = (s: Simulation, d = 'r1'): Ospf6LsaRow[] => s.device(d)!.tables.get<Ospf6LsaRow>('ospf6-lsdb')!.rows();
const routes = (s: Simulation, d = 'r1'): Route6Row[] => s.device(d)!.tables.get<Route6Row>('rib6')!.rows().filter((r) => r.source === 'O');

describe('OSPFv3 on the shared engine and real IPv6 transport', () => {
  it('runs independently beside OSPFv2 and sends link-local, one-hop protocol-89 hellos', () => {
    const s = pair();
    for (const n of [1, 2]) expect(s.configure(`r${n}`, [
      `interface ${GI0}`, `ip address 10.0.12.${n} 255.255.255.0`, 'ip ospf network point-to-point',
      'exit', 'router ospf 1', `router-id ${n}.${n}.${n}.${n}`, 'network 10.0.12.0 0.0.0.255 area 0',
    ]).ok).toBe(true);
    s.runFor(30 * SEC);
    for (const id of ['r1', 'r2']) {
      expect(s.device(id)!.tables.get<OspfNeighborRow>('ospf-neighbors')!.rows()).toMatchObject([{ state: 'full' }]);
      expect(neighbors(s, id)).toMatchObject([{ state: 'full' }]);
    }
    const hellos = s.trace(0).events.flatMap((e) => e.kind === 'frameTx' && e.from.device === 'r1'
      ? [s.pdu(e.pdu.id)!].filter((p) => p.get('ospf6.type') === 1) : []);
    expect(hellos.length).toBeGreaterThan(0);
    for (const p of hellos) {
      expect(p.layer('ipv6')!.fields).toMatchObject({ dst: 'ff02::5', nextHeader: 89, hopLimit: 1 });
      expect(String(p.get('ipv6.src'))).toMatch(/^fe80:/);
    }
    const before = routes(s);
    expect(s.configure('r1', ['no router ospf 1']).ok).toBe(true);
    s.runFor(45 * SEC);
    expect(neighbors(s)[0]!.state).toBe('full');
    expect(routes(s)).toEqual(before);
    expect(s.device('r2')!.tables.get<OspfNeighborRow>('ospf-neighbors')!.rows()).toEqual([]);
  });

  it('installs the triangle route 15 seconds after IPv6 DAD, then fails over five seconds after a cut', () => {
    const { sim: s, plug } = dualOspfTriangle();
    const times: number[] = [];
    const off = s.onTrace((event) => {
      if (event.kind === 'tableWrite' && event.device === 'r1' && event.table === 'rib6'
        && event.row.network === '2001:db8:3::' && event.row.iface === GI0) times.push(event.t);
    });
    const link = plug();
    s.runFor(25 * SEC); off();
    const up = s.trace(0).events.find((e) => e.kind === 'linkState' && e.link === link && e.up);
    expect(up).toBeDefined();
    expect(times[0]! - up!.t).toBeGreaterThanOrEqual(ND_DAD_TIMEOUT_NS + 15 * SEC);
    expect(times[0]! - up!.t).toBeLessThan(ND_DAD_TIMEOUT_NS + 15 * SEC + SEC / 100);
    s.runFor(30 * SEC);
    const failedAt = s.now, alternate: number[] = [];
    const stop = s.onTrace((event) => {
      if (event.kind === 'tableWrite' && event.device === 'r1' && event.table === 'rib6'
        && event.row.network === '2001:db8:3::' && event.row.iface === 'Serial0/0/0') alternate.push(event.t);
    });
    s.removeLink(link); s.runFor(20 * SEC); stop();
    expect(alternate[0]! - failedAt).toBeGreaterThanOrEqual(5 * SEC);
    expect(alternate[0]! - failedAt).toBeLessThan(5 * SEC + SEC / 100);
  });
  it.each([0x2001, 0x2004])('discards a checksum-valid truncated type %s LSA without installation or reflood', (lsType) => {
    let inject = false, injected = false;
    const s = pair(true, () => {
      const original = createOspfv3();
      return { ...original, onPdu(ctx, pdu, port) {
        const actions = original.onPdu(ctx, pdu, port);
        if (ctx.deviceId === 'r1' && inject && pdu.get('ospf6.type') === 1) {
          inject = false; injected = true;
          const malformed = ctx.newPdu([
            { proto: 'ipv6', fields: { src: String(pdu.get('ipv6.src')), dst: 'ff02::5', nextHeader: 89, hopLimit: 1 } },
            { proto: 'ospf6', fields: { routerId: '2.2.2.2', areaId: '0.0.0.0', type: 4 } },
            { proto: 'ospf6-lsa', fields: { lsType, lsId: '0.0.0.33', advRouter: '9.9.9.9', bodyBytes: new Uint8Array() } },
          ]);
          const lsa = malformed.layers.find((l) => l.proto === 'ospf6-lsa')!;
          expect(lsa.fields.checksumValid).toBe(true); expect(lsa.error).toContain('body truncated');
          actions.push(...original.onPdu(ctx, malformed, port));
        }
        return actions;
      } };
    });
    inject = true;
    expect(() => s.runFor(25 * SEC)).not.toThrow();
    expect(injected).toBe(true);
    expect(database(s).some((r) => r.advRouter === '9.9.9.9')).toBe(false);
    expect(neighbors(s)[0]!.state).toBe('full');
    expect(routes(s).some((r) => r.network === '2001:db8:2::')).toBe(true);
  });

  it('installs a learned on-link LAN prefix on a link-local-only router and forwards with neighbor discovery', () => {
    const s = createStagedSimulation({ seed: 5340, stage: 'P3c', factories: { ospfv3: createOspfv3 } });
    add6(s, 1, 0, true); add6(s, 2, 0, true);
    s.addLink({ id: 'lan', a: { device: 'r1', port: GI0 }, b: { device: 'r2', port: GI0 } });
    s.runFor(100 * SEC);
    setLine(s, 'r1', [['interface', GI0]], ['ipv6', 'enable']);
    setLine(s, 'r1', [['interface', GI0]], ['ipv6', 'address', '2001:db8:12::1/64'], true);
    s.runFor(25 * SEC);
    const lan = routes(s).find((r) => r.network === '2001:db8:12::');
    expect(lan).toMatchObject({ iface: GI0, metric: 1 }); expect(lan!.nextHop).toBeUndefined();
    setLine(s, 'h1', [], ['ipv6', 'route', '::/0', '2001:db8:1::1']);
    const cli = s.cli.open('h1', 'console');
    const cursor = s.trace(0).next;
    s.cli.exec(cli, 'ping 2001:db8:12::2'); s.runFor(15 * SEC);
    expect(s.trace(cursor).events.filter((e) => e.kind === 'cliOutput').map((e) => e.text).join('')).toContain('Sent 5, received 5, lost 0');
  });
  it.each([16384, 65535])('keeps a configured hello interval of %s encodable with the derived dead interval', (hello) => {
    const s = createStagedSimulation({ seed: 6, stage: 'P3c', factories: { ospfv3: createOspfv3 } });
    addRouter(s, 'r1', 'R1', [['ipv6 unicast-routing'], ['ipv6 router ospf 1', ' router-id 1.1.1.1'], [`interface ${GI0}`, ' ipv6 enable', ' ipv6 ospf 1 area 0', ` ipv6 ospf hello-interval ${hello}`, ' no shutdown']]);
    s.addDevice({ id: 'h', type: 'pc.nfpc', name: 'H' });
    s.addLink({ id: 'link', a: { device: 'r1', port: GI0 }, b: { device: 'h', port: 'GigabitEthernet0' } });
    expect(() => s.runFor(100 * SEC)).not.toThrow();
    const tx = s.trace(0).events.find((e) => e.kind === 'frameTx' && e.pdu.summary.startsWith('OSPFv3 hello'));
    expect(tx?.kind).toBe('frameTx');
    if (tx?.kind === 'frameTx') expect(s.pdu(tx.pdu.id)!.layers.find((l) => l.proto === 'ospf6')!.fields).toMatchObject({ helloInterval: hello, deadInterval: 65535 });
  });

  it('forms a point-to-point adjacency and installs IPv6 prefixes through a confirmed link-local next hop', () => {
    const s = pair();
    expect(neighbors(s)).toMatchObject([{ routerId: '2.2.2.2', ifaceId: 1, state: 'full', role: '-', port: GI0 }]);
    expect(routes(s)).toMatchObject([{ network: '2001:db8:2::', prefixLen: 64, metric: 2, iface: GI0, owner: 'ospfv3', nextHop: neighbors(s)[0]!.linkLocal }]);
    expect(routes(s, 'r2')).toMatchObject([{ network: '2001:db8:1::', metric: 2 }]);
    expect(database(s).some((r) => r.lsType === 0x2001 && r.advRouter === '2.2.2.2')).toBe(true);
    expect(database(s).some((r) => r.lsType === 0x2009 && r.advRouter === '2.2.2.2')).toBe(true);
    expect(database(s).filter((r) => r.lsType === 8 && r.advRouter === '2.2.2.2').map((r) => r.scope)).toEqual([`link:${GI0}`]);
    const tx = s.trace(0).events.find((e) => e.kind === 'frameTx' && e.from.device === 'r1' && e.pdu.summary.startsWith('OSPFv3 hello'));
    expect(tx?.kind).toBe('frameTx');
    if (tx?.kind === 'frameTx') {
      const layers = s.pdu(tx.pdu.id)!.layers;
      expect(layers.find((l) => l.proto === 'ipv6')!.fields).toMatchObject({ dst: 'ff02::5', hopLimit: 1, nextHeader: 89 });
      expect(layers.find((l) => l.proto === 'ospf6')!.fields).toMatchObject({ interfaceId: 1, instanceId: 0, checksumValid: true });
    }
    expect(() => s.runToIdle()).not.toThrow();
  });

  it('withdraws a failed link and relearns after it returns; global prefix changes do not reset the adjacency', () => {
    const s = pair();
    adminPort(s, 'r1', GI0, false); s.runFor(SEC);
    expect(routes(s)).toEqual([]);
    adminPort(s, 'r1', GI0, true); s.runFor(25 * SEC);
    expect(neighbors(s)[0]?.state).toBe('full');
    expect(routes(s).some((r) => r.network === '2001:db8:2::')).toBe(true);
    const cursor = s.trace(0).next;
    setLine(s, 'r2', [['interface', GI1]], ['ipv6', 'address', '2001:db8:2::1/64'], true);
    setLine(s, 'r2', [['interface', GI1]], ['ipv6', 'address', '2001:db8:22::1/64']);
    s.runFor(25 * SEC);
    expect(routes(s).map((r) => r.network)).toEqual(['2001:db8:22::']);
    expect(neighbors(s)[0]?.state).toBe('full');
    expect(s.trace(cursor).events.filter((e) => e.kind === 'debug' && e.event.process === 'ospfv3' && e.event.message.includes('full ->'))).toEqual([]);
  });

  it('stays silent without its process section, even when interfaces carry ipv6 ospf lines', () => {
    const s = pair(false);
    expect(database(s)).toEqual([]); expect(neighbors(s)).toEqual([]); expect(routes(s)).toEqual([]);
    expect(s.trace(0).events.some((e) => e.kind === 'frameTx' && e.pdu.summary.startsWith('OSPFv3'))).toBe(false);
    expect(s.device('r1')!.ports.get(GI0)!.l3.groups6).not.toContain('ff02::5');
  });

  it('elects by router ID on a broadcast LAN and shares a network prefix LSA', () => {
    const s = createStagedSimulation({ seed: 5340, stage: 'P3c', factories: { ospfv3: createOspfv3 } });
    s.addDevice({ id: 'sw', type: 'switch.nfc2960', name: 'SW' });
    for (let n = 1; n <= 4; n++) {
      add6(s, n, 0, true);
      s.addLink({ id: `uplink${n}`, a: { device: `r${n}`, port: GI0 }, b: { device: 'sw', port: `FastEthernet0/${n}` } });
    }
    s.runFor(130 * SEC);
    const iface = s.device('r1')!.tables.get<Ospf6InterfaceRow>('ospf6-interfaces')!.get(GI0)!;
    expect(iface).toMatchObject({ dr: '4.4.4.4', bdr: '3.3.3.3', state: 'drother' });
    expect(neighbors(s).find((n) => n.routerId === '2.2.2.2')?.state).toBe('2way');
    expect(neighbors(s).filter((n) => n.state === 'full')).toHaveLength(2);
    expect(routes(s).find((r) => r.network === '2001:db8:2::')).toMatchObject({ metric: 2, nextHop: neighbors(s).find((n) => n.routerId === '2.2.2.2')!.linkLocal });
    expect(routes(s).find((r) => r.network === '2001:db8:4::')).toMatchObject({ metric: 2, nextHop: neighbors(s).find((n) => n.routerId === '4.4.4.4')!.linkLocal });
    expect(database(s).find((r) => r.lsType === 0x2002)).toMatchObject({ lsId: 1, advRouter: '4.4.4.4', attached: ['1.1.1.1', '2.2.2.2', '3.3.3.3', '4.4.4.4'] });
    expect(database(s).find((r) => r.lsType === 0x2009 && r.ref?.lsType === 0x2002)).toMatchObject({ prefixes: [{ prefix: '2001:db8:12::', prefixLen: 64, metric: 0 }] });
    expect(s.device('r4')!.port(GI0)!.l3.groups6).toContain('ff02::6');
    expect(s.device('r1')!.port(GI0)!.l3.groups6).not.toContain('ff02::6');
    adminPort(s, 'r4', GI0, false); s.runFor(SEC);
    expect(s.device('r4')!.port(GI0)!.l3.groups6).not.toContain('ff02::6');
  });

  it.each([0, 2])('summarises only with a live backbone (R2 second area %s)', (secondArea) => {
    const s = createStagedSimulation({ seed: 5340, stage: 'P3c', factories: { ospfv3: createOspfv3 } });
    add6(s, 1, 1); add6(s, 3, secondArea, false, true, '23');
    addRouter(s, 'r2', 'R2', [
      ['ipv6 unicast-routing'], ['ipv6 router ospf 1', ' router-id 2.2.2.2'],
      [`interface ${GI0}`, ' ipv6 address 2001:db8:12::2/64', ' ipv6 ospf 1 area 1', ' ipv6 ospf network point-to-point', ' no shutdown'],
      [`interface ${GI1}`, ' ipv6 address 2001:db8:23::2/64', ` ipv6 ospf 1 area ${secondArea}`, ' ipv6 ospf network point-to-point', ' no shutdown'],
    ]);
    s.addLink({ id: '12', a: { device: 'r1', port: GI0 }, b: { device: 'r2', port: GI0 } });
    s.addLink({ id: '23', a: { device: 'r2', port: GI1 }, b: { device: 'r3', port: GI0 } });
    s.runFor(100 * SEC);
    expect(neighbors(s, 'r2').every((n) => n.state === 'full')).toBe(true);
    const remote = routes(s).find((r) => r.network === '2001:db8:3::');
    if (secondArea !== 0) {
      expect(remote).toBeUndefined();
      expect(database(s, 'r2').filter((r) => r.lsType === 0x2003)).toEqual([]);
      expect(database(s, 'r2').filter((r) => r.lsType === 0x2001 && r.advRouter === '2.2.2.2').every((r) => r.flags?.b === false)).toBe(true);
      return;
    }
    expect(remote).toMatchObject({ routeType: 'OI', metric: 3 });
    expect(routes(s, 'r3').find((r) => r.network === '2001:db8:1::')).toMatchObject({ routeType: 'OI', metric: 3 });
    const cli = s.cli.open('r1', 'console'); s.cli.exec(cli, 'enable');
    expect(s.cli.exec(cli, 'show ipv6 route ospf').output).toContain('OI   2001:db8:3::/64');
    expect(s.cli.exec(cli, 'show ipv6 ospf database inter-area prefix').output).toContain('Prefix 2001:db8:3::/64, metric 2');
    const before = s.trace(0).next;
    s.cli.exec(cli, 'ping 2001:db8:3::1'); s.runFor(15 * SEC);
    expect(s.trace(before).events.filter((e) => e.kind === 'cliOutput').map((e) => e.text).join('')).toContain('Sent 5, received 5, lost 0');
    adminPort(s, 'r2', GI1, false); s.runFor(25 * SEC);
    expect(routes(s).find((r) => r.network === '2001:db8:3::')).toBeUndefined();
    expect(database(s, 'r2').filter((r) => r.lsType === 0x2001 && r.advRouter === '2.2.2.2').every((r) => r.flags?.b === false)).toBe(true);
  });
});
