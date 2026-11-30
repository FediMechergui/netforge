import { expect, it } from 'vitest';
import { SEC } from '../src/contracts/time.js';
import { readAcls } from '../src/core/acl.js';
import { aclImpact, aclPlacementFindings } from '../src/core/acl-placement.js';
import { routeEgress } from '../src/core/lpm.js';
import { ccna3AclStandard } from '../src/sim/scenarios/ccna3/acl.js';
import { createStagedSimulation } from './staged.world.js';

it('finds the collateral destinations in lab 15, clears the finding after correct placement and previews a draft exactly', () => {
  const sim = createStagedSimulation({ seed: 15, stage: 'P3c' });
  sim.loadTopology(ccna3AclStandard.build()); sim.runFor(100 * SEC);
  const id = (name: string) => sim.snapshot().devices.find((d) => d.name === name)!.id;
  const router = sim.device(id('R1'))!;
  const hosts = sim.snapshot().devices.filter((d) => d.hostPorts.length > 0).flatMap((d) => {
    const address = d.ports.find((p) => d.hostPorts.includes(p.id))?.l3.ipv4?.address;
    const iface = address === undefined ? undefined : routeEgress(router.tables.rib.rows(), address);
    return address === undefined || iface === undefined ? [] : [{ label: d.name, address, ingress: iface, egress: iface }];
  });
  const pc1 = hosts.find((h) => h.label === 'PC1')!, pc2 = hosts.find((h) => h.label === 'PC2')!;
  expect(sim.configure(router.spec.id, ['ip access-list standard MISPLACED', `10 deny host ${pc1.address}`, '20 permit any', 'exit', `interface ${pc1.ingress}`, 'ip access-group MISPLACED in']).ok).toBe(true);
  const before = readAcls(router.running).get('MISPLACED')!;
  const findings = aclPlacementFindings({ list: before, iface: pc1.ingress, dir: 'in', sources: hosts, destinations: hosts });
  expect(findings).toMatchObject([{ code: 'standard-near-source', sources: ['PC1'] }]);
  expect([...findings[0]!.destinations].sort()).toEqual(['GUEST', 'INFO', 'SRV']);
  const after = { ...before, entries: before.entries.filter((e) => e.seq !== 10) };
  const flows = [pc1, pc2].flatMap((source) => ['SRV', 'INFO'].map((label) => hosts.find((h) => h.label === label)!).map((destination) => ({
    id: `${source.label}->${destination.label}`, tuple: { family: 4 as const, src: source.address, dst: destination.address, proto: 1, icmpType: 8 },
  })));
  expect(aclImpact(before, after, flows)).toEqual(['PC1->SRV', 'PC1->INFO'].map((id) => ({ id, before: { action: 'deny', seq: 10 }, after: { action: 'permit', seq: 20 } })));
  expect(readAcls(router.running).get('MISPLACED')).toEqual(before);
  expect(sim.configure(router.spec.id, [`interface ${pc1.ingress}`, 'no ip access-group MISPLACED in', 'exit', 'no ip access-list standard MISPLACED']).ok).toBe(true);
  for (const [name, lines] of Object.entries(ccna3AclStandard.solution!)) expect(sim.configure(id(name), lines).ok).toBe(true);
  for (const name of ['R1', 'R2']) {
    const device = sim.device(id(name))!;
    for (const view of sim.aclLists!(device.spec.id)) for (const binding of view.bindings.filter((b) => b.iface !== 'vty')) {
      expect(aclPlacementFindings({ list: readAcls(device.running).get(view.name)!, iface: binding.iface, dir: binding.dir, sources: hosts, destinations: hosts })).toEqual([]);
    }
  }
});
