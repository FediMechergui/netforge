import { describe, expect, it } from 'vitest';
import { labDocumentOf } from '../src/contracts/lab-document.js';
import { MS } from '../src/contracts/time.js';
import { parseLabDocument } from '../src/io/lab-schema.js';
import { evaluateLab } from '../src/sim/lab-checks.js';
import { encorPbr, enarsiTrack } from '../src/sim/scenarios/path-control.js';
import { createSimulation } from '../src/sim/simulation.js';
import { parseDelay, parseSchedule } from '../src/core/ip-sla.js';
import type { MonitorSnapshot } from '../src/protocols/ip-sla.js';
import type { PolicyBinding } from '../src/protocols/path-policy.js';

const policy = 'route-map EXPRESS permit 10';
const fast = '10.12.0.2', regular = '10.13.0.2';
const test = 'show ip policy test gi0/0 10.10.10.10 192.0.2.10';
const port = 'GigabitEthernet0/1';
const primary = 'ip route 192.0.2.9 255.255.255.255 GigabitEthernet0/1 10.12.0.2 5';

function start(lab = encorPbr, world = parseLabDocument(labDocumentOf(lab)).topology) {
  const sim = createSimulation({ seed: world.seed, traceCapacity: 8192 });
  sim.loadTopology(world);
  function idle() { expect(sim.runToIdle(10000).stopped).toBeUndefined(); }
  idle();
  function send(id: string, ...lines: string[]) {
    expect(sim.configure(id, lines).lines.filter(l => !l.ok)).toEqual([]);
  }
  function show(cmd: string, device = 'edge') {
    const t = sim.cli.open(device, 'console');
    sim.cli.exec(t, 'enable');
    const result = sim.cli.exec(t, cmd);
    sim.cli.close(t);
    return result.output;
  }
  const state = () => sim.device('edge')!.processes.get('ipv4')!.stateSnapshot().state;
  const health = () => state().ipSla as MonitorSnapshot;
  const rules = () => state().policies as PolicyBinding[];
  const route = (key = '192.0.2.9/32') => sim.device('edge')!.tables.rib.get(key);
  const configure = (...lines: string[]) => send('edge', ...lines);
  const solve = () => { configure(...lab.solution!.EDGE!); idle(); };
  const cut = () => send('fast', 'interface ' + port, 'shutdown');
  const restore = () => send('fast', 'interface ' + port, 'no shutdown');
  const advance = (ms: number) => sim.runFor(ms * MS);
  const grade = () => evaluateLab(sim, lab);
  return { sim, configure, solve, idle, route, rules, show, health, advance, cut, restore, send, grade };
}

