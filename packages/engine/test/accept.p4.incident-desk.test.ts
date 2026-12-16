import { describe, expect, it } from 'vitest';
import { parseEndpointCheckpoint } from '../src/security/endpoint-schema.js';
import { evidenceDigest } from '../src/security/evidence.js';
import { evaluateLab } from '../src/sim/lab-checks.js';
import { createReplay } from '../src/sim/replay.js';
import { incidentLabs } from '../src/sim/scenarios/soc-incidents.js';
import { createSimulation } from '../src/sim/simulation.js';
import shifts from './fixtures/soc-shifts.json';

const log = '/logs/school.jsonl';
function open(name: string) {
  const lab = incidentLabs.find(l => l.name === name)!;
  const sim = createSimulation({ seed: lab.seed! });
  sim.loadTopology({ ...lab.build(), lab: { name, version: 1 } });
  if (name === 'soc-containment' || name === 'soc-capstone') {
    expect(sim.endpointState('review')!.processes.filter(p => p.state === 'running')).toHaveLength(2);
  }
  sim.runToIdle();
  function run(command: string, principal = 'analyst') {
    if (name !== 'soc-capstone') return sim.securityCommand({ kind: 'endpoint-command', device: 'review', principal, command });
    const result = sim.securityCommand({ kind: 'range.start', actor: 'responder', source: 'review', target: 'review', family: 'endpoint-command', input: { command } });
    const view = sim.rangeState('responder')!;
    return { ok: result.ok && view.actions.at(-1)?.status !== 'failed', output: view.evidence.filter(e => e.action === result.action).map(e => e.message).join('') };
  }
  return { sim, lab, run, grade: () => evaluateLab(sim, lab) };
}

