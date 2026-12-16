import { expect, it } from 'vitest';
import { SEC } from '../src/contracts/time.js';
import { configFragmentFault, device, link, MASK30, PC, ROUTER, topology } from '../src/sim/scenarios/kit.js';
import { pcConfig, routerConfig } from '../src/sim/scenarios/templates.js';
import { createSimulation } from '../src/sim/simulation.js';

const count = 50, middle = 25;
const host = 'GigabitEthernet0', west = host + '/0', east = host + '/1';
const addr = (i: number, suffix: number) => '10.120.' + i + '.' + suffix;
const route = (i: number) => addr(count, 0) + ' ' + MASK30 + ' ' + addr(i, 2);
const routers = Array.from({ length: count }, (_, i) => i + 1);
const source = addr(0, 1), target = addr(count, 2);
const chain = () => topology(533, [
  device('client', PC, 'CLIENT', 0, 0, pcConfig('CLIENT', source, MASK30, addr(0, 2))),
  ...routers.map(i => device('r' + i, ROUTER, 'R' + i, i * 60, 0, routerConfig('R' + i, [
    { port: west, address: addr(i - 1, 2), mask: MASK30 },
    { port: east, address: addr(i, 1), mask: MASK30 },
  ], [
    ...(i === count ? [] : [route(i)]),
    ...(i === 1 ? [] : [addr(0, 0) + ' ' + MASK30 + ' ' + addr(i - 1, 1)]),
  ]))),
  device('server', PC, 'SERVER', (count + 1) * 60, 0, pcConfig('SERVER', target, MASK30, addr(count, 1))),
], [
  link('start', 'client', host, 'r1', west),
  ...routers.slice(1).map(i => link('l' + i, 'r' + (i - 1), east, 'r' + i, west)),
  link('finish', 'r' + count, east, 'server', host),
], [], 'Single routed path. A withdrawal occurs at the midpoint.', { profile: 'P3' });

it('preserves causal IPv4 paths across 50 hops, a scheduled withdrawal and a repair with no trace ring', () => {
  const sim = createSimulation({ seed: 533, pduRegistryLimit: 0, traceCapacity: 0 });
  sim.loadTopology(chain());
  const settle = () => expect(sim.runToIdle(250_000).stopped).toBeUndefined();
  settle();
  const change = (i: number, lines: string[]) => expect(sim.configure('r' + i, lines).lines.filter(l => !l.ok)).toEqual([]);
  const view = (i: number) => sim.device('r' + i)!.diagnostics!.view()!;
  for (const i of routers) change(i, [
    'do debug platform packet-trace packet 8 circular',
    'do debug platform condition ipv4 ' + source + ' ' + target,
    'do debug platform condition interface gi0/0 ingress',
    'do debug platform condition start',
  ]);
  const session = sim.cli.open('client', 'console');
  let output = '';
  sim.onTrace(e => {
    if (e.kind === 'cliOutput' && e.session === session) output += e.text;
    if (e.kind === 'drop' && e.detail === 'action-budget') throw new Error('Device action budget exceeded.');
  });
  const probe = (received: number) => {
    output = '';
    expect(sim.cli.exec(session, 'ping ' + target).error).toBeUndefined();
    settle();
    expect(output).toContain('Sent 5, received ' + received);
  };
  const endToEnd = () => {
    const first = view(1).paths.slice(-5);
    expect(new Set(first.map(p => p.pdu)).size).toBe(5);
    for (const i of routers) {
      const paths = view(i).paths.slice(-5);
      expect(paths.map(p => p.pdu), 'request IDs at hop ' + i).toEqual(first.map(p => p.pdu));
      for (const path of paths) {
        expect(path.steps[0]).toMatchObject({ stage: 'receive', ttl: 129 - i, port: west });
        expect(path.steps.at(-1)).toMatchObject({ stage: 'transmit', ttl: 128 - i, port: east });
        expect(path.steps.some(s => s.stage === 'route' && s.nextHop === addr(i, 2))).toBe(true);
      }
    }
  };
  probe(5);
  endToEnd();
  const fault = configFragmentFault(sim.now + SEC, 'r' + middle, ['no ip route ' + route(middle)]);
  sim.injectFault(fault.at, fault.fault);
  settle();
  probe(0);
  const broken = view(middle).paths.slice(-5);
  expect(broken.map(p => p.pdu)).toEqual(view(1).paths.slice(-5).map(p => p.pdu));
  for (const path of broken) expect(path.steps.at(-1)).toMatchObject({ stage: 'drop', reason: 'no-route', ttl: 129 - middle });
  for (const i of routers.slice(middle)) expect(view(i).paths).toHaveLength(5);
  change(middle, ['ip route ' + route(middle)]);
  settle();
  probe(5);
  endToEnd();
  for (const i of routers) {
    const state = view(i);
    expect(state.paths).toHaveLength(8);
    expect(state.evicted).toBe(i <= middle ? 7 : 2);
    expect(state.paths.every(p => p.icmpType === 8 && p.source === source && p.destination === target)).toBe(true);
  }
}, 180_000);
