/**
 * W2b l2 [S34] (ARCHITECTURE-P3C §3.5 step 5, §4.1, §4.3, §5; §7 W2b l2): local SPAN.
 *  - pure (`protocols/l2/span.ts`): the three `monitor session` lines, interface lists and ranges, a later line
 *    replacing a port's direction, a VLAN source copying rx only, the destination's last line winning, negations and
 *    lines that do not parse configuring nothing; the plan: inactive without a destination or without a source, at
 *    most two sessions, a destination never a source;
 *  - eth-switch on a real world (`staged.world` at stage P3c, every P3 daemon removed, the injector as a station on
 *    Fa0/5, PC1 on Fa0/1, the analyser on Fa0/24): rx copies as received (before any filtering), tx copies as sent,
 *    `both`, a VLAN source, counts exact; copies carry `meta.mirror` and a new PduId with the original as parent; the
 *    destination carries copies only (never a flood target) and drops what it receives `span-destination`; without
 *    `encapsulation replicate` a tagged copy is popped (cause `monitor session <n>`), with it the tag stays; a session
 *    without a destination or without a source copies nothing and the destination port bridges as before.
 */
/** W4a acceptance: real mirrored frames and analyzer-port isolation. */
import { describe, expect, it } from 'vitest';
import { configAstFromJson } from '../src/cli/config-ast.js';
import type { ConfigAst, ConfigNode } from '../src/contracts/config.js';
import type { LayerSpec } from '../src/contracts/pdu.js';
import type { ProcessFactory } from '../src/contracts/process.js';
import type { Simulation } from '../src/contracts/simulation.js';
import type { CamRow, StpPortRow } from '../src/contracts/tables.js';
import { MS, SEC } from '../src/contracts/time.js';
import type { TraceEvent } from '../src/contracts/trace.js';
import { NO_SPAN, SPAN_MAX_SESSIONS, readSpanPlan, readSpanSessions, spanCause, spanDestinationDetail, spanInterfaceList, spanPlan } from '../src/protocols/l2/span.js';
import { INJECTED_TAG, INJECTOR_HOST_TYPE, arpFrame, injectFrames, withInjector } from './inject.js';
import { pcConfig } from '../src/sim/scenarios/templates.js';
import { ofKind, ping } from './sim.harness.js';
import { P3_DAEMONS, createStagedSimulation, type StagedFactoryOverlay } from './staged.world.js';

// ── pure ─────────────────────────────────────────────────────────────────────────────────────────────────────

function lineNode(text: string): ConfigNode {
  const t = text.split(' ');
  return t[0] === 'no' ? { key: 'no', args: t.slice(1), children: [] } : { key: t[0] as string, args: t.slice(1), children: [] };
}
function cfg(globals: readonly string[]): ConfigAst {
  return configAstFromJson({ key: '', args: [], children: globals.map(lineNode) });
}