describe('CyberOps detection desk', () => {
  it('tests one rolling population against the control, inclusive boundary, late event and false positives', () => {
    const { run } = open('soc-anomaly-window');
    const rule = (seconds: number) => JSON.parse(run(`siem detect ${log} window account 3 ${seconds} source=identity result=denied`).output!);
    expect(rule(9).alerts).toEqual([]);
    expect(rule(10)).toMatchObject({ alerts: ['I6'], evidence: ['I1', 'I4', 'I6'], total: 8 });
    expect(rule(11).alerts).toEqual(['I6', 'I7']);
    expect(rule(60).alerts).toEqual(['I6', 'I7', 'I8']);
    for (const rule of ['signature host=lab-2', 'signature source=identity id=I2', 'signature source=identity from=2026-02-03T10:00:00Z',
      'window account 1 10 source=identity', 'window account 3 86401 source=identity', 'window id 3 10 source=identity', 'signature source=other']) {
      expect(run('siem detect ' + log + ' ' + rule).ok).toBe(false);
    }
  });
  it('rejects incorrect transitions, duplicate IDs, stale revisions, another account and altered evidence', () => {
    const { sim, run } = open('soc-signature');
    expect(run('siem open ' + log + ' X W1,W1').ok).toBe(false);
    expect(run('siem open ' + log + ' X W1,W9').ok).toBe(false);
    expect(run('siem open ' + log + ' X W2,W1').ok).toBe(true);
    expect(run('siem open ' + log + ' X W2').ok).toBe(false);
    expect(run('siem report ' + log + ' X 1').ok).toBe(false);
    const review = (version: number, state: string) => `siem review ${log} X ${version} ${state} high code W1 "Reviewed the event"`;
    expect(run(review(1, 'resolved')).ok).toBe(false);
    expect(run(review(1, 'investigating'), 'records').ok).toBe(false);
    expect(JSON.parse(run('siem desk ' + log, 'records').output!).cases).toEqual([]);
    expect(run(review(1, 'investigating')).ok).toBe(true);
    expect(run(review(1, 'benign')).ok).toBe(false);
    expect(run(review(2, 'benign')).ok).toBe(true);
    expect(run(review(3, 'investigating')).ok).toBe(true);
    expect(run(review(4, 'resolved')).ok).toBe(true);
    expect(run('siem report ' + log + ' X 5').ok).toBe(true);
    const state = sim.exportTopology().devices.find(d => d.id === 'review')!.endpoint!;
    const item = sim.endpointState('review')!.incidents![0]!;
    expect(item.history[0]!.ids).toEqual(['W1', 'W2']);
    expect(() => parseEndpointCheckpoint({ ...state, incidents: [item, item] })).toThrow();
    expect(() => parseEndpointCheckpoint({ ...state, incidents: [{ ...item, history: item.history.slice(1) }] })).toThrow();
    expect(() => parseEndpointCheckpoint({ ...state, incidents: [{ ...item, owner: 'missing' }] })).toThrow();
    expect(run('chmod 600 ' + log, 'records').ok).toBe(true);
    expect(run('siem desk ' + log).ok).toBe(false);
    expect(run('siem report ' + log + ' X 5').ok).toBe(false);
    expect(run('chmod 644 ' + log, 'records').ok).toBe(true);
    expect(run('echo "" > ' + log, 'records').ok).toBe(true);
    expect(run('siem report ' + log + ' X 5').ok).toBe(false);
    expect(run(review(5, 'investigating')).ok).toBe(false);
    expect(JSON.parse(run('siem desk ' + log).output!).cases[0].stale).toBe(true);
  });

  for (const row of shifts) it(row.lab + ' requires source evidence, decision and current report including after replay', () => {
    const { sim, lab, run, grade } = open(row.lab);
    const check = (command: string) => {
      const result = run(command);
      expect(result.ok, command + ' ' + result.output?.slice(0, 190)).toBe(true);
      return result.output!;
    };
    const points = (score: number) => {
      const report = grade();
      expect(report.score, JSON.stringify(report.results.filter(x => !x.pass)).slice(0, 1000)).toBe(score);
    };
    points(0);
    expect(JSON.stringify(grade().results)).not.toContain('Expression:');
    if (row.lab === 'soc-capstone') {
      expect(run('siem desk ' + log).ok).toBe(false);
      expect(sim.securityCommand({ kind: 'endpoint-command', device: 'review', principal: 'analyst', command: 'netstat' }).ok).toBe(false);
      expect(sim.securityCommand({ kind: 'range.accept', actor: 'responder', version: 1, confirmation: true }).ok).toBe(true);
    }
    const desk = JSON.parse(check('siem desk ' + log));
    expect(desk.total).toBeGreaterThan(2);
    if (row.rule) expect(JSON.parse(check('siem detect ' + log + ' ' + row.rule))).toMatchObject({ alerts: row.alerts, evidence: row.initial.split(',') });
    check(`siem open ${log} ${row.key} ${row.initial}`);
    check(`siem review ${log} ${row.key} 1 investigating high ${row.first} ${row.initial} "Checked the original evidence."`);
    points(30);
    for (const command of row.commands ?? []) check(command);
    check(`siem review ${log} ${row.key} 2 ${row.decision} ${row.confidence} ${row.final} ${row.ids} "${row.note}"`);
    const preview = check(`siem inspect ${log} ${row.key} 3`);
    points(75);
    const exported = check(`siem report ${log} ${row.key} 3`);
    expect(exported).toBe(preview);
    const { reportSha256, ...packet } = JSON.parse(exported);
    expect(evidenceDigest(JSON.stringify(packet))).toBe(reportSha256);
    expect(packet.records.map((r: { id: string }) => r.id)).toEqual(row.ids.split(','));
    points(100);
    const reopened = createSimulation({ seed: 1 });
    reopened.loadTopology(sim.exportTopology());
    expect(evaluateLab(reopened, lab).score).toBe(100);
    const inspect = `siem inspect ${log} ${row.key} 3`;
    if (row.lab !== 'soc-capstone') {
      expect(reopened.securityCommand({ kind: 'endpoint-command', device: 'review', principal: 'analyst', command: inspect }).output).toBe(exported);
    }
    const replay = createReplay(sim.journal());
    expect(replay.advance(sim.position()).reached).toBe(true);
    expect(evaluateLab(replay.sim, lab).score).toBe(100);
    if (row.commands) {
      check('systemctl restart portal');
      expect(grade().results.find(r => r.task === 'decision')?.pass).toBe(false);
    }
    check(`siem review ${log} ${row.key} 3 investigating low reconsider ${row.ids} "A new lead needs checking."`);
    points(30);
    // Even a correctly hashed export cannot make a wrong assessment or a wrong supporting set pass.
    check(`siem review ${log} ${row.key} 4 benign low unrelated ${row.ids} "${row.note}"`);
    check(`siem report ${log} ${row.key} 5`);
    points(30);
    check(`siem review ${log} ${row.key} 5 investigating high correction ${row.ids} "The disposition needs correction."`);
    const wrongId = desk.hits.find((hit: { id: string }) => !row.ids.split(',').includes(hit.id)).id;
    check(`siem review ${log} ${row.key} 6 ${row.decision} ${row.confidence} ${row.final} ${wrongId} "${row.note}"`);
    check(`siem report ${log} ${row.key} 7`);
    points(30);
  });
});
