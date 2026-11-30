/**
 * ip.ipv6.acl-hooks — [S11] the traffic-filter hooks of protocols/ipv6.ts (ARCHITECTURE-P3C §3.6, §2.4 `acl.filter`
 * family 6 / `ipv6.resume`, RC8 (c), §7 W2b l3) on real device runtimes (test/ip6.harness.ts) with a FAKE acl daemon
 * appended to the router model that answers exactly as the contract says (`[onPermit]`, or a drop):
 *  • without an `ipv6 traffic-filter` line nothing is filtered, even with acl in the model;
 *  • inbound: right after the rx line, BEFORE the for-me test and forwarding (ND addressed to the router is filtered
 *    too), `acl.filter {family 6, dir 'in', iface, pdu, onPermit: ipv6.resume {after 'acl-in'}}`, no `inPort`; the
 *    resumed packet continues at the for-me test and is never filtered again;
 *  • outbound: after the hop-limit decrement, `acl.filter {family 6, dir 'out', iface: egress, inPort: ingress, pdu,
 *    onPermit: nd.sendVia}`; locally originated packets are never filtered;
 *  • a deny answers a drop and nothing leaves; removing the line stops the hooks ('ipv6 routing' lines both ways);
 *  • with the line stored but no acl in the model, the packet paths are P1's.
 */
import { describe, expect, it } from 'vitest';
import type { Pdu } from '../src/contracts/pdu.js';
import type { Action, Process, ProcessRequest } from '../src/contracts/process.js';
import { SEC } from '../src/contracts/time.js';
import { eui64Address } from '../src/core/addr6.js';
import { BOOT_NS, createWorld6, type World6 } from './ip6.harness.js';

const PC = 'GigabitEthernet0';
const G0 = 'GigabitEthernet0/0';
const G1 = 'GigabitEthernet0/1';
const LIST = 'NO-WEB6';

type FilterReq = Extract<ProcessRequest, { kind: 'acl.filter' }>;

/** A fake acl daemon: records every request and answers by `verdict` (permit → [onPermit], deny → a drop). */
function fakeAcl(verdict: (req: FilterReq) => 'permit' | 'deny' = () => 'permit'): Process & { requests: FilterReq[]; hopLimits: Map<number, number> } {
  const requests: FilterReq[] = [];
  /** The hop limit of each filtered PDU AT THE TIME of its request (the PDU object itself travels on and is mutated). */
  const hopLimits = new Map<number, number>();
  return {
    name: 'acl',
    requests,
    hopLimits,
    onPdu: () => [],
    onTimer: () => [],
    onConfig: () => [],
    onRequest(_ctx, req): Action[] {
      if (req.kind !== 'acl.filter') return [];
      requests.push(req);
      hopLimits.set(req.pdu.id, Number(req.pdu.layer('ipv6')!.fields.hopLimit));
      return verdict(req) === 'permit' ? [req.onPermit] : [{ type: 'drop', pdu: req.pdu, reason: 'acl-deny', detail: 'fake deny', port: req.iface }];
    },
    stateSnapshot: () => ({ process: 'acl', state: {} }),
    debugEvents: () => [],
  };
}

/**
 * PC1 (2001:db8:1::/64, SLAAC) — R1 — (2001:db8:12::/64) — R2 — PC2 (2001:db8:2::/64, SLAAC), static routes both ways.
 * With `acl` the routers' model runs the fake acl daemon.
 */
function chain(acl?: Process, r1Early: readonly (readonly [port: string, line: string])[] = []): World6 {
  const w = createWorld6(acl === undefined ? { seed: 2 } : { seed: 2, routerProcesses: ['acl'], extra: { acl: () => acl } });
  w.add('pc1', 'pc');
  w.add('r1', 'router');
  w.add('r2', 'router');
  w.add('pc2', 'pc');
  w.link({ device: 'pc1', port: PC }, { device: 'r1', port: G0 });
  w.link({ device: 'r1', port: G1 }, { device: 'r2', port: G1 });
  w.link({ device: 'r2', port: G0 }, { device: 'pc2', port: PC });
  w.runFor(BOOT_NS);
  w.global('r1', 'ipv6 unicast-routing', 'ipv6 route 2001:db8:2::/64 2001:db8:12::2');
  w.global('r2', 'ipv6 unicast-routing', 'ipv6 route 2001:db8:1::/64 2001:db8:12::1');
  w.iface('r1', G0, 'ipv6 address 2001:db8:1::1/64', 'no shutdown');
  w.iface('r1', G1, 'ipv6 address 2001:db8:12::1/64', 'no shutdown');
  w.iface('r2', G0, 'ipv6 address 2001:db8:2::1/64', 'no shutdown');
  w.iface('r2', G1, 'ipv6 address 2001:db8:12::2/64', 'no shutdown');
  // lines R1 holds before the PCs come up (so their ND and RS cross a list that already exists)
  for (const [port, line] of r1Early) w.iface('r1', port, line);
  w.iface('pc1', PC, 'ipv6 address autoconfig');
  w.iface('pc2', PC, 'ipv6 address autoconfig');
  w.runFor(6 * SEC);
  return w;
}

