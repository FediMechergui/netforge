import { expect } from 'vitest';
import type { ScenarioInfo } from '../src/contracts/scenario.js';
import type { Simulation } from '../src/contracts/simulation.js';
import { SEC } from '../src/contracts/time.js';
import { CCNA3_LABS } from '../src/sim/scenarios.js';
import { createSimulation } from '../src/sim/simulation.js';
import { idOf } from './sim.grade.harness.js';

/** The nine lab documents authorized to change in P3c W5, in course order. */
export const P3C_LAB_NAMES = [
  'ccna3-ospf-default-route', 'ccna3-troubleshoot-ospf', 'ccna3-ospf-multi-area', 'ccna3-ospf-ipv6',
  'ccna3-acl-edit-verify', 'ccna3-dhcp-snooping-dai', 'ccna3-watch-the-network',
  'ccna3-backup-and-upgrade', 'ccna3-playbook-vlans',
] as const;
export const P3C_LABS = P3C_LAB_NAMES.map((name) => {
  const lab = CCNA3_LABS.find((item) => item.name === name);
  if (!lab) throw new Error(`Missing P3c lab: ${name}`);
  return lab;
});

export function p3cLabWorld(lab: ScenarioInfo): Simulation {
  const sim = createSimulation({ seed: lab.seed!, traceCapacity: 1_000_000 });
  sim.loadTopology({ ...lab.build(), lab: { name: lab.name, version: lab.version! } });
  for (const fault of lab.faults ?? []) sim.injectFault(fault.at, fault.fault);
  sim.runFor(90 * SEC);
  expect(sim.runToIdle().stopped).toBeUndefined();
  return sim;
}

export function p3cConfigure(sim: Simulation, name: string, lines: readonly string[]): void {
  const result = sim.configure(idOf(sim, name), lines);
  expect(result.lines.filter((line) => !line.ok), `${name}: refused configuration`).toEqual([]);
}
