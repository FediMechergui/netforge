/**
 * sim.journal.cli-break — [S31] the `cliBreak` journal op (ARCHITECTURE-P3C §2.9, §3.4 step 8; §7 W2b device; a
 * reviewed edit of sim/simulation.ts and sim/replay.ts): the Simulation's CliRuntime has `sendBreak`; it is journaled
 * when outermost like `exec`, and until W3a2 writes the CLI core's own `sendBreak` the facade applies the break itself —
 * a console session's router gets `consoleBreak(now)`: inside the boot window it halts in ROMMON (no process, no port
 * up); booted, off, on a vty session, on an unknown session or on a model without storage (every real model before the
 * W4b flip) nothing changes, and the op is still journaled. A replay of the journal repeats the break exactly.
 */
import { describe, expect, it } from 'vitest';
import type { Simulation } from '../src/contracts/simulation.js';
import { SEC } from '../src/contracts/time.js';
import { replayJournal } from '../src/sim/replay.js';
import { createSimulation } from '../src/sim/simulation.js';
import { createStagedCatalog } from './staged.world.js';

const p3cCatalog = createStagedCatalog({ stage: 'P3c' });
const NF2911 = 'router.nf2911';

function world(): { sim: Simulation; r1: string } {
  const sim = createSimulation({ seed: 11, profile: 'P3', catalog: p3cCatalog });
  const r1 = sim.addDevice({ id: 'r1', type: NF2911, name: 'R1', startupConfig: 'hostname R1\nenable secret 5 forgotten\n' });
  sim.runToIdle();
  expect(sim.device(r1)?.bootedAt).toBeDefined();
  return { sim, r1 };
}

const ops = (sim: Simulation): string[] => sim.journal().entries.map((e) => e.op.op);
const bootNs = (sim: Simulation, id: string): number => sim.device(id)!.model.bootNs;

describe('the cliBreak journal op', () => {
  it('a console break inside the boot window halts the router in ROMMON; the op is journaled; the replay repeats it', () => {
    const { sim, r1 } = world();
    expect(sim.cli.sendBreak).toBeDefined();
    const s = sim.cli.open(r1, 'console');
    sim.setPower(r1, false);
    sim.setPower(r1, true);
    sim.runFor(1 * SEC);
    const before = sim.journal().entries.length;
    sim.cli.sendBreak!(s);
    const entries = sim.journal().entries;
    expect(entries.length).toBe(before + 1);
    expect(entries[before]!.op).toEqual({ op: 'cliBreak', session: s });
    expect(entries[before]!.at).toEqual(sim.position());
    expect(sim.device(r1)?.rommon?.()).toEqual({ reason: 'break' });
    // the boot never completes: ROMMON runs no process and brings no port up
    sim.runFor(bootNs(sim, r1) + 5 * SEC);
    expect(sim.device(r1)?.bootedAt).toBeUndefined();
    expect(sim.device(r1)?.rommon?.()).toEqual({ reason: 'break' });
    expect(sim.device(r1)?.stateSnapshots()).toEqual([]);
    expect(sim.snapshot().devices.find((d) => d.id === r1)).toMatchObject({ power: true, booted: false });
    expect(ops(sim)).toEqual(['addDevice', 'cliOpen', 'setPower', 'setPower', 'cliBreak']);

    // the replay, from the journal alone, reaches the same ROMMON halt at the same position
    const replay = replayJournal(sim.journal(), sim.position(), { catalog: p3cCatalog });
    expect(replay.position()).toEqual(sim.position());
    expect(replay.device(r1)?.rommon?.()).toEqual({ reason: 'break' });
    expect(replay.device(r1)?.bootedAt).toBeUndefined();
    expect(replay.snapshot().devices).toEqual(sim.snapshot().devices);
  });

  it('a break outside the window, on a vty session, or on an unknown session is journaled and changes nothing', () => {
    const { sim, r1 } = world();
    const console_ = sim.cli.open(r1, 'console');
    // booted
    sim.cli.sendBreak!(console_);
    expect(sim.device(r1)?.rommon?.()).toBeUndefined();
    expect(sim.device(r1)?.bootedAt).toBeDefined();
    // off
    sim.setPower(r1, false);
    sim.cli.sendBreak!(console_);
    expect(sim.device(r1)?.rommon?.()).toBeUndefined();
    // a vty session inside the window: nothing (the CLI's `breakNotOnVty` message is W3a2's)
    const vty = sim.cli.open(r1, 'vty');
    sim.setPower(r1, true);
    sim.runFor(1 * SEC);
    sim.cli.sendBreak!(vty);
    expect(sim.device(r1)?.rommon?.()).toBeUndefined();
    // an unknown session: nothing, no throw
    sim.cli.sendBreak!('s_999');
    sim.runToIdle();
    expect(sim.device(r1)?.bootedAt).toBeDefined();
    expect(sim.device(r1)?.rommon?.()).toBeUndefined();
    expect(ops(sim).filter((o) => o === 'cliBreak')).toHaveLength(4);
    // the replay agrees
    const replay = replayJournal(sim.journal(), sim.position(), { catalog: p3cCatalog });
    expect(replay.device(r1)?.bootedAt).toBe(sim.device(r1)?.bootedAt);
    expect(replay.device(r1)?.rommon?.()).toBeUndefined();
  });

  it('a historical P3-stage router without storage ignores a break in its boot window', () => {
    const sim = createSimulation({ seed: 3, catalog: createStagedCatalog({ stage: 'P3' }) });
    const r1 = sim.addDevice({ id: 'r1', type: NF2911, name: 'R1' });
    const s = sim.cli.open(r1, 'console');
    sim.runFor(1 * SEC);
    sim.cli.sendBreak!(s);
    expect(sim.device(r1)?.rommon?.()).toBeUndefined();
    sim.runToIdle();
    expect(sim.device(r1)?.bootedAt).toBeDefined();
    expect(sim.device(r1)?.runningImage?.()).toBeUndefined();
    expect(ops(sim)).toEqual(['addDevice', 'cliOpen', 'cliBreak']);
  });

  it('with journal: false the break applies and nothing is recorded', () => {
    const quiet = createSimulation({ seed: 11, profile: 'P3', catalog: p3cCatalog, journal: false });
    const r1 = quiet.addDevice({ id: 'r1', type: NF2911, name: 'R1' });
    const s = quiet.cli.open(r1, 'console');
    quiet.runFor(1 * SEC);
    quiet.cli.sendBreak!(s);
    expect(quiet.device(r1)?.rommon?.()).toEqual({ reason: 'break' });
    expect(quiet.journal().entries).toEqual([]);
  });
});
