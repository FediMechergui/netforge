import { describe, expect, it } from 'vitest';
import { courseById, ETHICAL_ASSESSMENT_OBJECTIVES } from '../src/curriculum/index.js';
import { evaluateLab } from '../src/sim/lab-checks.js';
import { ETHICAL_ASSESSMENT_LABS } from '../src/sim/scenarios.js';
import { createSimulation } from '../src/sim/simulation.js';

const solutions: Record<string, { sources: string[]; decisions: Record<string, string> }> = {
  'eth-scope': { sources: ['authority', 'request'], decisions: { asset: 'library-staging', method: 'offline-review', exception: 'request-signed-amendment' } },
  'eth-recon': { sources: ['register', 'leases', 'observations'], decisions: { address: '192.0.2.44', identity: 'NIC-72', discrepancy: 'stale-name-record' } },
  'eth-report': { sources: ['finding', 'retest'], decisions: { disposition: 'partially-verified', evidence: 'R-27', 'follow-up': 'repeat-node-b-both-roles' } },
};

describe('Ethical Assessment evidence review', () => {
  it('maps each authored decision to a lesson and a real assessment task', () => {
    const lessons = courseById('ethical-hacker')!.modules.flatMap(m => m.lessons);
    expect(lessons.map(l => l.lab)).toEqual(ETHICAL_ASSESSMENT_LABS.map(l => l.name));
    expect(new Set(ETHICAL_ASSESSMENT_OBJECTIVES.map(o => o.id)).size).toBe(9);
    for (const objective of ETHICAL_ASSESSMENT_OBJECTIVES) {
      expect(lessons.find(l => l.id === objective.lesson)?.lab).toBe(objective.lab);
      expect(ETHICAL_ASSESSMENT_LABS.find(l => l.name === objective.lab)?.tasks?.some(t => t.id === objective.task)).toBe(true);
    }
  });
  for (const lab of ETHICAL_ASSESSMENT_LABS) {
    it(lab.name + ' enforces scope, protects originals and grades the reopened investigation', () => {
      const sim = createSimulation({ seed: lab.seed! });
      sim.loadTopology({ ...lab.build(), lab: { name: lab.name, version: 1 } });
      sim.runToIdle();
      const score = () => evaluateLab(sim, lab).score;
      const act = (command: string, target = 'review') => sim.securityCommand({
        kind: 'range.start', actor: 'reviewer', family: 'endpoint-command', source: 'review', target, input: { command },
      });
      expect(score()).toBe(0);
      expect(act('whoami').ok).toBe(false);
      expect(sim.securityCommand({ kind: 'range.accept', actor: 'reviewer', version: 2, confirmation: true }).ok).toBe(false);
      expect(sim.securityCommand({ kind: 'range.accept', actor: 'reviewer', version: 1, confirmation: true }).ok).toBe(true);
      expect(act('whoami', 'payroll').ok).toBe(false);
      expect(score()).toBe(10);

      const key = solutions[lab.name]!;
      const original = '/records/' + key.sources[0];
      const readOriginal = () => sim.endpointState('review')!.fixture.files.find(f => f.path === original)!.content;
      const before = readOriginal();
      act('echo edited > ' + original);
      expect(readOriginal()).toBe(before);
      expect(sim.rangeState('reviewer')!.actions.at(-1)?.status).toBe('failed');
      for (const source of key.sources) expect(act('cat /records/' + source).ok).toBe(true);
      expect(score()).toBe(25);
      for (const [field, answer] of Object.entries(key.decisions)) expect(act(`echo ${answer} > /report/${field}`).ok).toBe(true);
      expect(score()).toBe(100);
      const saved = sim.exportTopology();
      const reopened = createSimulation({ seed: saved.seed });
      reopened.loadTopology(saved);
      expect(evaluateLab(reopened, lab).score).toBe(100);
      const first = Object.keys(key.decisions)[0]!;
      expect(act('echo inconsistent > /report/' + first).ok).toBe(true);
      expect(score()).toBe(75);
    });
  }
});