describe('[S34] readSpanSessions (the three lines)', () => {
  it('source interface lists, ranges and directions; a later line replaces a port\'s direction', () => {
    const s = readSpanSessions(cfg([
      'monitor session 1 source interface FastEthernet0/1 - 3',
      'monitor session 1 source interface FastEthernet0/5 , FastEthernet0/7 rx',
      'monitor session 1 source interface FastEthernet0/2 tx',
    ]));
    expect(s).toHaveLength(1);
    expect(s[0]!.id).toBe(1);
    expect(s[0]!.sources).toEqual([
      { port: 'FastEthernet0/1', direction: 'both' }, { port: 'FastEthernet0/2', direction: 'tx' }, { port: 'FastEthernet0/3', direction: 'both' },
      { port: 'FastEthernet0/5', direction: 'rx' }, { port: 'FastEthernet0/7', direction: 'rx' },
    ]);
    expect(s[0]!.destination).toBeUndefined();
    expect(s[0]!.replicate).toBe(false);
  });

  it('a VLAN source copies rx only (tx and both do not parse); the destination\'s last line wins; replicate is read', () => {
    const s = readSpanSessions(cfg([
      'monitor session 2 source vlan 10 , 20-22',
      'monitor session 2 source vlan 30 tx',
      'monitor session 2 source vlan 40 both',
      'monitor session 2 source vlan 50 rx',
      'monitor session 2 destination interface FastEthernet0/24 encapsulation replicate',
      'monitor session 2 destination interface FastEthernet0/23',
    ]));
    expect(s).toHaveLength(1);
    expect(s[0]!.vlans).toEqual([10, 20, 21, 22, 50]);
    expect(s[0]!.destination).toBe('FastEthernet0/23');
    expect(s[0]!.replicate).toBe(false);
    const r = readSpanSessions(cfg(['monitor session 1 destination interface FastEthernet0/24 encapsulation replicate']));
    expect(r[0]!.replicate).toBe(true);
  });

  it('negations, out-of-range sessions and lines that do not parse configure nothing; sessions come in session order', () => {
    const s = readSpanSessions(cfg([
      'monitor session 5 source interface FastEthernet0/1',
      'no monitor session 5',
      'monitor session 0 source interface FastEthernet0/1',
      'monitor session 67 source interface FastEthernet0/1',
      'monitor session 3 source interface',
      'monitor session 3 source interface FastEthernet0/3 - 1',
      'monitor session 3 destination interface FastEthernet0/24 encapsulation',
      'monitor session 2 destination interface FastEthernet0/24',
      'monitor session 1 source vlan 0',
      'monitor session 1 source vlan 4095',
      'monitor session 1 source vlan 10',
    ]));
    expect(s.map((x) => x.id)).toEqual([1, 2, 5]);
    expect(s[0]!.vlans).toEqual([10]);
    expect(s[1]!.destination).toBe('FastEthernet0/24');
    expect(s[2]!.sources).toEqual([{ port: 'FastEthernet0/1', direction: 'both' }]);
  });

  it('spanInterfaceList: ranges over the last number, duplicates folded, empty items refused', () => {
    expect(spanInterfaceList(['Gi0/1', '-', '2'])).toEqual(['Gi0/1', 'Gi0/2']);
    expect(spanInterfaceList(['Fa0/1,Fa0/1'])).toEqual(['Fa0/1']);
    expect(spanInterfaceList(['Fa0/1,'])).toBeUndefined();
    expect(spanInterfaceList(['Fa0/3', '-', '1'])).toBeUndefined();
  });
});

