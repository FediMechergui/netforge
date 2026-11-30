import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SEC, MS } from '../src/contracts/time.js';
import { evaluateLab, LAB_CLONE_SETTLE, QUIET_WINDOW_MS } from '../src/sim/lab-checks.js';
import { LAB_CLONE_BOOT_EVENTS } from '../src/sim/lab-checks/core.js';
import { LAB_CLONE_IDLE_FIRST_EVENTS } from '../src/sim/run-control.js';
import { SCENARIOS, SCENARIO_SEED } from '../src/sim/scenarios.js';
import { createStagedSimulation } from './staged.world.js';
import { dualOspfTriangle } from './ospf-p3c.world.js';
import { ccna2EtherchannelLacp } from '../src/sim/scenarios/ccna2/etherchannel.js';

const ids = ['p2', 'p3'].flatMap((profile) => Object.keys(JSON.parse(readFileSync(new URL(`./goldens/lab-status.${profile}.json`, import.meta.url), 'utf8')).labs));

describe('quiet settling preserves the frozen lab worlds', () => {
  it('bounds the mismatched static/LACP wrong answer and still grades it as wrong', () => {
    const build = () => {
      const sim = createStagedSimulation({ seed: 39, stage: 'P3c' });
      sim.loadTopology(ccna2EtherchannelLacp.build()); sim.runFor(60 * SEC);
      const id = (name: string) => sim.snapshot().devices.find((d) => d.name === name)!.id;
      expect(sim.configure(id('SW2'), ['interface GigabitEthernet0/2', 'switchport mode trunk', 'exit', 'port-channel load-balance src-dst-mac']).ok).toBe(true);
      expect(sim.configure(id('SW1'), ['interface range GigabitEthernet0/1 - 2', 'switchport mode trunk', 'channel-group 1 mode on', 'exit', 'port-channel load-balance src-dst-mac']).ok).toBe(true);
      sim.runFor(60 * SEC);
      return sim;
    };
    const baseline = build();
    expect(baseline.runToIdle(LAB_CLONE_IDLE_FIRST_EVENTS).stopped).toBe('maxEvents');
    const windowEvents = baseline.runFor(QUIET_WINDOW_MS * MS).events;
    const sim = build(), stats = sim.runToIdle(LAB_CLONE_BOOT_EVENTS, LAB_CLONE_SETTLE);
    expect(stats.stopped).toBe('quiet');
    // One boundary event may complete the quiet window after its nominal end.
    expect(stats.events).toBeLessThanOrEqual(LAB_CLONE_IDLE_FIRST_EVENTS + windowEvents + 1);
    const lab = { ...ccna2EtherchannelLacp, tasks: ccna2EtherchannelLacp.tasks!.filter((t) => t.id !== 'lose-a-cable') };
    expect(evaluateLab(sim, lab).results.map((r) => [r.task, r.pass])).toEqual([
      ['lacp-active', false], ['fix-member', false], ['one-logical-link', false], ['load-balance', true],
    ]);
  }, 120_000);
  it.each(ids)('%s idles inside the first cap with identical grading and state', (name) => {
    const lab = SCENARIOS.find((s) => s.name === name)!;
    const run = (quiet: boolean) => {
      const sim = createStagedSimulation({ stage: 'P3c', seed: lab.seed ?? SCENARIO_SEED });
      sim.loadTopology({ ...lab.build(), lab: { name, version: lab.version ?? 1 } });
      for (const fault of lab.faults ?? []) sim.injectFault(fault.at, fault.fault);
      sim.runFor(60 * SEC);
      const stats = sim.runToIdle(LAB_CLONE_BOOT_EVENTS, quiet ? LAB_CLONE_SETTLE : undefined);
      expect(stats.stopped).toBeUndefined();
      expect(stats.events).toBeLessThan(LAB_CLONE_IDLE_FIRST_EVENTS);
      return JSON.stringify({ stats, snapshot: sim.snapshot(), status: evaluateLab(sim, lab) });
    };
    expect(run(true)).toBe(run(false));
  }, 120_000);

  it('retains the OSPF broadcast election wait and all resulting routes', () => {
    const run = (quiet: boolean) => {
      const { sim, plug } = dualOspfTriangle(63, { broadcast: true }); plug();
      const from = sim.now;
      const stats = sim.runToIdle(LAB_CLONE_BOOT_EVENTS, quiet ? LAB_CLONE_SETTLE : undefined);
      expect(sim.now - from).toBeGreaterThanOrEqual(40 * SEC);
      expect(stats.stopped).toBeUndefined();
      return JSON.stringify([stats, sim.snapshot()]);
    };
    expect(run(true)).toBe(run(false));
  });

  it('does not cut short pending NTP requests to an unreachable time server', () => {
    const run = (quiet: boolean) => {
      const sim = createStagedSimulation({ stage: 'P3c', seed: 39 });
      sim.addDevice({ id: 'r', type: 'router.nf2911', name: 'R1', startupConfig: 'hostname R1\n!\ninterface GigabitEthernet0/0\n ip address 192.0.2.1 255.255.255.0\n no shutdown\n!\nntp server 192.0.2.99\n!\nend\n' });
      sim.addDevice({ id: 'pc', type: 'pc.nfpc', name: 'PC' });
      sim.addLink({ a: { device: 'r', port: 'GigabitEthernet0/0' }, b: { device: 'pc', port: 'GigabitEthernet0' } });
      const stats = sim.runToIdle(LAB_CLONE_BOOT_EVENTS, quiet ? LAB_CLONE_SETTLE : undefined);
      expect(stats.stopped).toBeUndefined();
      expect(sim.now).toBeGreaterThan(45 * SEC);
      return JSON.stringify([stats, sim.snapshot(), sim.trace(0)]);
    };
    expect(run(true)).toBe(run(false));
  });
});
