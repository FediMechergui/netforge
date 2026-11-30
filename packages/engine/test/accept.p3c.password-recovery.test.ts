import { replayJournal } from '../src/sim/replay.js';
import { TOPOLOGY_SCHEMA_ID_1_4 } from '../src/contracts/topology.js';
import { describe, expect, it } from 'vitest';
import { SEC } from '../src/contracts/time.js';
import { createStagedSimulation, createStagedCatalog } from './staged.world.js';
import { CLI_MESSAGES } from '../src/contracts/cli.js';

describe('console password recovery', () => {
  it('enters isolated ROMMON, ignores startup once, restores it and replaces the lost secret', () => {
    const sim = createStagedSimulation({ seed: 31, stage: 'P3c' });
    sim.addDevice({ id: 'r', type: 'router.nf2911', name: 'R1', startupConfig: 'hostname R1\nenable secret forgotten\ninterface Loopback7\n description keep this configuration\n' }); sim.runFor(60 * SEC);
    const s = sim.cli.open('r', 'console'); sim.setPower('r', false); sim.setPower('r', true); sim.runFor(SEC); sim.cli.sendBreak!(s);
    expect(sim.cli.session(s)).toMatchObject({ mode: 'rommon', prompt: 'rommon 1 >' });
    const cmd = (line: string) => { const r = sim.cli.exec(s, line); expect(r.error, `${line}: ${r.output}`).toBeUndefined(); return r; };
    expect(sim.cli.exec(s, 'show running-config').error).toBeDefined();
    expect(sim.cli.help(s, '').items.map((i) => i.token).sort()).toEqual(['boot', 'confreg', 'dir', 'reset']);
    expect(cmd('confreg 0x2142').prompt).toBe('rommon 3 >'); cmd('dir flash:'); cmd('reset'); sim.runFor(60 * SEC);
    expect(sim.cli.session(s)!.mode).toBe('user-exec');
    const recovery = sim.exportTopology();
    expect(recovery.schema).toBe(TOPOLOGY_SCHEMA_ID_1_4);
    expect(recovery.devices.find((d) => d.id === 'r')!.nvram).toEqual({ configRegister: 0x2142 });
    const imported = createStagedSimulation({ seed: 31, stage: 'P3c' });
    imported.loadTopology(recovery); imported.runFor(60 * SEC);
    expect(imported.device('r')!.configRegister!()).toEqual({ current: 0x2142, next: 0x2142 });
    cmd('enable'); expect(sim.device('r')!.running.render()).not.toContain('keep this configuration');
    cmd('copy startup-config running-config'); expect(sim.device('r')!.running.render()).toContain('keep this configuration');
    for (const line of ['configure terminal', 'enable secret recovered', 'config-register 0x2102', 'end', 'copy running-config startup-config']) cmd(line);
    expect(sim.cli.session(s)!.privilege).toBe(15);
    sim.setPower('r', false); sim.setPower('r', true); sim.runFor(60 * SEC);
    const fresh = sim.cli.open('r', 'console'); expect(sim.cli.exec(fresh, 'enable').input?.kind).toBe('secret');
    expect(sim.cli.exec(fresh, 'recovered').mode).toBe('priv-exec');
    expect(sim.device('r')!.configRegister!()).toEqual({ current: 0x2102, next: 0x2102 });
    expect(sim.journal().entries.filter((e) => e.op.op === 'cliBreak')).toHaveLength(1);
    const replayed = replayJournal(sim.journal(), sim.position(), { catalog: createStagedCatalog({ stage: 'P3c' }) });
    expect(replayed.position()).toEqual(sim.position());
    expect(replayed.snapshot().devices).toEqual(sim.snapshot().devices);
  });
  it('refuses VTY breaks and ignores a console break after boot', () => {
    const sim = createStagedSimulation({ seed: 32, stage: 'P3c' }); sim.addDevice({ id: 'r', type: 'router.nf2911', name: 'R1' }); sim.runFor(60 * SEC);
    const c = sim.cli.open('r', 'console'), v = sim.cli.open('r', 'vty'), cursor = sim.trace(0).next;
    sim.cli.sendBreak!(v); sim.cli.sendBreak!(c);
    expect(sim.trace(cursor).events.some((e) => e.kind === 'cliOutput' && e.text.includes(CLI_MESSAGES.breakNotOnVty))).toBe(true);
    expect(sim.device('r')!.rommon!()).toBeUndefined(); expect(sim.cli.session(c)!.mode).toBe('user-exec');
  });
});
