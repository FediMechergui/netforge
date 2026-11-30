/**
 * ip.mtu-egress — [S17a] the egress MTU check of `arp.sendVia` (protocols/arp.ts; ARCHITECTURE-P3C §3.8 steps 2–4,
 * §7 W2b l3) on the fake device context of test/arp.harness.ts:
 *  • a datagram that fits takes the P1 path unchanged: no event, no debug line, no new PDU and no change to its IPv4 id;
 *  • too big with DF set: drop `mtu-exceeded` ("… and Don't Fragment is set") plus `icmp.error {3, 4, param: <mtu>}`
 *    to icmpv4; a datagram this device originated fails with the same reason and no ICMP;
 *  • too big with DF clear: drop "…; fragmentation is not simulated", no ICMP;
 *  • the egress MTU is the interface's `ip mtu` when one is stored (read at init and on its config delta, names
 *    case-insensitive), else the port MTU; serial links use the port MTU; a tunnel port is never checked here (gre
 *    keeps its own D15 check);
 *  • `readIpMtus` is pure and bounded (68–9216; the later line wins).
 */
import { describe, expect, it } from 'vitest';
import type { ConfigDelta } from '../src/contracts/config.js';
import type { Action } from '../src/contracts/process.js';
import { ICMP_DEST_UNREACHABLE, ICMP_UNREACH_FRAG_NEEDED, IPPROTO_ICMP } from '../src/contracts/pdu.js';
import type { Pdu } from '../src/contracts/pdu.js';
import { createConfigAst } from '../src/cli/config-ast.js';
import { IPV4_FLAG_DF, createArp, mtuExceededDetail, readIpMtus } from '../src/protocols/arp.js';
import { drops, makeHarness, sends, timers, type Harness } from './arp.harness.js';

const GI0 = 'GigabitEthernet0/0';
const GI1 = 'GigabitEthernet0/1';
const S0 = 'Serial0/0/0';
const TUN = 'Tunnel0';
const MAC0 = '00:1f:00:00:00:10';
const MAC1 = '00:1f:00:00:00:11';
const ME0 = '10.0.0.1';
const PEER = '10.0.0.2';
const TRANSIT_SRC = '10.0.1.5';
const IP_HEADER = 20;
const ICMP_HEADER = 8;

const requests = (actions: Action[]) => actions.filter((a): a is Extract<Action, { type: 'request' }> => a.type === 'request');

function router(): Harness {
  return makeHarness({
    kind: 'router',
    ports: [
      { id: GI0, mac: MAC0, address: ME0 },
      { id: GI1, mac: MAC1, address: '10.0.1.1' },
    ],
  });
}

/** An IPv4 echo request of exactly `total` bytes (the IPv4 total length), DF set when `df`. */
function sized(h: Harness, src: string, dst: string, total: number, df = false): Pdu {
  const fields: Record<string, string | number> = { src, dst, protocol: IPPROTO_ICMP, ttl: 64 };
  if (df) fields.flags = IPV4_FLAG_DF;
  return h.build([
    { proto: 'ipv4', fields },
    { proto: 'icmpv4', fields: { type: 8, code: 0, id: 1, seq: 1 } },
    { proto: 'payload', fields: { data: new Uint8Array(total - IP_HEADER - ICMP_HEADER) } },
  ]);
}

function sendVia(h: Harness, arp: ReturnType<typeof createArp>, pdu: Pdu, iface = GI0, nextHop = PEER): Action[] {
  return arp.onRequest!(h.ctx, { kind: 'arp.sendVia', pdu, nextHop, iface, cause: 'connected' });
}

describe('ip.mtu-egress [S17a]: the fast path', () => {
  it('a datagram that fits takes the P1 path: same actions, no debug line, no new PDU, the IPv4 id untouched', () => {
    const h = router();
    const arp = createArp();
    arp.init!(h.ctx);
    const small = sized(h, TRANSIT_SRC, PEER, 100);
    const debugBefore = h.debug.length;
    const eventsBefore = h.events.length;
    const a1 = sendVia(h, arp, small);
    expect(a1.map((a) => a.type)).toEqual(['send', 'timer']);
    const lineCost = h.debug.length - debugBefore;
    const eventCost = h.events.length - eventsBefore;
    expect(sends(a1)[0]!.pdu.meta.tag).toBe('arp-request');

    // exactly the MTU, on a second next hop: the same number of debug lines and events as the small one
    const h2 = router();
    const arp2 = createArp();
    arp2.init!(h2.ctx);
    const full = sized(h2, TRANSIT_SRC, PEER, 1500);
    expect(full.get('ipv4.totalLength')).toBe(1500);
    const id = full.get('ipv4.id');
    const d2 = h2.debug.length;
    const e2 = h2.events.length;
    const a2 = sendVia(h2, arp2, full);
    expect(a2.map((a) => a.type)).toEqual(['send', 'timer']);
    expect(h2.debug.length - d2).toBe(lineCost);
    expect(h2.events.length - e2).toBe(eventCost);
    expect(full.get('ipv4.id')).toBe(id);
    expect(h2.debug.some((d) => d.message.includes('MTU'))).toBe(false);
    expect(timers(a2)).toHaveLength(1);
  });
});