const slaacOf = (w: World6, dev: string, prefix: string): string => eui64Address(prefix, 64, w.dev(dev).port(PC)!.mac)!;
const pc1 = (w: World6) => slaacOf(w, 'pc1', '2001:db8:1::');
const pc2 = (w: World6) => slaacOf(w, 'pc2', '2001:db8:2::');
const icmp6Type = (pdu: Pdu): unknown => pdu.layer('icmpv6')?.fields.type;
const routingLines = (w: World6, dev: string): string[] =>
  w.dev(dev).recentDebug(200).filter((d) => d.process === 'ipv6' && d.category === 'ipv6 routing' && d.message.includes('filter')).map((d) => d.message);
const packetLines = (w: World6, dev: string): string[] =>
  w.dev(dev).recentDebug(200).filter((d) => d.process === 'ipv6' && d.message.startsWith('filtering')).map((d) => d.message);

function ping(w: World6, from: string, target: string, session: string, count = 2): void {
  w.request(from, 'icmpv6', { kind: 'icmp6.ping', session, target, count, timeoutNs: 2 * SEC, sizeBytes: 100 });
  w.runFor(count * SEC + SEC);
}

describe('ip.ipv6.acl-hooks [S11]: silence', () => {
  it('without a traffic-filter line nothing reaches acl, even with acl in the model', () => {
    const acl = fakeAcl();
    const w = chain(acl);
    ping(w, 'pc1', pc2(w), 's');
    expect(w.output('s')).toContain('!!');
    expect(acl.requests).toEqual([]);
    expect(routingLines(w, 'r1')).toEqual([]);
  });

  it('with the line stored but no acl in the model, the paths are P1\'s: no hook, the ping passes', () => {
    const w = chain();
    w.iface('r1', G0, `ipv6 traffic-filter ${LIST} in`);
    w.iface('r1', G1, `ipv6 traffic-filter ${LIST} out`);
    ping(w, 'pc1', pc2(w), 's');
    expect(w.output('s')).toContain('!!');
    expect(packetLines(w, 'r1')).toEqual([]);
    expect(w.kinds('drop').filter((d) => d.device === 'r1' && d.reason === 'acl-deny')).toEqual([]);
  });
});

describe('ip.ipv6.acl-hooks [S11]: inbound', () => {
  it('filters before the for-me test and forwarding, ND included; the resume continues once', () => {
    const acl = fakeAcl();
    const w = chain(acl, [[G0, `ipv6 traffic-filter ${LIST} in`]]);
    expect(routingLines(w, 'r1')).toEqual([`interface ${G0} filters inbound IPv6 packets with access list ${LIST}`]);
    // PC1 came up behind the list: its neighbour solicitations (DAD, then R1's address) crossed it before any for-me test
    expect(acl.requests.some((r) => icmp6Type(r.pdu) === 135)).toBe(true);
    const settled = acl.requests.length;
    const before = w.kinds('pduCreated').length;
    ping(w, 'pc1', pc2(w), 's');
    expect(w.output('s')).toContain('!!');
    expect(acl.requests.length).toBeGreaterThan(settled);
    for (const r of acl.requests) {
      expect(r).toMatchObject({ kind: 'acl.filter', family: 6, dir: 'in', iface: G0 });
      expect('inPort' in r).toBe(false);
      expect(r.onPermit).toEqual({ type: 'request', to: 'ipv6', req: { kind: 'ipv6.resume', pdu: r.pdu, inPort: G0, after: 'acl-in' } });
    }
    // the echo requests were filtered with their hop limit intact (before forwarding), each exactly once
    const echoes = acl.requests.filter((r) => icmp6Type(r.pdu) === 128);
    expect(echoes).toHaveLength(2);
    for (const e of echoes) expect(acl.hopLimits.get(e.pdu.id)).toBe(64);
    expect(new Set(echoes.map((e) => e.pdu.id)).size).toBe(2);
    // a packet for the router itself is filtered too, then delivered (the for-me test runs after the resume)
    ping(w, 'pc1', '2001:db8:1::1', 'me');
    expect(w.output('me')).toContain('!!');
    expect(acl.requests.filter((r) => icmp6Type(r.pdu) === 128 && r.pdu.layer('ipv6')!.fields.dst === '2001:db8:1::1')).toHaveLength(2);
    // the replies came back by Gi0/1, which has no list
    expect(acl.requests.some((r) => r.iface === G1)).toBe(false);
    // the resumed packets were forwarded, with the hop-limit decrement on R1
    const forwarded = w.kinds('mutation').filter((m) => m.mutation.device === 'r1' && m.mutation.field === 'ipv6.hopLimit' && echoes.some((e) => e.pdu.id === m.pdu));
    expect(forwarded).toHaveLength(2);
    expect(w.kinds('pduCreated').length).toBeGreaterThan(before);
  });

  it('a deny drops the packet: nothing is forwarded and the ping fails', () => {
    const acl = fakeAcl((r) => (icmp6Type(r.pdu) === 128 ? 'deny' : 'permit'));
    const w = chain(acl);
    w.iface('r1', G0, `ipv6 traffic-filter ${LIST} in`);
    ping(w, 'pc1', pc2(w), 's');
    expect(w.output('s')).not.toContain('!');
    const denied = w.kinds('drop').filter((d) => d.device === 'r1' && d.reason === 'acl-deny');
    expect(denied).toHaveLength(2);
    expect(denied.map((d) => d.port)).toEqual([G0, G0]);
    expect(w.sentBy('r1', G1).filter((p) => icmp6Type(p) === 128)).toEqual([]);
    // only the echoes were denied; everything else PC1 sent R1 was permitted
    expect(acl.requests.filter((r) => icmp6Type(r.pdu) === 128)).toHaveLength(2);
    expect(w.kinds('drop').filter((d) => d.device === 'r1' && d.reason === 'acl-deny').map((d) => d.pdu.id)).toEqual(acl.requests.filter((r) => icmp6Type(r.pdu) === 128).map((r) => r.pdu.id));
  });

  it('removing the line stops the hooks and logs it', () => {
    const acl = fakeAcl();
    const w = chain(acl);
    w.iface('r1', G0, `ipv6 traffic-filter ${LIST} in`);
    ping(w, 'pc1', pc2(w), 's', 1);
    const seen = acl.requests.length;
    expect(seen).toBeGreaterThan(0);
    w.iface('r1', G0, `no ipv6 traffic-filter ${LIST} in`);
    expect(routingLines(w, 'r1').at(-1)).toBe(`interface ${G0} no longer filters inbound IPv6 packets (access list ${LIST})`);
    ping(w, 'pc1', pc2(w), 't', 1);
    expect(w.output('t')).toContain('!');
    expect(acl.requests.length).toBe(seen);
  });
});

