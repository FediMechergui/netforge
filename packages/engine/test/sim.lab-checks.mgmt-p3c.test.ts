import { describe, expect, it } from 'vitest';
import { SEC } from '../src/contracts/time.js';
import { checkFact } from '../src/sim/lab-checks/facts.js';
import { runtimeTableOf } from '../src/sim/grade.js';
import { createStagedSimulation } from './staged.world.js';
import { measurementFingerprint } from './lab-measurement.fixtures.js';

describe('management grading facts', () => {
  it('reads stored UTF-8 size, virtual image size and missing files without changing the world', () => {
    const sim = createStagedSimulation({ seed: 3630, stage: 'P3c' }); sim.addDevice({ id: 'r', type: 'router.nf2911', name: 'R' }); sim.runFor(60 * SEC);
    const dev = sim.device('r')!;
    dev.applyActions('cli', [{ type: 'storage', op: 'write', fs: 'flash', path: 'notes.txt', file: { content: 'café' } }], sim.now);
    const before = measurementFingerprint(sim), image = dev.dir!('flash')!.virtual[0]!;
    expect(checkFact(sim, { kind: 'fact', device: 'R', fact: 'storage.file', subject: 'flash:notes.txt', equals: 5 }).pass).toBe(true);
    expect(checkFact(sim, { kind: 'fact', device: 'R', fact: 'storage.file', subject: `flash:${image.path}`, equals: image.size }).pass).toBe(true);
    expect(checkFact(sim, { kind: 'fact', device: 'R', fact: 'storage.file', subject: 'flash:missing' })).toEqual({ pass: false, detail: 'R storage.file of flash:missing is not set.' });
    expect(checkFact(sim, { kind: 'fact', device: 'R', fact: 'storage.file', subject: 'missing' }).pass).toBe(false);
    expect(measurementFingerprint(sim)).toBe(before);
  });
  it('distinguishes the running image and register from next-boot settings and runtime trap evidence', () => {
    const sim = createStagedSimulation({ seed: 3631, stage: 'P3c' }); sim.addDevice({ id: 'r', type: 'router.nf2911', name: 'R' }); sim.runFor(60 * SEC);
    const dev = sim.device('r')!, version = dev.runningImage!()!.version;
    expect(checkFact(sim, { kind: 'fact', device: 'R', fact: 'device.imageVersion', equals: version }).pass).toBe(true);
    expect(dev.setConfigRegister!(0x2142)).toBe(true);
    expect(checkFact(sim, { kind: 'fact', device: 'R', fact: 'device.configRegister', equals: 0x2102 }).pass).toBe(true);
    expect(checkFact(sim, { kind: 'fact', device: 'R', fact: 'device.configRegister', equals: 0x2142 }).pass).toBe(false);
    sim.setPower('r', false); sim.setPower('r', true); sim.runFor(60 * SEC);
    expect(checkFact(sim, { kind: 'fact', device: 'R', fact: 'device.configRegister', equals: 0x2142 }).pass).toBe(true);
    sim.setPower('r', false);
    expect(checkFact(sim, { kind: 'fact', device: 'R', fact: 'device.imageVersion' }).pass).toBe(false);
    expect(runtimeTableOf({ kind: 'table', device: 'R', table: 'snmp-traps', exists: true, where: {} })).toBe('snmp-traps');
  });
});