describe('[S34] spanPlan', () => {
  it('is inactive (NO_SPAN) without a destination or without a source', () => {
    expect(readSpanPlan(cfg(['monitor session 1 source interface FastEthernet0/1']))).toBe(NO_SPAN);
    expect(readSpanPlan(cfg(['monitor session 1 destination interface FastEthernet0/24']))).toBe(NO_SPAN);
    expect(readSpanPlan(cfg([]))).toBe(NO_SPAN);
    expect(NO_SPAN.active).toBe(false);
  });

  it('indexes rx, tx and VLAN sources per session; a destination is never a source; the third session is ignored', () => {
    expect(SPAN_MAX_SESSIONS).toBe(2);
    const plan = spanPlan(readSpanSessions(cfg([
      'monitor session 1 source interface FastEthernet0/1 rx',
      'monitor session 1 source interface FastEthernet0/2 tx',
      'monitor session 1 source interface FastEthernet0/3',
      'monitor session 1 source interface FastEthernet0/24',
      'monitor session 1 destination interface FastEthernet0/24',
      'monitor session 2 source vlan 10',
      'monitor session 2 source interface FastEthernet0/1',
      'monitor session 2 destination interface FastEthernet0/23',
      'monitor session 3 source interface FastEthernet0/9',
      'monitor session 3 destination interface FastEthernet0/22',
    ])));
    expect(plan.active).toBe(true);
    const ids = (m: ReadonlyMap<unknown, readonly { id: number }[]>, k: unknown): number[] => (m.get(k) ?? []).map((s) => s.id);
    expect(ids(plan.rx, 'FastEthernet0/1')).toEqual([1, 2]);
    expect(ids(plan.tx, 'FastEthernet0/1')).toEqual([2]);
    expect(ids(plan.rx, 'FastEthernet0/2')).toEqual([]);
    expect(ids(plan.tx, 'FastEthernet0/2')).toEqual([1]);
    expect(ids(plan.rx, 'FastEthernet0/3')).toEqual([1]);
    expect(ids(plan.tx, 'FastEthernet0/3')).toEqual([1]);
    expect(plan.rx.has('FastEthernet0/24')).toBe(false);
    expect(plan.tx.has('FastEthernet0/24')).toBe(false);
    expect(ids(plan.vlanRx, 10)).toEqual([2]);
    expect([...plan.destinations.keys()]).toEqual(['FastEthernet0/24', 'FastEthernet0/23']);
    expect(plan.rx.has('FastEthernet0/9')).toBe(false);
    expect(plan.destinations.has('FastEthernet0/22')).toBe(false);
  });

  it('wording helpers', () => {
    expect(spanCause(1)).toBe('monitor session 1');
    expect(spanDestinationDetail(2)).toBe('the port is the destination of monitor session 2');
  });

  it('bounds imported ranges and combined lists before expansion', () => {
    expect(spanInterfaceList(['FastEthernet0/1', '-', '99999999999999999999'])).toBeUndefined();
    expect(spanInterfaceList(['FastEthernet0/9007199254740992', '-', '9007199254740993'])).toBeUndefined();
    expect(spanInterfaceList(['FastEthernet0/1', '-', '4097'])).toBeUndefined();
    expect(spanInterfaceList(['FastEthernet0/1', '-', '4096,', 'GigabitEthernet0/1'])).toBeUndefined();
    expect(spanInterfaceList(['FastEthernet0/1', '-', '48'])).toHaveLength(48);
  });
});

// ── eth-switch on a real world ───────────────────────────────────────────────────────────────────────────────

const FA1 = 'FastEthernet0/1';
const FA5 = 'FastEthernet0/5';
const FA24 = 'FastEthernet0/24';
const PC_PORT = 'GigabitEthernet0';
const INJ_PORT = 'GigabitEthernet0';
const A = '02:4e:66:00:00:05';
const BOOT = 120 * SEC;

function noP3(): StagedFactoryOverlay {
  const out: Record<string, ProcessFactory | undefined> = {};
  for (const p of P3_DAEMONS) out[p] = undefined;
  return out;
}

function configText(sections: readonly (readonly string[])[]): string {
  return [...sections.flatMap((s) => [...s, '!']), 'end', ''].join('\n');
}

/** SW1: `global` lines, `fa5` lines on Fa0/5; Fa0/1 and Fa0/24 are portfast access ports. */
function sw1Config(global: readonly string[], fa5: readonly string[] = []): string {
  return configText([
    ['hostname SW1'],
    ['vlan 10'],
    ['vlan 20'],
    [`interface ${FA1}`, ' spanning-tree portfast'],
    [`interface ${FA5}`, ' spanning-tree portfast', ...fa5.map((l) => ` ${l}`)],
    [`interface ${FA24}`, ' spanning-tree portfast'],
    ...(global.length === 0 ? [] : [global]),
  ]);
}

/** SW1, PC1 on Fa0/1, the injector on Fa0/5, the analyser (a PC) on Fa0/24; booted. */
function world(sw: string, seed = 34, discovery = false, stp = true): Simulation {
  const sim = createStagedSimulation({ seed, stage: 'P3c', factories: withInjector({ ...(discovery ? {} : noP3()), ...(stp ? {} : { stp: undefined }) }) });
  sim.addDevice({ id: 'sw1', type: 'switch.nfc2960', name: 'SW1', startupConfig: sw });
  sim.addDevice({ id: 'pc1', type: 'pc.nfpc', name: 'PC1', startupConfig: pcConfig('PC1', '192.168.10.1', '255.255.255.0') });
  sim.addDevice({ id: 'station', type: INJECTOR_HOST_TYPE, name: 'STATION' });
  sim.addDevice({ id: 'mon', type: 'pc.nfpc', name: 'MON' });
  sim.addLink({ id: 'l_pc1', a: { device: 'pc1', port: PC_PORT }, b: { device: 'sw1', port: FA1 } });
  sim.addLink({ id: 'l_station', a: { device: 'station', port: INJ_PORT }, b: { device: 'sw1', port: FA5 } });
  sim.addLink({ id: 'l_mon', a: { device: 'mon', port: PC_PORT }, b: { device: 'sw1', port: FA24 } });
  sim.runFor(BOOT);
  return sim;
}