describe('ip.ipv6.acl-hooks [S11]: outbound', () => {
  it('filters transit after the hop-limit decrement with inPort = the ingress port and onPermit = nd.sendVia', () => {
    const acl = fakeAcl();
    const w = chain(acl);
    w.iface('r1', G1, `ipv6 traffic-filter ${LIST} out`);
    expect(routingLines(w, 'r1')).toEqual([`interface ${G1} filters outbound IPv6 packets with access list ${LIST}`]);
    ping(w, 'pc1', pc2(w), 's');
    expect(w.output('s')).toContain('!!');
    const echoes = acl.requests.filter((r) => icmp6Type(r.pdu) === 128);
    expect(echoes).toHaveLength(2);
    for (const e of echoes) {
      expect(e).toMatchObject({ kind: 'acl.filter', family: 6, dir: 'out', iface: G1, inPort: G0 });
      expect(acl.hopLimits.get(e.pdu.id)).toBe(63);
      expect(e.onPermit).toMatchObject({ type: 'request', to: 'nd', req: { kind: 'nd.sendVia', pdu: e.pdu, iface: G1, nextHop: '2001:db8:12::2' } });
    }
    // only transit: every request carries an ingress port and none of R1's own packets (ND, its replies) was filtered
    for (const r of acl.requests) {
      expect(r.dir).toBe('out');
      expect(r.inPort).toBe(G0);
      expect(String(r.pdu.layer('ipv6')!.fields.src).startsWith('2001:db8:1:')).toBe(true);
    }
    expect(packetLines(w, 'r1')).toHaveLength(acl.requests.length);
  });

  it('locally originated packets are never filtered: R1\'s own ping to PC2 reaches acl with nothing', () => {
    const acl = fakeAcl();
    const w = chain(acl);
    w.iface('r1', G1, `ipv6 traffic-filter ${LIST} out`);
    ping(w, 'r1', pc2(w), 's');
    expect(w.output('s')).toContain('!!');
    expect(acl.requests).toEqual([]);
  });

  it('a deny on the way out drops at the egress port and nothing leaves Gi0/1', () => {
    const acl = fakeAcl((r) => (icmp6Type(r.pdu) === 128 ? 'deny' : 'permit'));
    const w = chain(acl);
    w.iface('r1', G1, `ipv6 traffic-filter ${LIST} out`);
    ping(w, 'pc1', pc2(w), 's');
    expect(w.output('s')).not.toContain('!');
    const denied = w.kinds('drop').filter((d) => d.device === 'r1' && d.reason === 'acl-deny');
    expect(denied).toHaveLength(2);
    expect(denied.map((d) => d.port)).toEqual([G1, G1]);
    expect(w.sentBy('r1', G1).filter((p) => icmp6Type(p) === 128)).toEqual([]);
  });
});