describe('IPv4 policy and scheduled probes', () => {
  it('validates periods, schedules, addresses and object numbers before changing the active configuration', () => {
    expect(parseSchedule(['start-time', 'after', '00:01:04', 'life', '60'])).toEqual({ startIn: 64, life: 60 });
    expect(parseSchedule(['life', 'forever', 'start-time', 'after', '00:60:00'])).toBeUndefined();
    expect(parseDelay(['up', '180', 'down', '0'])).toEqual({ up: 180, down: 0 });
    expect(parseDelay(['down', '2', 'down', '4'])).toBeUndefined();
    const { sim, show, solve } = start();
    solve();
    const before = show('show running-config');
    for (const lines of [['ip sla 10', 'frequency 0'], ['ip sla 10', 'timeout 5000'], ['ip sla 10', 'icmp-echo 224.0.0.1'],
      ['ip sla 10', 'icmp-echo 10.12.0.2 source-interface bad'], ['ip sla schedule 10 life forever start-time tomorrow'],
      ['ip sla schedule 90 start-time now'], ['track 10 ip sla 10 reachability', 'delay down 181'], [policy, 'set ip next-hop 224.0.0.1'],
      [policy, 'set ip next-hop verify-availability 10.13.0.2 10 track 11'], [policy, 'set ip next-hop verify-availability 10.12.0.2 20 track 0'],
      [policy, 'match ip address prefix-list 110'], [primary + ' permanent track 10'], [primary + ' track 501'], [primary + ' track 1 track 2']]) {
      expect(sim.configure('edge', lines).ok, lines.join(' / ')).toBe(false);
    }
    expect(show('show running-config')).toBe(before);
  });

  it('measures real replies, cancels a pending transition on a short outage and holds both edges of a longer one', () => {
    const { solve, cut, restore, advance, show, health, route } = start(enarsiTrack);
    solve();
    const t = () => health().tracks[20]!;
    expect(health().operations[20]).toMatchObject({ lastSource: '10.12.0.1', result: 'OK' });
    expect(t().status).toBe('Up');
    cut();
    advance(3900);
    expect(t()).toMatchObject({ status: 'Up', pending: 'Down' });
    expect(health().operations[20]?.result).toBe('Unreachable');
    restore();
    advance(3500);
    expect(t().pending).toBeUndefined();
    expect(t().changes).toBe(1);
    cut();
    advance(3200);
    const at = t().due!;
    expect(show('show track 20')).toContain('Pending Down');
    expect(route()?.nextHop).toBe(fast);
    advance(5000);
    expect(t()).toMatchObject({ status: 'Down', since: at, changes: 2 });
    expect(route()).toMatchObject({ nextHop: regular, ad: 200 });
    expect(show(test)).toContain('Normal routing (no usable next hop)');
    restore();
    advance(4200);
    const backAt = t().due!;
    expect(t().pending).toBe('Up');
    expect(route()?.nextHop).toBe(regular);
    advance(8000);
    expect(t()).toMatchObject({ status: 'Up', since: backAt, changes: 3 });
    expect(route()).toMatchObject({ nextHop: fast, ad: 5 });
    expect(show(test)).toContain('Policy next hop 10.12.0.2');
  });

  it('keeps interactive pings and IP SLA independent and expires finite schedules without stray attempts', () => {
    const { sim, configure, advance, health, show } = start();
    configure('ip sla 40', 'icmp-echo 10.24.0.2 source-ip 10.12.0.1', 'timeout 500', 'frequency 2', 'exit',
      'ip sla schedule 40 life 5 start-time after 00:00:03', 'track 4 ip sla 40 reachability');
    advance(2900);
    expect(health().operations[40]).toMatchObject({ status: 'Scheduled', sent: 0 });
    const t = sim.cli.open('edge', 'console');
    sim.cli.exec(t, 'enable');
    sim.cli.exec(t, 'ping 10.24.0.2');
    advance(4600);
    sim.cli.close(t);
    expect(health().operations[40]).toMatchObject({ result: 'OK', successes: 3, sent: 3 });
    expect(show('show track 4')).toContain('Up');
    advance(30000);
    expect(health().operations[40]).toMatchObject({ status: 'Expired', sent: 3 });
    expect(health().tracks[4]?.status).toBe('Down');
    configure('no ip sla schedule 40', 'ip sla schedule 40 life forever start-time now');
    advance(200);
    expect(health().operations[40]?.sent).toBe(1);
    configure('no ip sla 40');
    expect(health().operations[40]).toBeUndefined();
    expect(health().tracks[4]?.status).toBe('Down');
    expect(show('show running-config')).not.toContain('ip sla schedule 40');
  });

  it('uses distinct timeout, missing route and missing source outcomes and rejects stale replies after an edit', () => {
    const { configure, idle, health, advance } = start();
    configure('ip sla 1', 'icmp-echo 10.10.10.99', 'timeout 600', 'frequency 1', 'exit', 'ip sla schedule 1 life forever start-time now');
    idle();
    expect(health().operations[1]?.result).toBe('Timeout');
    configure('ip sla 1', 'icmp-echo 198.51.100.222', 'exit');
    advance(100);
    expect(health().operations[1]?.result).toBe('NoRoute');
    configure('ip sla 1', 'icmp-echo 10.24.0.2 source-ip 10.10.10.99', 'exit');
    advance(100);
    expect(health().operations[1]?.result).toBe('NoSource');
    configure('ip sla 1', 'icmp-echo 10.10.10.99', 'exit');
    advance(100);
    configure('ip sla 1', 'icmp-echo 10.24.0.2', 'exit');
    advance(750);
    expect(health().operations[1]).toMatchObject({ result: 'OK', failures: 0, sent: 1, successes: 1 });
  });

  it('distinguishes an over-threshold echo from unreachability on a slow serial leg', () => {
    const { configure, advance, health } = start();
    configure('ip sla 7', 'icmp-echo 10.13.0.2 source-interface serial0/0/0', 'request-data-size 1200', 'threshold 1',
      'timeout 900', 'frequency 2', 'exit', 'ip sla schedule 7 life forever start-time now',
      'track 1 ip sla 7 reachability', 'exit', 'track 2 ip sla 7 state');
    advance(3000);
    expect(health().operations[7]?.result).toBe('OverThreshold');
    expect(health().tracks[1]?.status).toBe('Up');
    expect(health().tracks[2]?.status).toBe('Down');
  });

  it('re-evaluates ordered next hops, deleted objects, missing maps, ACL denies, and explicit policy denies without mutating counters', () => {
    const { configure, show, rules, solve, health } = start();
    solve();
    const before = rules()[0]!.steered;
    expect(show(test)).toContain('Policy next hop ' + fast);
    expect(show(test.replace('.10.10 ', '.10.20 '))).toContain('Normal routing (no match)');
    expect(rules()[0]!.steered).toBe(before);
    configure('track 12 interface Serial0/0/0 line-protocol', policy,
      'set ip next-hop verify-availability 10.13.0.2 20 track 12', 'set ip next-hop verify-availability 10.5.0.1 1 track 12');
    expect(show(test)).toContain('10.5.0.1 track 12 unreachable');
    expect(show(test)).toContain('Policy next hop ' + fast);
    configure('no track 10');
    expect(health().tracks[10]).toBeUndefined();
    expect(show('show running-config')).not.toContain('no track 10');
    expect(show(test)).toContain('Policy next hop ' + regular);
    configure('access-list 11 deny host 10.10.10.10', 'route-map EXPRESS deny 5', 'match ip address 11');
    expect(show(test)).toContain('Sequence 5 deny skipped');
    configure('access-list 12 permit host 10.10.10.10', 'route-map EXPRESS deny 5', 'match ip address 11 12');
    expect(show(test)).toContain('Normal routing (deny)');
    configure('no route-map EXPRESS deny 5', 'no track 12');
    expect(show(test)).toContain('Normal routing (no usable next hop)');
    configure('no route-map EXPRESS');
    expect(show(test)).toContain('Normal routing (missing map)');
    configure('interface gi0/0', 'no ip policy route-map');
    expect(show('show ip policy')).toContain('No ingress policies');
  });

  it('withdraws tracked routes when the object is removed and leaves unrelated routes untouched', () => {
    const { configure, route, solve, show, idle } = start(enarsiTrack);
    solve();
    configure('no track 20');
    expect(route()?.ad).toBe(200);
    expect(show(test)).toContain('Normal routing');
    configure('track 20 interface gi0/1 line-protocol');
    expect(route()?.ad).toBe(5);
    configure('no ' + primary + ' track 20');
    idle();
    expect(route()?.ad).toBe(200);
    expect(route('10.24.0.2/32')?.nextHop).toBe(fast);
  });

  it('feeds published changes into HSRP even when the tracked near interface stays up', () => {
    const { sim, solve, configure, cut, restore, advance } = start();
    solve();
    configure('interface gi0/0', 'standby 10 ip 10.10.10.254', 'standby 10 priority 120', 'standby 10 track 10 decrement 40');
    const priority = () => sim.device('edge')!.tables.get<import('../src/contracts/tables.js').HsrpRow>('hsrp')!.get('GigabitEthernet0/0|10')!.priority;
    expect(priority()).toBe(120);
    cut();
    advance(8000);
    expect(sim.device('edge')!.port(port)?.operUp).toBe(true);
    expect(priority()).toBe(80);
    restore();
    advance(9500);
    expect(priority()).toBe(120);
  });

  it('uses the packet decision on the wire, refreshes edited ACLs and never policy-routes locally originated traffic', () => {
    const { sim, solve, configure, idle, rules, show } = start();
    solve();
    const ping = (from: string) => {
      const t = sim.cli.open(from, 'console');
      if (from === 'edge') sim.cli.exec(t, 'enable');
      sim.cli.exec(t, 'ping 192.0.2.10');
      idle();
      sim.cli.close(t);
    };
    ping('desk');
    expect(rules()[0]?.last).toMatchObject({ reason: 'policy', nextHop: fast });
    expect(show('show ip policy')).toContain('ACL 110 permit at 10');
    const count = rules()[0]!.steered;
    expect(count).toBeGreaterThan(0);
    ping('edge');
    expect(rules()[0]!.steered).toBe(count);
    ping('bulk');
    expect(rules()[0]?.last?.reason).toBe('no match');
    configure('no access-list 110');
    ping('desk');
    expect(rules()[0]?.last?.reason).toBe('no match');
    expect(rules()[0]?.last?.trail[0]?.lists[0]?.result).toBe('missing');
    configure('access-list 110 permit ip host 10.10.10.10 host 192.0.2.10');
    ping('desk');
    expect(rules()[0]!.steered).toBeGreaterThan(count);
  });

  for (const lab of [encorPbr, enarsiTrack]) it(lab.name + ' grades packet paths through a remote failure, hold-down and restoration on isolated copies', () => {
    const { sim, configure, grade, solve, idle, show } = start(lab);
    expect(grade().score).toBe(0);
    solve();
    const at = sim.position(), stats = show('show ip sla statistics');
    expect(grade().score).toBe(100);
    expect(sim.position()).toEqual(at);
    expect(show('show ip sla statistics')).toBe(stats);
    const restored = start(lab, sim.exportTopology());
    expect(restored.show(test)).toContain('Policy next hop ' + fast);
    if (lab === encorPbr) configure('track 99 interface gi0/1 line-protocol', policy, 'set ip next-hop verify-availability 10.12.0.2 10 track 99');
    else configure('track 20 ip sla 20 reachability', 'delay down 5 up 1');
    idle();
    const g = grade();
    expect(g.score).toBe(lab === encorPbr ? 75 : 60);
    expect(g.results.filter(r => !r.pass).map(r => r.task)).toEqual(lab === encorPbr ? ['failover'] : ['hold', 'recover']);
  }, 120000);
});