/** A broadcast frame (a gratuitous ARP) and a unicast to a station SW1 does not know (flooded). */
const BCAST: readonly LayerSpec[] = arpFrame({ sha: A, spa: '192.168.10.99' });
const UNICAST: readonly LayerSpec[] = arpFrame({ sha: A, spa: '192.168.10.99', dstMac: '02:00:00:00:00:99' });

/** Inject `count` frames from the station, run to idle, return the events since. */
function inject(sim: Simulation, frames: readonly (readonly LayerSpec[])[], count: number): TraceEvent[] {
  const t0 = sim.trace(0).next;
  injectFrames(sim, { from: 'station', port: INJ_PORT, frames, count, spacingNs: 10 * MS });
  sim.runToIdle();
  return sim.trace(t0).events;
}

type Rx = Extract<TraceEvent, { kind: 'frameRx' }>;
const rxAt = (evs: readonly TraceEvent[], device: string): Rx[] => ofKind(evs, 'frameRx').filter((e) => e.device === device && e.pdu.tag === INJECTED_TAG);
const txOn = (evs: readonly TraceEvent[], port: string) => ofKind(evs, 'frameTx').filter((e) => e.from.device === 'sw1' && e.from.port === port);
const mirrored = (sim: Simulation, e: { pdu: { id: number } }): boolean => sim.pdu(e.pdu.id)!.meta.mirror === true;
const spanDrops = (evs: readonly TraceEvent[]) => ofKind(evs, 'drop').filter((e) => e.reason === 'span-destination');

const SESSION_FA5_BOTH = ['monitor session 1 source interface FastEthernet0/5 both', 'monitor session 1 destination interface FastEthernet0/24'];

