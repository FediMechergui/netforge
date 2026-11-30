import { describe, expect, it } from 'vitest';
import { SEC } from '../src/contracts/time.js';
import { schemaIdFor } from '../src/contracts/topology.js';
import { parseTopology } from '../src/io/schema.js';
import { evaluateLab } from '../src/sim/lab-checks.js';
import { BACKUP_LAB_IMAGE, BACKUP_LAB_IMAGE_BYTES, BACKUP_LAB_RECOVERED_SECRET, ccna3BackupAndUpgrade as lab } from '../src/sim/scenarios/ccna3/files.js';
import { createSimulation } from '../src/sim/simulation.js';
import { applyBackupLabActions } from './ccna3-file-actions.js';
import { measurementFingerprint } from './lab-measurement.fixtures.js';

function world() {
  const topology = lab.build(); expect(topology.schema).toBe(schemaIdFor(topology)); expect(parseTopology(topology)).toEqual(topology);
  const sim = createSimulation({ seed: lab.seed! }); sim.loadTopology(topology); sim.runFor(90 * SEC); sim.runToIdle(); return sim;
}
const failures = (sim: ReturnType<typeof world>) => evaluateLab(sim, lab).results.filter((r) => !r.pass).map((r) => ({ task: r.task, assertions: r.assertions.filter((a) => !a.pass) }));

describe('CCNA3 backup, upgrade and recovery lab', () => {
  it('starts at zero, transfers real files, boots the new image and recovers a fresh privileged console', () => {
    const sim = world(); expect(evaluateLab(sim, lab).score).toBe(0); expect(failures(sim)).toHaveLength(lab.tasks!.length);
    expect(sim.configure('srv1', lab.solution!['SRV1']!).ok).toBe(true);
    applyBackupLabActions(sim);
    const before = measurementFingerprint(sim);
    expect(failures(sim)).toEqual([]); expect(evaluateLab(sim, lab).score).toBe(100); expect(measurementFingerprint(sim)).toBe(before);
    expect(sim.device('srv1')!.readFile!('files', 'r1-confg')!.content).toContain('hostname R1');
    expect(sim.device('srv1')!.readFile!('files', 'sw1-confg')!.content).toContain('hostname SW1');
    expect(sim.device('r1')!.readFile!('flash', BACKUP_LAB_IMAGE)!.nominalBytes).toBe(BACKUP_LAB_IMAGE_BYTES);
    const fresh = sim.cli.open('r2', 'console'); expect(sim.cli.exec(fresh, 'enable').input?.kind).toBe('secret');
    expect(sim.cli.exec(fresh, BACKUP_LAB_RECOVERED_SECRET).mode).toBe('priv-exec'); sim.cli.close(fresh);
    const clone = createSimulation({ seed: lab.seed! }); clone.loadTopology(sim.exportTopology()); clone.runFor(90 * SEC); clone.runToIdle();
    expect(failures(clone)).toEqual([]);
  }, 90_000);
  it('rejects a boot line without a running upgrade, a missing backup and recovery that erased the original settings', () => {
    const sim = world(); expect(sim.configure('srv1', lab.solution!['SRV1']!).ok).toBe(true); applyBackupLabActions(sim);
    sim.hostRequest('srv1', { app: 'file.delete', path: 'r1-confg' });
    expect(sim.configure('r1', ['no boot system', 'boot system flash:nf2900-15.7.bin']).ok).toBe(true);
    expect(sim.configure('r2', ['no interface Loopback7']).ok).toBe(true); sim.runToIdle();
    expect(failures(sim).map((r) => r.task)).toEqual(['router-backup', 'image', 'recovery']);
    const untouched = world(); expect(untouched.configure('r1', [`boot system flash:${BACKUP_LAB_IMAGE}`]).ok).toBe(true);
    expect(failures(untouched).some((r) => r.task === 'image')).toBe(true);
  }, 90_000);
});