describe('ip.mtu-egress [S17a]: too big', () => {
  it('DF set, transit: drop mtu-exceeded with the original detail and ICMP 3/4 carrying the next-hop MTU', () => {
    const h = router();
    const arp = createArp();
    arp.init!(h.ctx);
    const big = sized(h, TRANSIT_SRC, PEER, 1600, true);
    expect(big.get('ipv4.flags')).toBe(IPV4_FLAG_DF);
    const actions = sendVia(h, arp, big);
    expect(actions.map((a) => a.type)).toEqual(['drop', 'request']);
    expect(drops(actions)[0]).toEqual({
      type: 'drop', pdu: big, reason: 'mtu-exceeded', port: GI0,
      detail: `larger than the MTU of ${GI0} (1500 bytes) and Don't Fragment is set`,
    });
    expect(requests(actions)[0]).toEqual({
      type: 'request', to: 'icmpv4',
      req: { kind: 'icmp.error', original: big, type: ICMP_DEST_UNREACHABLE, code: ICMP_UNREACH_FRAG_NEEDED, param: 1500 },
    });
    // nothing was resolved or queued
    expect(h.tables.arp.rows()).toEqual([]);
    expect(arp.stateSnapshot().state).toMatchObject({ requestsSent: 0, pending: [] });
    expect(h.debug.at(-1)!.message).toBe(`cannot send a 1600-byte packet to ${PEER} on ${GI0}: larger than the MTU of ${GI0} (1500 bytes) and Don't Fragment is set`);
  });

  it('DF set, originated here: the same drop and no ICMP', () => {
    const h = router();
    const arp = createArp();
    arp.init!(h.ctx);
    const own = sized(h, ME0, PEER, 1600, true);
    const actions = sendVia(h, arp, own);
    expect(actions.map((a) => a.type)).toEqual(['drop']);
    expect(drops(actions)[0]!.reason).toBe('mtu-exceeded');
    expect(drops(actions)[0]!.detail).toBe(mtuExceededDetail(GI0, 1500, true));
  });

  it('DF clear: drop "fragmentation is not simulated" and no ICMP', () => {
    const h = router();
    const arp = createArp();
    arp.init!(h.ctx);
    const big = sized(h, TRANSIT_SRC, PEER, 1501);
    const actions = sendVia(h, arp, big);
    expect(actions.map((a) => a.type)).toEqual(['drop']);
    expect(drops(actions)[0]!.detail).toBe(`larger than the MTU of ${GI0} (1500 bytes); fragmentation is not simulated`);
    expect(mtuExceededDetail(GI0, 1500, false)).toBe(drops(actions)[0]!.detail);
  });

  it('a serial HDLC port uses the port MTU; one that fits is framed as before', () => {
    const h = makeHarness({ kind: 'router', ports: [{ id: S0, mac: MAC0, address: '10.9.9.1', kind: 'serial', encap: 'hdlc', role: 'wan' }] });
    const arp = createArp();
    arp.init!(h.ctx);
    const big = sized(h, TRANSIT_SRC, '10.9.9.2', 1600, true);
    const a = sendVia(h, arp, big, S0, '10.9.9.2');
    expect(a.map((x) => x.type)).toEqual(['drop', 'request']);
    expect(drops(a)[0]!.detail).toBe(mtuExceededDetail(S0, 1500, true));
    const fits = sized(h, TRANSIT_SRC, '10.9.9.2', 1500, true);
    const b = sendVia(h, arp, fits, S0, '10.9.9.2');
    expect(b.map((x) => x.type)).toEqual(['send']);
    expect(fits.layer('hdlc')).toBeDefined();
  });

  it('a tunnel port is never checked here: the oversize datagram is handed to the tunnel owner', () => {
    const h = makeHarness({ kind: 'router', ports: [{ id: TUN, mac: MAC0, address: '172.16.0.1', kind: 'virtual', encap: 'tunnel', role: 'tunnel' }] });
    const arp = createArp();
    arp.init!(h.ctx);
    const big = sized(h, TRANSIT_SRC, '172.16.0.2', 1600, true);
    const a = sendVia(h, arp, big, TUN, '172.16.0.2');
    expect(a.map((x) => x.type)).toEqual(['send']);
    expect(sends(a)[0]!.port).toBe(TUN);
    expect(drops(a)).toEqual([]);
  });
});