describe('[S34] rx copies (as received) on the destination', () => {
  it('every frame received on the source is copied once, with meta.mirror, a new id and the original as parent', () => {
    const sim = world(sw1Config(SESSION_FA5_BOTH));
    const evs = inject(sim, [BCAST], 5);
    const inSw = rxAt(evs, 'sw1');
    const atPc = rxAt(evs, 'pc1');
    const atMon = rxAt(evs, 'mon');
    expect(inSw).toHaveLength(5);
    expect(atPc).toHaveLength(5);
    expect(atMon).toHaveLength(5);
    // PC1 gets the bridged frames themselves (not copies); the analyser gets copies only
    expect(atPc.every((e) => !mirrored(sim, e))).toBe(true);
    expect(atMon.every((e) => mirrored(sim, e))).toBe(true);
    const originals = inSw.map((e) => e.pdu.id);
    const copies = atMon.map((e) => sim.pdu(e.pdu.id)!);
    expect(new Set(copies.map((c) => c.id)).size).toBe(5);
    expect(copies.every((c) => !originals.includes(c.id))).toBe(true);
    expect(copies.map((c) => c.meta.parent)).toEqual(originals);
    // the originals stay unmarked; the copy keeps the frame's bytes (the ARP as received)
    expect(originals.every((id) => sim.pdu(id)!.meta.mirror === undefined)).toBe(true);
    expect(copies.every((c) => c.layers.map((l) => l.proto).join(',') === 'ethernet,arp')).toBe(true);
    // nothing arrives at the destination other than copies: the flood skipped Fa0/24
    expect(txOn(evs, FA24).every((e) => mirrored(sim, e))).toBe(true);
  });

  it('an rx-only source copies what it receives and not what it sends; a tx-only source the reverse', () => {
    const rxOnly = world(sw1Config(['monitor session 1 source interface FastEthernet0/1 rx', 'monitor session 1 destination interface FastEthernet0/24']));
    let evs = inject(rxOnly, [BCAST], 4);
    expect(rxAt(evs, 'pc1')).toHaveLength(4); // flooded out of Fa0/1 (sent, not received): no copy
    expect(rxAt(evs, 'mon')).toHaveLength(0);
    expect(txOn(evs, FA24)).toHaveLength(0);

    const txOnly = world(sw1Config(['monitor session 1 source interface FastEthernet0/1 tx', 'monitor session 1 destination interface FastEthernet0/24']));
    evs = inject(txOnly, [BCAST, UNICAST], 6);
    expect(rxAt(evs, 'pc1')).toHaveLength(6);
    const atMon = rxAt(evs, 'mon');
    expect(atMon).toHaveLength(6);
    expect(atMon.every((e) => mirrored(txOnly, e))).toBe(true);
    // the tx copy is of the frame AS SENT on Fa0/1: its parent is the copy eth-switch sent there, not the arrival
    const sentOnFa1 = txOn(evs, FA1).map((e) => e.pdu.id);
    expect(atMon.map((e) => txOnly.pdu(e.pdu.id)!.meta.parent)).toEqual(sentOnFa1);
  });

  it('`both` copies each direction once: copies on the destination = frames received on + frames sent on the source', () => {
    const sim = world(sw1Config(SESSION_FA5_BOTH));
    const t0 = sim.trace(0).next;
    // PC1 resolves an unknown host: its ARP requests flood out of Fa0/5 (tx copies); the station's frames arrive there (rx copies)
    ping(sim, 'pc1', '192.168.10.77');
    inject(sim, [BCAST], 3);
    const evs = sim.trace(t0).events;
    const received = ofKind(evs, 'frameRx').filter((e) => e.device === 'sw1' && e.port === FA5).length;
    const sent = txOn(evs, FA5).length;
    expect(received).toBe(3);
    expect(sent).toBeGreaterThan(0);
    const copies = txOn(evs, FA24);
    expect(copies).toHaveLength(received + sent);
    expect(copies.every((e) => mirrored(sim, e))).toBe(true);
    // not one frame left Fa0/24 that was not a copy
    expect(ofKind(evs, 'frameRx').filter((e) => e.device === 'mon' && !mirrored(sim, e))).toHaveLength(0);
  });

  it('mirrors every physical TX, including STP and CDP, exactly once', () => {
    const sim = world(sw1Config(['monitor session 1 source interface FastEthernet0/1 tx', 'monitor session 1 destination interface FastEthernet0/24']), 74, true);
    const start = sim.trace(0).next;
    sim.runFor(65 * SEC);
    const evs = sim.trace(start).events;
    const sent = txOn(evs, FA1);
    expect(sent.some((e) => e.pdu.tag === 'bpdu')).toBe(true);
    expect(sent.some((e) => e.pdu.tag === 'cdp')).toBe(true);
    const copies = txOn(evs, FA24);
    expect(copies.every((e) => mirrored(sim, e))).toBe(true);
    expect(copies.map((e) => sim.pdu(e.pdu.id)!.meta.parent)).toEqual(sent.map((e) => e.pdu.id));
  });
});

