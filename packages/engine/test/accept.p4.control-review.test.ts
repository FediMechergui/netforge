import { describe, expect, it } from 'vitest';
import type { ControlReport, ControlReviewView, ControlTrial } from '../src/contracts/control-review.js';
import { courseById, ETHICAL_ASSESSMENT_OBJECTIVES } from '../src/curriculum/index.js';
import { controlStudy, measure } from '../src/security/control-review.js';
import { reviewCases } from '../src/security/retest-cases.js';
import { evaluateLab } from '../src/sim/lab-checks.js';
import { ETHICAL_ASSESSMENT_LABS } from '../src/sim/scenarios.js';
import { createSimulation } from '../src/sim/simulation.js';

import walkthroughs from './fixtures/control-reviews.json';

function boot(id: string) {
  const lab = ETHICAL_ASSESSMENT_LABS.find(item => item.name === id)!;
  const sim = createSimulation({ seed: lab.seed! });
  sim.loadTopology({ ...lab.build(), lab: { name: id, version: 1 } });
  sim.runToIdle();
  const command = (command: string, target = 'review') => {
    const result = sim.securityCommand({ kind: 'range.start', actor: 'reviewer', family: 'endpoint-command', source: 'review', target, input: { command } });
    if (!result.ok) return result;
    const view = sim.rangeState('reviewer')!;
    const action = view.actions.find(item => item.id === result.action)!;
    const output = view.evidence.filter(e => e.action === result.action && (e.kind === 'endpoint-command' || e.kind === 'incident-part'))
      .map(e => e.message).join('');
    return { ok: action.status === 'succeeded', reason: action.reason, output };
  };
  const act = <T>(input: string): T => {
    const result = command(input);
    expect(result.ok, result.output ?? result.reason).toBe(true);
    return JSON.parse(result.output!) as T;
  };
  const accept = () => expect(sim.securityCommand({ kind: 'range.accept', actor: 'reviewer', version: 1, confirmation: true }).ok).toBe(true);
  const grade = () => evaluateLab(sim, lab);
  return { lab, sim, accept, command, act, grade };
}

describe('Offline control reviews', () => {
  it('keeps the evidence and implementation bounded with complete, independent coverage', () => {
    expect(reviewCases.map(item => item.id)).toEqual(walkthroughs.map(row => row.id));
    const lessons = courseById('ethical-hacker')!.modules.flatMap(m => m.lessons);
    for (const item of reviewCases) {
      const study = controlStudy(item);
      expect(study.observations.length).toBeLessThanOrEqual(12);
      expect(new Set(study.observations.map(row => row.id)).size).toBe(study.observations.length);
      expect(Object.keys(study.observations[0]!)).toEqual(['id', 'time', 'detail', 'offered']);
      expect(lessons.find(lesson => lesson.lab === item.id)?.theory).toContain(item.example);
      expect(ETHICAL_ASSESSMENT_OBJECTIVES.filter(o => o.lab === item.id).map(o => o.task))
        .toEqual(ETHICAL_ASSESSMENT_LABS.find(l => l.name === item.id)!.tasks!.map(t => t.id));
      expect(() => measure(item, ['__proto__'])).toThrow();
      for (const row of item.samples) {
        expect(Object.keys(item.choices)).toContain(row[5]);
        for (const gate of Object.keys(row[4])) expect(Object.keys(item.controls)).toContain(gate);
      }
    }
  });

  for (const { id, controls, labels: answers, reason: note } of walkthroughs) {
    it(id + ' enforces scope, computes from the original, grades the latest retest and reopens', () => {
      const { lab, sim, accept, command, act, grade } = boot(id);
      expect(grade().score).toBe(0);
      expect(command('assess open').ok).toBe(false);
      accept();
      expect(command('assess open', 'payroll').ok).toBe(false);
      expect(command('assess test ' + controls).ok).toBe(false);
      const { study } = act<ControlReviewView>('assess open');
      expect(study.id).toBe(id);
      expect(grade().score).toBe(10);
      expect(command('assess test missing').ok).toBe(false);
      expect(command('assess save ' + controls + ' ' + answers + ' "' + note + '" -').ok).toBe(false);
      const all = study.controls.map(c => c.id).join(',');
      const wrong = act<ControlTrial>('assess test ' + all);
      const damaged = act<ControlReport>('assess save ' + all + ' ' + answers + ' "' + note + '" -');
      expect(damaged.trial).toEqual(wrong);
      expect(grade().results.find(result => result.task === 'service')?.pass).toBe(false);
      const trial = act<ControlTrial>('assess test ' + controls);
      if (id === 'eth-availability') {
        expect(trial.rows.map(r => r.before)).toEqual([8, 18, 10, 0, 0]);
        expect(trial.rows.map(r => r.after)).toEqual([8, 4, 0, 18, 6]);
      }
      const save = 'assess save ' + controls + ' ' + answers + ' "' + note + '" ';
      expect(command(save + '-').ok).toBe(false);
      const report = act<ControlReport>(save + damaged.sha256);
      expect(report.trial).toEqual(trial);
      expect(report.source).toEqual(study);
      expect(report.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(act<ControlReviewView>('assess open').report).toEqual(report);
      const status = grade();
      expect(status.score, JSON.stringify(status.results)).toBe(100);
      const reopened = createSimulation({ seed: lab.seed! });
      reopened.loadTopology(sim.exportTopology());
      expect(evaluateLab(reopened, lab).score).toBe(100);
      expect(command('echo edited > /records/observations.json').ok).toBe(false);
      expect(command('echo edited > /report/retest.json').ok).toBe(true);
      expect(grade().score).toBe(10);
      expect(act<ControlReviewView>('assess open')).toMatchObject({ warning: expect.stringContaining('could not be verified') });
    });
  }
});
