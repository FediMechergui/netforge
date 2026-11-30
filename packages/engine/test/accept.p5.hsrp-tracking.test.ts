import { describe, expect, it } from 'vitest';
import type { DeviceId } from '../src/contracts/ids.js';
import type { HsrpRow } from '../src/contracts/tables.js';
import { SEC } from '../src/contracts/time.js';
import { labDocumentOf } from '../src/contracts/lab-document.js';
import { labDocumentFromJson, labDocumentToJson } from '../src/io/lab-schema.js';
import { evaluateLab } from '../src/sim/lab-checks.js';
import { encorHsrpInterfaceTracking } from '../src/sim/scenarios/ccnp.js';
import { createSimulation } from '../src/sim/simulation.js';

function world() {
  const lab = encorHsrpInterfaceTracking;
  const sim = createSimulation({ seed: lab.seed ?? 1 });
  sim.loadTopology({ ...lab.build(), lab: { name: lab.name, version: lab.version ?? 1 } });
  sim.runFor(90 * SEC);
  sim.runToIdle();
  return sim;
}

function idOf(sim: ReturnType<typeof world>, name: string): DeviceId {
  const device = sim.devices().find((entry) => entry.spec.name === name);
  if (device === undefined) throw new Error(`no device called ${name}`);
  return device.id;
}

describe('P5 HSRP uplink tracking lab', () => {
  it('grades the unsolved world, the complete configuration, and a wrong decrement with service checks', () => {
    const lab = encorHsrpInterfaceTracking;
    expect(lab.version).toBe(1);
    const document = labDocumentOf(lab);
    expect(labDocumentFromJson(labDocumentToJson(document))).toEqual(document);
    const unsolved = world();
    const before = evaluateLab(unsolved, lab);
    expect(before.score).toBeLessThan(before.total);
    expect(before.results.some((task) => task.assertions.some((assertion) => !assertion.pass && assertion.detail))).toBe(true);

    const solved = world();
    for (const [name, commands] of Object.entries(lab.solution ?? {})) {
      const result = solved.configure(idOf(solved, name), commands);
      expect(result.lines.filter((line) => !line.ok), `${name} accepted its lab solution`).toEqual([]);
      expect(result.ok, name).toBe(true);
    }
    solved.runFor(30 * SEC);
    solved.runToIdle();
    const status = evaluateLab(solved, lab);
    expect(status.score, JSON.stringify(status.results.filter((task) => !task.pass))).toBe(status.total);
    expect(evaluateLab(solved, lab)).toEqual(status);

    for (const name of ['R1', 'R2']) {
      const session = solved.cli.open(idOf(solved, name), 'console');
      solved.cli.exec(session, 'enable');
      expect(solved.cli.exec(session, 'copy running-config startup-config').output, `${name} saved the tracked HSRP config`).toContain('startup-config');
    }
    const r1 = idOf(solved, 'R1');
    solved.setPower(r1, false);
    solved.runFor(20 * SEC);
    solved.setPower(r1, true);
    solved.runFor(120 * SEC);
    solved.runToIdle();
    expect(solved.device(r1)!.tables.get<HsrpRow>('hsrp')!.rows().find((row) => row.group === 10)).toMatchObject({ state: 'active', priority: 110 });
    expect(solved.device(idOf(solved, 'R2'))!.tables.get<HsrpRow>('hsrp')!.rows().find((row) => row.group === 10)).toMatchObject({ state: 'standby', priority: 100 });
    expect(evaluateLab(solved, lab).score).toBe(evaluateLab(solved, lab).total);

    const wrong = world();
    const wrongSolution = { ...lab.solution, R1: (lab.solution?.R1 ?? []).map((line) => line === 'standby 10 track 1 decrement 30' ? 'standby 10 track 1 decrement 5' : line) };
    for (const [name, commands] of Object.entries(wrongSolution)) {
      expect(wrong.configure(idOf(wrong, name), commands).ok, name).toBe(true);
    }
    wrong.runFor(30 * SEC);
    const wrongStatus = evaluateLab(wrong, lab);
    expect(wrongStatus.score).toBeLessThan(wrongStatus.total);
    const trackingTask = wrongStatus.results.find((task) => task.task === 'track-uplink');
    expect(trackingTask?.assertions.some((assertion) => !assertion.pass)).toBe(true);
  }, 60_000);
});
