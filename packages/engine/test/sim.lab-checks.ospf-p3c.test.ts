import { describe, expect, it } from 'vitest';
import type { LabFactName } from '../src/contracts/scenario.js';
import { SEC } from '../src/contracts/time.js';
import { createOspfv3 } from '../src/protocols/ospfv3.js';
import { checkFact, checkNeighbor } from '../src/sim/lab-checks/facts.js';
import { checkRoute } from '../src/sim/lab-checks/routing.js';
import { createStagedSimulation } from './staged.world.js';
import { addRouter, GI0, GI1 } from './ospf.harness.js';
import { measurementFingerprint } from './lab-measurement.fixtures.js';

function world() {
  const sim = createStagedSimulation({ seed: 3601, stage: 'P3c', factories: { ospfv3: createOspfv3 } });
  for (const n of [1, 2, 3]) {
    const network = n === 3 ? 23 : 12, area = n === 3 ? 0 : 1;
    const sections = [
      ['ipv6 unicast-routing'],
      [`interface ${GI0}`, ` ip address 10.0.${network}.${n === 3 ? 2 : n} 255.255.255.252`, ` ipv6 address 2001:db8:${network}::${n}/64`, ` ipv6 ospf 1 area ${area}`, ' ipv6 ospf network point-to-point', ' no shutdown'],
      ['interface Loopback0', ` ip address 10.0.${n}.1 255.255.255.255`, ` ipv6 address 2001:db8:${n}::1/128`, ` ipv6 ospf 1 area ${area}`],
      ['router ospf 1', ` router-id ${n}.${n}.${n}.${n}`, ` network 10.0.${network}.0 0.0.0.3 area ${area}`, ` network 10.0.${n}.1 0.0.0.0 area ${area}`, ...(n === 2 ? [' network 10.0.23.0 0.0.0.3 area 0'] : []), ...(n === 3 ? [' default-information originate always'] : [])],
      ['ipv6 router ospf 1', ` router-id ${n}.${n}.${n}.${n}`],
    ];
    if (n === 2) sections.push([`interface ${GI1}`, ' ip address 10.0.23.1 255.255.255.252', ' ipv6 address 2001:db8:23::2/64', ' ipv6 ospf 1 area 0', ' ipv6 ospf network point-to-point', ' no shutdown']);
    addRouter(sim, `r${n}`, `R${n}`, sections);
  }
  sim.addLink({ a: { device: 'r1', port: GI0 }, b: { device: 'r2', port: GI0 } });
  sim.addLink({ a: { device: 'r2', port: GI1 }, b: { device: 'r3', port: GI0 } });
  sim.runFor(180 * SEC);
  return sim;
}

describe('P3c OSPF grading adapters', () => {
  it('reads live area-border, external, IPv6 interface and neighbor evidence without changing the world', () => {
    const sim = world(), before = measurementFingerprint(sim);
    const fact = (device: string, name: LabFactName, equals: string | number | boolean, subject?: string) => checkFact(sim, { kind: 'fact', device, fact: name, equals, ...(subject === undefined ? {} : { subject }) });
    expect(fact('R2', 'ospf.abr', true)).toEqual({ pass: true }); expect(fact('R1', 'ospf.abr', true).pass).toBe(false);
    expect(fact('R3', 'ospf.asbr', true)).toEqual({ pass: true }); expect(fact('R2', 'ospf.asbr', false)).toEqual({ pass: true });
    expect(fact('R2', 'ospfv3.routerId', '2.2.2.2')).toEqual({ pass: true });
    expect(fact('R2', 'ospfv3.ifaceArea', '0.0.0.0', 'Gi0/1')).toEqual({ pass: true });
    expect(fact('R2', 'ospfv3.ifaceCost', 1, 'Gi0/1')).toEqual({ pass: true });
    expect(fact('R2', 'ospfv3.ifaceCost', 1, 'missing').pass).toBe(false);
    expect(checkNeighbor(sim, { kind: 'neighbor', device: 'R1', protocol: 'ospfv3', neighbor: 'R2', state: 'full' })).toEqual({ pass: true });
    for (const [family, destination, routeType] of [[4, '10.0.3.1', 'IA'], [6, '2001:db8:3::1', 'IA'], [4, '198.51.100.1', 'E2']] as const) {
      expect(checkRoute(sim, { kind: 'route', device: 'R1', family, destination, source: 'O', routeType })).toEqual({ pass: true });
      expect(checkRoute(sim, { kind: 'route', device: 'R1', family, destination, source: 'O', routeType: routeType === 'IA' ? 'E2' : 'IA' }).pass).toBe(false);
    }
    expect(measurementFingerprint(sim)).toBe(before);
  });
  it('does not award a pending router ID or an area-border role after the backbone is shut', () => {
    const sim = world();
    expect(sim.configure('r2', ['ipv6 router ospf 1', 'router-id 9.9.9.9', 'exit']).ok).toBe(true);
    expect(checkFact(sim, { kind: 'fact', device: 'R2', fact: 'ospfv3.routerId', equals: '2.2.2.2' }).pass).toBe(true);
    const session = sim.cli.open('r2', 'console'); sim.cli.exec(session, 'enable'); sim.cli.exec(session, 'clear ipv6 ospf process'); sim.cli.exec(session, 'yes'); sim.runFor(SEC);
    expect(checkFact(sim, { kind: 'fact', device: 'R2', fact: 'ospfv3.routerId', equals: '9.9.9.9' }).pass).toBe(true);
    expect(sim.configure('r2', [`interface ${GI1}`, 'shutdown']).ok).toBe(true); sim.runFor(SEC);
    expect(checkFact(sim, { kind: 'fact', device: 'R2', fact: 'ospf.abr', equals: false }).pass).toBe(true);
  });
});