describe('ip.mtu-egress [S17a]: the physical ip mtu read', () => {
  it('readIpMtus: one value per interface section, in range, the later line wins, tunnels read too', () => {
    const ast = createConfigAst();
    ast.set([], ['interface', GI0]);
    ast.set([], ['interface', GI1]);
    ast.set([], ['interface', TUN]);
    expect([...readIpMtus(ast)]).toEqual([]);
    ast.set([['interface', GI0]], ['ip', 'mtu', '1400']);
    ast.set([['interface', TUN]], ['ip', 'mtu', '1476']);
    expect([...readIpMtus(ast)]).toEqual([[GI0, 1400], [TUN, 1476]]);
    ast.set([['interface', GI0]], ['ip', 'mtu', '1300']);
    expect(readIpMtus(ast).get(GI0)).toBe(1300);
    ast.set([['interface', GI1]], ['ip', 'mtu', '67']);
    expect(readIpMtus(ast).has(GI1)).toBe(false);
    ast.set([['interface', GI1]], ['ip', 'mtu', '9217']);
    expect(readIpMtus(ast).has(GI1)).toBe(false);
    ast.set([['interface', GI1]], ['ip', 'mtu', '9216']);
    expect(readIpMtus(ast).get(GI1)).toBe(9216);
    ast.unset([['interface', GI0]], ['ip', 'mtu']);
    expect(readIpMtus(ast).has(GI0)).toBe(false);
  });

  it('a stored ip mtu is the egress MTU: read at init, re-read on its delta, dropped with its removal', () => {
    const h = router();
    const arp = createArp();
    const set = h.ctx.config.set([['interface', GI0]], ['ip', 'mtu', '1400']) as ConfigDelta;
    arp.init!(h.ctx);
    const p1450 = sized(h, TRANSIT_SRC, PEER, 1450, true);
    let a = sendVia(h, arp, p1450);
    expect(a.map((x) => x.type)).toEqual(['drop', 'request']);
    expect(drops(a)[0]!.detail).toBe(mtuExceededDetail(GI0, 1400, true));
    expect((requests(a)[0]!.req as { param: number }).param).toBe(1400);
    // the other interface keeps the port MTU
    const viaGi1 = sized(h, TRANSIT_SRC, '10.0.1.2', 1450, true);
    expect(sendVia(h, arp, viaGi1, GI1, '10.0.1.2').map((x) => x.type)).toEqual(['send', 'timer']);
    // exactly ip mtu fits: the first resolution of PEER starts (the dropped ones queued nothing)
    expect(sendVia(h, arp, sized(h, TRANSIT_SRC, PEER, 1400, true)).map((x) => x.type)).toEqual(['send', 'timer']);
    // the delta path: a new value, then the removal
    const re = h.ctx.config.set([['interface', GI0]], ['ip', 'mtu', '1200']) as ConfigDelta;
    expect(re).toBeDefined();
    arp.onConfig(h.ctx, re);
    a = sendVia(h, arp, sized(h, TRANSIT_SRC, PEER, 1300, true));
    expect(drops(a)[0]!.detail).toBe(mtuExceededDetail(GI0, 1200, true));
    const un = h.ctx.config.unset([['interface', GI0]], ['ip', 'mtu']) as ConfigDelta;
    expect(un).toBeDefined();
    arp.onConfig(h.ctx, un);
    expect(sendVia(h, arp, sized(h, TRANSIT_SRC, PEER, 1450, true)).map((x) => x.type)).toEqual([]);
    expect(set).toBeDefined();
  });

  it('a name stored in another case still finds the port', () => {
    const h = router();
    const arp = createArp();
    h.ctx.config.set([['interface', GI0.toLowerCase()]], ['ip', 'mtu', '1000']);
    arp.init!(h.ctx);
    const a = sendVia(h, arp, sized(h, TRANSIT_SRC, PEER, 1001, false));
    expect(drops(a)[0]!.detail).toBe(mtuExceededDetail(GI0, 1000, false));
  });
});