describe('[S34] the destination rule', () => {
  it('drops excess mirror copies at a slow analyzer without dropping the original source traffic', () => {
    const sim = world(sw1Config(['monitor session 1 source interface FastEthernet0/5 rx', 'monitor session 1 destination interface FastEthernet0/24']));
    expect(sim.configure('sw1', ['interface FastEthernet0/24', 'speed 10', 'duplex full']).ok).toBe(true);
    sim.removeDevice('mon');
    sim.addDevice({ id: 'mon', name: 'MON', type: 'router.nf2911', startupConfig: configText([
      ['interface GigabitEthernet0/0', ' speed 10', ' duplex full', ' no shutdown'],
    ]) });
    sim.addLink({ id: 'slow-mon', a: { device: 'mon', port: 'GigabitEthernet0/0' }, b: { device: 'sw1', port: FA24 } });
    sim.runFor(50 * SEC);
    const cursor = sim.trace(0).next;
    // 100 Mb/s source, 10 Mb/s destination: source remains below its own queue limit.
    injectFrames(sim, { from: 'station', port: INJ_PORT, frames: [BCAST], count: 1200, spacingNs: 10_000 });
    sim.runFor(SEC);
    const events = sim.trace(cursor).events;
    expect(rxAt(events, 'pc1')).toHaveLength(1200);
    const overflow = ofKind(events, 'drop').filter((e) => e.device === 'sw1' && e.port === FA24 && e.reason === 'queue-full');
    expect(overflow.length).toBeGreaterThan(0);
    expect(overflow.every((e) => sim.pdu(e.pdu.id)!.meta.mirror !== undefined)).toBe(true);
    expect(rxAt(events, 'mon').length + overflow.length).toBe(1200);
  });
  it.each([true, false])('removes the last SVI carrier and restores it when monitoring stops (STP %s)', (stp) => {
    const config = sw1Config(['interface Vlan10', ' ip address 192.168.10.254 255.255.255.0', ' no shutdown'], ['switchport mode access', 'switchport access vlan 10']);
    const sim = world(config, 75, true, stp);
    const sw = sim.device('sw1')!;
    expect(sw.port('Vlan10')!.operUp).toBe(true);
    sw.applyActions('sim', [], sim.now);
    expect(sw.applyConfigLine([], ['monitor', 'session', '1', 'source', 'interface', FA1, 'rx'], false).ok).toBe(true);
    expect(sw.applyConfigLine([], ['monitor', 'session', '1', 'destination', 'interface', FA5], false).ok).toBe(true);
    expect(sw.port('Vlan10')!.operUp).toBe(false);
    expect(sw.applyConfigLine([], ['monitor', 'session', '1'], true).ok).toBe(true);
    sim.runFor(3 * SEC);
    expect(sw.port('Vlan10')!.operUp).toBe(true);
  });
  it('carries copies only with real STP and discovery enabled, then rejoins STP when monitoring is removed', () => {
    const sim = world(sw1Config(SESSION_FA5_BOTH), 73, true);
    const sw = sim.device('sw1')!;
    const stp = () => sw.tables.get<StpPortRow>('stp')!.rows().filter((r) => r.port === FA24);
    expect(stp()).toEqual([]);
    const before = sim.trace(0).next;
    inject(sim, [BCAST], 2);
    sim.runFor(65 * SEC);
    const output = txOn(sim.trace(before).events, FA24);
    expect(output.length).toBeGreaterThan(0);
    expect(output.every((e) => mirrored(sim, e))).toBe(true);
    sw.applyActions('sim', [], sim.now);
    expect(sw.applyConfigLine([], ['monitor', 'session', '1'], true).ok).toBe(true);
    const removed = sim.trace(0).next;
    sim.runFor(5 * SEC);
    expect(stp().length).toBeGreaterThan(0);
    expect(txOn(sim.trace(removed).events, FA24).some((e) => e.pdu.tag === 'bpdu' && !mirrored(sim, e))).toBe(true);
  });
  it('drops what it receives `span-destination` with the session in the detail; nothing is bridged or learned from it', () => {
    // the station's port is the destination; PC1's port is the source
    const sim = world(sw1Config(['monitor session 1 source interface FastEthernet0/1 both', 'monitor session 1 destination interface FastEthernet0/5']));
    const evs = inject(sim, [BCAST], 3);
    expect(rxAt(evs, 'sw1')).toHaveLength(3);
    const drops = spanDrops(evs);
    expect(drops).toHaveLength(3);
    expect(drops.every((d) => d.device === 'sw1' && d.port === FA5 && d.detail === spanDestinationDetail(1))).toBe(true);
    expect(rxAt(evs, 'pc1')).toHaveLength(0);
    expect(rxAt(evs, 'mon')).toHaveLength(0);
    expect(sim.device('sw1')!.tables.get<CamRow>('cam')!.rows().some((r) => r.mac === A)).toBe(false);
  });

  it('is never a flood target: a broadcast reaches every other access port but the destination carries copies only', () => {
    const sim = world(sw1Config(['monitor session 1 source interface FastEthernet0/1 rx', 'monitor session 1 destination interface FastEthernet0/24']));
    const evs = inject(sim, [BCAST], 2);
    expect(rxAt(evs, 'pc1')).toHaveLength(2);
    expect(txOn(evs, FA24)).toHaveLength(0);
    expect(rxAt(evs, 'mon')).toHaveLength(0);
  });
});

