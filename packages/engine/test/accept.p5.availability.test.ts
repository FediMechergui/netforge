import { describe, expect, it } from 'vitest';
import { labDocumentOf } from '../src/contracts/lab-document.js';
import { AVAILABILITY_CASES, AVAILABILITY_END, availabilityFrame, availabilityTrace } from '../src/core/availability.js';
import { parseLabDocument } from '../src/io/lab-schema.js';
import { evaluateLab } from '../src/sim/lab-checks.js';
import { encorAvailability as lab } from '../src/sim/scenarios/encor-availability.js';
import { createSimulation } from '../src/sim/simulation.js';
import { recordAvailability } from './fixtures/availability.js';

function session() {
  const document = parseLabDocument(labDocumentOf(lab));
  const sim = createSimulation({seed: document.meta.seed});
  sim.loadTopology(document.topology);
  sim.runToIdle();
  const send = (command: string, principal = 'designer') =>
    sim.securityCommand({kind: 'endpoint-command', device: 'planning', principal, command});
  return {sim, send, grade: () => evaluateLab(sim, lab), solve: (early = false) => recordAvailability(a => sim.securityCommand(a), early)};
}

describe('ENT-07 availability comparison', () => {
  it('retains service on the surviving client attachment only after takeover', () => {
    const pair = availabilityTrace('stack');
    expect(pair[2]!.alternative.path).toBe('lost');
    expect(pair[4]!.baseline).toMatchObject({right: 'Active', left: 'Offline', path: 'lost'});
    expect(pair[4]!.alternative.path).toBe('b');
    expect(pair[10]!.baseline.path).toBe('lost');
    expect(pair[12]!.baseline).toMatchObject({left: 'Standby', right: 'Active', path: 'a'});
  });
  it('makes duplicate ownership observable before detection and during an unprotected partition', () => {
    const pair = availabilityTrace('split');
    expect(pair[4]!.alternative.path).toBe('unsafe');
    expect(pair[5]!.alternative).toMatchObject({left: 'Isolated', right: 'Active', path: 'b'});
    expect(pair[9]!.baseline.path).toBe('unsafe');
    expect(pair[12]!.baseline.left).toBe('Standby');
  });
  it('separates local forwarding, early helper exit and the exact grace deadline', () => {
    const routing = availabilityTrace('forward');
    expect(routing[3]!.baseline).toMatchObject({interconnect: 'helping', path: 'lost'});
    expect(routing[3]!.alternative).toMatchObject({interconnect: 'helping', path: 'a'});
    const change = availabilityTrace('change');
    expect(change[3]!.baseline.remaining).toBe(5);
    expect(change[4]!.baseline.interconnect).toBe('expired');
    expect(change[4]!.alternative.interconnect).toBe('helping');
    const deadline = availabilityTrace('expiry');
    expect(deadline[7]!.baseline.remaining).toBe(1);
    expect(deadline[8]!.baseline).toMatchObject({remaining: 0, right: 'Expired', path: 'lost'});
    expect(deadline[8]!.alternative.right).toBe('Adjacent');
    expect(deadline[12]!.baseline.path).toBe('a');
  });
  it('bounds every timeline and regenerates the same observation at every step', () => {
    for (const c of AVAILABILITY_CASES) {
      const rows = availabilityTrace(c.id);
      expect(rows).toHaveLength(AVAILABILITY_END + 1);
      expect(rows).toEqual(availabilityTrace(c.id));
      expect(rows.at(-1)?.baseline.path).not.toBe('lost');
      for (const t of [NaN, -1, 2.1, AVAILABILITY_END + 1]) expect(() => availabilityFrame(c.id, false, t)).toThrow();
    }
  });
  it('regrades the saved decisions after import, requiring a relevant instant and a matching explanation', () => {
    const {sim, solve, grade, send} = session();
    expect(grade().score).toBe(0);
    solve();
    expect(grade().score).toBe(100);
    const revision = solve(true);
    expect(grade().score).toBe(80);
    expect(grade().results.filter(t => !t.pass).map(t => t.task)).toEqual(['expiry']);
    expect(send('availability save change 1 1 5 ' + revision).ok).toBe(true);
    expect(grade().score).toBe(60);
    const saved = sim.exportTopology();
    const copy = createSimulation({seed: saved.seed});
    copy.loadTopology(saved);
    expect(evaluateLab(copy, lab).score).toBe(60);
  });
  it('rejects stale saves, unpublished choices and edits outside the model', () => {
    const {send, solve, grade} = session();
    expect(send('availability save stack 1 2 4 -').ok).toBe(false);
    expect(send('availability run stack', 'admin').ok).toBe(false);
    expect(send('availability run unknown').ok).toBe(false);
    const revision = solve();
    for (const invalid of ['stack 1 2 4 -', 'stack 3 1 4 ' + revision, 'stack 1 1 20 ' + revision, 'stack 1 1 03 ' + revision]) {
      expect(send('availability save ' + invalid).ok).toBe(false);
    }
    expect(grade().score).toBe(100);
    expect(send('echo overwritten > /reports/availability.json').ok).toBe(true);
    expect(grade().score).toBe(0);
    expect(JSON.parse(send('availability open').output!)).toHaveProperty('warning');
  });
});
