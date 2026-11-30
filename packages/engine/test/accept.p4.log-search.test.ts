import { describe, expect, it } from 'vitest';
import type { ScenarioInfo } from '../src/contracts/scenario.js';
import { searchObservations } from '../src/security/log-search.js';
import { evaluateLab } from '../src/sim/lab-checks.js';
import { createReplay } from '../src/sim/replay.js';
import { socCorrelate, socLogQuery } from '../src/sim/scenarios/soc-log-investigations.js';
import { createSimulation } from '../src/sim/simulation.js';

const source = '/logs/school.jsonl';
const destination = '/work/refusals.search';
const window = 'source=identity host=catalog-2 result=denied from=2026-02-03T09:00:00Z until=2026-02-03T09:05:00Z';

function open(lab: ScenarioInfo) {
  const sim = createSimulation({ seed: lab.seed! });
  sim.loadTopology({ ...lab.build(), lab: { name: lab.name, version: 1 } });
  sim.runToIdle();
  return { sim, score: () => evaluateLab(sim, lab).score,
    run: (command: string) => sim.securityCommand({ kind: 'endpoint-command', principal: 'analyst', device: 'review', command }) };
}

describe('CyberOps log searches and cross-source correlation', () => {
  it('enforces data and query limits before returning a partial result and preserves event time', () => {
    const record = { id: 'A1', source: 'identity', time: '2026-02-03T09:00:00Z', observed: '2026-02-03T09:09:00Z',
      machine: 'pc-1', logon: 's-1', user: 'lee', result: 'allowed' };
    const text = JSON.stringify(record);
    expect(searchObservations(text, ['until=2026-02-03T09:00:00Z'])).toEqual([]);
    expect(searchObservations(text, ['from=2026-02-03T09:00:00Z'])).toMatchObject([{ id: 'A1', time: '2026-02-03T09:00:00.000Z', observed: '2026-02-03T09:09:00.000Z' }]);
    expect(searchObservations(text, ['port=443'])).toEqual([]);
    for (const terms of [['host=one', 'host=two'], ['unknown=name'], ['from=2026-02-31T09:00:00Z'], ['until=2026-02-03T09:00:00Z', 'from=2026-02-03T10:00:00Z']]) {
      expect(() => searchObservations(text, terms)).toThrow();
    }
    expect(() => searchObservations(text + '\n' + text, [])).toThrow(/duplicate/i);
    expect(() => searchObservations(text + '\n{}', ['host=elsewhere'])).toThrow(/line 2/);
    expect(() => searchObservations(Array(257).fill('{}').join('\n'), [])).toThrow(/256/);
    expect(() => searchObservations('x'.repeat(65_537), [])).toThrow(/65,536/);
  });

  it('requires a reproducible saved search and rejects a later edit or a wrong rerun', () => {
    const { sim, score, run } = open(socLogQuery);
    expect(score()).toBe(0);
    expect(run('echo altered > ' + source).ok).toBe(false);
    expect(run('siem save ' + source + ' ' + source + ' host=catalog-2').ok).toBe(false);
    expect(run('siem find ' + source + ' result=denied').output).toContain('5 matching');
    expect(score()).toBe(0);
    const found = run('siem find ' + source + ' ' + window);
    expect(found.output).toMatch(/2 matching records[\s\S]+I-12[\s\S]+I-15/);
    expect(score()).toBe(30);
    expect(run('siem save ' + source + ' ' + destination + ' ' + window).ok).toBe(true);
    expect(score()).toBe(30);
    expect(run('siem run ' + destination).output).toBe(found.output);
    expect(run('echo mira > /work/account').ok).toBe(true);
    expect(run('echo I-12,I-15 > /work/records').ok).toBe(true);
    expect(score()).toBe(100);
    const reopened = createSimulation({ seed: 1 });
    reopened.loadTopology(sim.exportTopology());
    expect(evaluateLab(reopened, socLogQuery).score).toBe(100);
    expect(run('siem save ' + source + ' ' + destination + ' ' + window.replace('catalog-2', 'catalog-1')).ok).toBe(true);
    expect(run('siem run ' + destination).output).toContain('1 matching');
    expect(score()).toBe(60);
    expect(evaluateLab(sim, socLogQuery).results.find(result => result.task === 'repeat')?.pass).toBe(false);
    expect(run('echo corrupt > ' + destination).ok).toBe(true);
    expect(run('siem run ' + destination).ok).toBe(false);
  });

  it('requires both independent joins, rejects encrypted payload claims and replays all evidence', () => {
    const { sim, score, run } = open(socCorrelate);
    expect(score()).toBe(0);
    run('siem find ' + source + ' peer=192.0.2.45');
    run('echo L-14,P-51,D-16,F-23 > /work/timeline');
    run('echo payload-confirmed > /work/conclusion');
    expect(score()).toBe(0);
    run('siem find ' + source + ' session=s-42');
    run('siem find ' + source + ' process=p-8d');
    run('siem find ' + source + ' host=desk-7 peer=192.0.2.45');
    expect(score()).toBe(65);
    run('echo metadata-only > /work/conclusion');
    expect(score()).toBe(100);
    const replay = createReplay(sim.journal());
    expect(replay.advance(sim.position()).reached).toBe(true);
    expect(evaluateLab(replay.sim, socCorrelate).score).toBe(100);
  });

  it('rechecks source permissions when another account reruns a saved search', () => {
    const { sim, run } = open(socLogQuery);
    expect(run('siem save ' + source + ' ' + destination + ' ' + window).ok).toBe(true);
    const records = (command: string) => sim.securityCommand({ kind: 'endpoint-command', principal: 'records', device: 'review', command });
    expect(records('chmod 600 ' + source).ok).toBe(true);
    expect(run('siem run ' + destination).ok).toBe(false);
    expect(sim.endpointState('review')?.events.at(-1)).toMatchObject({ actor: 'analyst', action: 'siem.run', outcome: 'denied' });
    expect(records('siem run ' + destination).output).toContain('2 matching records');
  });
});