describe('[S34] a VLAN source copies what is received in the VLAN', () => {
  it('copies the frames of the source VLAN only', () => {
    const in10 = world(sw1Config(['monitor session 1 source vlan 10', 'monitor session 1 destination interface FastEthernet0/24'], ['switchport mode access', 'switchport access vlan 10']));
    let evs = inject(in10, [BCAST], 4);
    expect(rxAt(evs, 'mon')).toHaveLength(4);
    expect(rxAt(evs, 'mon').every((e) => mirrored(in10, e))).toBe(true);
    expect(rxAt(evs, 'pc1')).toHaveLength(0); // PC1 is in VLAN 1

    const in20 = world(sw1Config(['monitor session 1 source vlan 20', 'monitor session 1 destination interface FastEthernet0/24'], ['switchport mode access', 'switchport access vlan 10']));
    evs = inject(in20, [BCAST], 4);
    expect(rxAt(evs, 'mon')).toHaveLength(0);
  });
});

describe('[S34] the copy\'s tag', () => {
  const TAGGED: readonly LayerSpec[] = arpFrame({ sha: A, spa: '192.168.10.99', vlan: 10 });
  const trunk = ['switchport mode trunk', 'switchport trunk allowed vlan 1,10,20'];

  it('is popped without `encapsulation replicate` (cause `monitor session <n>`) and kept with it', () => {
    const plain = world(sw1Config(SESSION_FA5_BOTH, trunk));
    let evs = inject(plain, [TAGGED], 3);
    let atMon = rxAt(evs, 'mon');
    expect(atMon).toHaveLength(3);
    expect(atMon.every((e) => e.pdu.vlan === undefined)).toBe(true);
    // the pop is a provenance mutation of the COPY alone, with the session's line as its cause
    const pops = ofKind(evs, 'mutation').filter((e) => e.mutation.device === 'sw1' && e.mutation.cause === spanCause(1));
    expect(pops.length).toBeGreaterThanOrEqual(3);
    expect([...new Set(pops.map((p) => p.pdu))]).toEqual(atMon.map((e) => e.pdu.id));
    // the original kept its tag on arrival
    expect(rxAt(evs, 'sw1').every((e) => e.pdu.vlan === 10)).toBe(true);

    const replicate = world(sw1Config(['monitor session 1 source interface FastEthernet0/5 both', 'monitor session 1 destination interface FastEthernet0/24 encapsulation replicate'], trunk));
    evs = inject(replicate, [TAGGED], 3);
    atMon = rxAt(evs, 'mon');
    expect(atMon).toHaveLength(3);
    expect(atMon.every((e) => e.pdu.vlan === 10)).toBe(true);
    expect(ofKind(evs, 'mutation').filter((e) => e.mutation.cause === spanCause(1))).toHaveLength(0);
  });
});

describe('[S34] silence: an incomplete session copies nothing', () => {
  it.each([
    ['a source without a destination', ['monitor session 1 source interface FastEthernet0/5 both']],
    ['a destination without a source', ['monitor session 1 destination interface FastEthernet0/24']],
    ['no session', []],
  ])('%s: the would-be destination bridges as an ordinary port and no frame is a mirror', (_name, lines) => {
    const sim = world(sw1Config(lines));
    const evs = inject(sim, [BCAST], 3);
    expect(rxAt(evs, 'pc1')).toHaveLength(3);
    expect(rxAt(evs, 'mon')).toHaveLength(3); // the flood itself
    expect(ofKind(evs, 'frameTx').some((e) => mirrored(sim, e))).toBe(false);
    expect(spanDrops(evs)).toHaveLength(0);
  });
});
