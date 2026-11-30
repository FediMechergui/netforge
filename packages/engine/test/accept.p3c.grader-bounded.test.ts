/** P3c W5b: finite grading of incomplete lab configurations and deliberately unresponsive jobs. */
import { describe, expect, it } from 'vitest';
import type { Simulation } from '../src/contracts/simulation.js';
import { SEC } from '../src/contracts/time.js';
import { evaluateLab, LAB_CLONE_SETTLE } from '../src/sim/lab-checks.js';
import { LAB_CLONE_BOOT_EVENTS } from '../src/sim/lab-checks/core.js';
import { createSimulation } from '../src/sim/simulation.js';
import { P3C_LABS, p3cConfigure, p3cLabWorld } from './p3c-labs.world.js';
import { idOf, solve } from './sim.grade.harness.js';

function boundedClone(live: Simulation): void {
  const copy = createSimulation({ seed: live.seed, catalog: live.catalog, journal: false });
  copy.loadTopology(live.exportTopology());
  for (const link of live.exportTopology().links) {
    if (live.link(link.id)?.downReason === 'cut') copy.injectFault(0, { id: `cut:${link.id}`, kind: 'cable-cut', target: { link: link.id } });
  }
  for (const device of live.devices()) for (const port of device.ports.values()) {
    if (port.errDisabled !== undefined) copy.injectFault(0, { id: `disabled:${device.id}:${port.id}`, kind: 'err-disable', target: { device: device.id, port: port.id }, params: { cause: port.errDisabled } });
  }
  const stats = copy.runToIdle(LAB_CLONE_BOOT_EVENTS, LAB_CLONE_SETTLE);
  expect(stats.stopped).not.toBe('maxEvents');
  expect(stats.events).toBeLessThan(LAB_CLONE_BOOT_EVENTS);
}
function underFiveThousand(sim: Simulation): void {
  const stats = sim.runToIdle(5_000);
  expect(stats.stopped).toBeUndefined();
  expect(stats.events).toBeLessThan(5_000);
}

describe('P3c grader bounds', () => {
  for (const lab of P3C_LABS) {
    it(`${lab.name}: unsolved, solved and each omitted device settle below the clone cap`, () => {
      boundedClone(p3cLabWorld(lab));
      const solved = p3cLabWorld(lab); solve(solved, lab); boundedClone(solved);
      const entries = Object.entries(lab.solution!);
      for (const [missing] of entries) {
        const partial = p3cLabWorld(lab);
        for (const [name, lines] of entries) if (name !== missing) p3cConfigure(partial, name, lines);
        partial.runFor(90 * SEC);
        boundedClone(partial);
        expect(evaluateLab(partial, lab).score, `${lab.name} without ${missing}`).toBeLessThan(100);
      }
    }, 180_000);
  }
  it.each(['authentication', 'mtu'] as const)('%s mismatch remains wrong and settles below 5,000 events', (fault) => {
    const lab = P3C_LABS.find((item) => item.name === 'ccna3-troubleshoot-ospf')!;
    const sim = p3cLabWorld(lab);
    for (const [name, lines] of Object.entries(lab.solution!)) {
      p3cConfigure(sim, name, lines.filter((line) => fault === 'authentication' ? !line.startsWith('ip ospf message-digest-key') : line !== 'no ip mtu'));
    }
    underFiveThousand(sim);
    const target = fault === 'authentication' ? 'neighbours' : 'router-ids';
    expect(evaluateLab(sim, lab).results.find((result) => result.task === target)?.pass).toBe(false);
    if (fault === 'mtu') expect(sim.device('r3')!.tables.get('ospf-neighbors')!.rows()).toEqual(expect.arrayContaining([expect.objectContaining({ state: 'exstart' })]));
  });
  it('a storm-control err-disable settles without a busy retry loop', () => {
    const lab = P3C_LABS.find((item) => item.name === 'ccna3-dhcp-snooping-dai')!;
    const sim = p3cLabWorld(lab); solve(sim, lab);
    const device = idOf(sim, 'SW1');
    sim.injectFault(sim.now, { id: 'storm', kind: 'err-disable', target: { device, port: 'GigabitEthernet0/1' }, params: { cause: 'storm-control' } });
    underFiveThousand(sim);
    expect(sim.device(device)!.port('GigabitEthernet0/1')!.errDisabled).toBe('storm-control');
    boundedClone(sim);
  });
  it('an unanswered TFTP server frees the copy job below 5,000 events', () => {
    const sim = p3cLabWorld(P3C_LABS.find((item) => item.name === 'ccna3-backup-and-upgrade')!);
    const session = sim.cli.open(idOf(sim, 'R1'), 'console');
    for (const line of ['enable', 'copy running-config tftp://10.31.0.254/backup.cfg']) expect(sim.cli.exec(session, line).error).toBeUndefined();
    underFiveThousand(sim);
    expect(sim.trace(0).events.some((event) => event.kind === 'cliOutput' && event.text.includes('The TFTP server 10.31.0.254 did not answer; the copy was abandoned.'))).toBe(true);
    expect(sim.cli.exec(session, 'show version').error).toBeUndefined();
    sim.cli.close(session);
  });
  it('an unanswered SNMP request produces a timeout below 5,000 events', () => {
    const sim = p3cLabWorld(P3C_LABS.find((item) => item.name === 'ccna3-watch-the-network')!);
    const device = idOf(sim, 'NMS');
    sim.hostRequest(device, { app: 'snmp', op: 'get', target: '10.30.0.254', version: '2c', community: 'NMS-RO', oid: '1.3.6.1.2.1.1.5.0' });
    underFiveThousand(sim);
    const state = sim.device(device)!.processes.get('snmp-manager')!.stateSnapshot().state as { pending: unknown[]; results: { error?: string }[] };
    expect(state.pending).toEqual([]);
    expect(state.results).toEqual(expect.arrayContaining([expect.objectContaining({ error: 'request timed out' })]));
  });
});
