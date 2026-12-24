import {describe, expect, it} from 'vitest';
import {labDocumentOf} from '../src/contracts/lab-document.js';
import {parseLabDocument} from '../src/io/lab-schema.js';
import {createSimulation} from '../src/sim/simulation.js';
import {evaluateLab} from '../src/sim/lab-checks.js';
import {defCapstone as lab} from '../src/sim/scenarios/def-capstone.js';
import {branchAction, responseCommands} from './fixtures/defense-capstone.js';

function open() {
  const doc = parseLabDocument(labDocumentOf(lab));
  const sim = createSimulation({seed: doc.meta.seed});
  sim.loadTopology(doc.topology);
  sim.runToIdle();
  const grade = () => evaluateLab(sim, {...lab, tasks: doc.tasks});
  const accept = () => expect(sim.securityCommand({kind:'range.accept',actor:'responder',version:1,confirmation:true}).ok).toBe(true);
  const act = (command: string) => {
    const answer = sim.securityCommand(branchAction(command));
    expect(answer.ok, command).toBe(true);
    expect(sim.rangeState('responder')?.actions.at(-1)?.status, command).toBe('succeeded');
  };
  const config = (lines: readonly string[] = doc.solution!.EDGE!) => {
    expect(sim.configure('edge',lines).lines.filter(line => !line.ok)).toEqual([]);
    sim.runToIdle();
  };
  const restore = () => {accept(); responseCommands.forEach(act); sim.runToIdle();};
  return {sim, grade, accept, act, config, restore};
}

type Status = ReturnType<ReturnType<typeof open>['grade']>;
const observations = (status: Status) => status.results.flatMap(row => row.assertions.flatMap(a => a.trial ? [a.trial] : []));
const failed = (status: Status) => status.results.filter(r => !r.pass).map(r => r.task);

describe('Library branch defense', () => {
  it('distinguishes server arrival, inline enforcement and service continuity without mutating the live network', () => {
    const {sim, config, grade, restore} = open();
    const original = sim.snapshot();
    const baseline = grade();
    expect(baseline.score).toBe(0);
    expect(observations(baseline).map(t => t.workload)).toEqual(['red','red','red','service','service','service','service','service']);
    expect(observations(baseline).every(t => t.outcome === 'served')).toBe(true);
    expect(sim.snapshot()).toEqual(original);
    config();
    expect(failed(grade())).toEqual(['isolate','recover']);
    restore();
    const solved = grade();
    expect(solved.score,JSON.stringify(solved.results.filter(r => !r.pass))).toBe(100);
    expect(observations(solved).map(t => t.outcome)).toEqual(['blocked','blocked','blocked','served','served','served','served','served']);
    const copy = structuredClone(solved);
    observations(solved)[0]!.outcome = 'unverified';
    expect(grade()).toEqual(copy);
    config(['zone-pair security READERS','sensor mode monitor','exit']);
    const monitor = grade();
    expect(observations(monitor).map(t => t.outcome)).toEqual(['blocked','blocked','served','served','served','served','served','served']);
    expect(failed(monitor)).toContain('prevent');
  }, 60_000);

  it('does not award prevention for an unavailable server and catches an overbroad signature', () => {
    const {sim, config, grade, restore} = open();
    restore();
    config();
    config(['zone-pair security READERS','sensor signature 10 block method GET path /loans/import tag any','exit']);
    const strict = grade();
    expect(failed(strict)).toEqual(['review','continuity']);
    expect(observations(strict).filter(t => t.workload === 'service' && t.outcome === 'blocked')).toHaveLength(2);
    sim.setPower('books',false);
    sim.runToIdle();
    const outage = grade();
    expect(outage.score).toBe(35);
    expect(observations(outage)).toHaveLength(8);
    expect(observations(outage).every(t => t.outcome === 'unverified')).toBe(true);
  }, 60_000);

  it('enforces exercise scope, containment before restart, and survival of the original audit process', () => {
    const {sim, config, grade, accept, act} = open();
    expect(sim.securityCommand(branchAction('scan')).ok).toBe(false);
    accept();
    const request = branchAction('scan');
    if (request.kind !== 'range.start') throw Error('Expected a range action');
    expect(sim.securityCommand({...request,target:'books'}).ok).toBe(false);
    expect(sim.securityCommand({...request,source:'drill'}).ok).toBe(false);
    config();
    responseCommands.slice(0,4).forEach(act);
    act('systemctl start sync');
    act('scan');
    expect(failed(grade())).toEqual(['recover']);
    act('systemctl restart sync');
    expect(grade().score).toBe(100);
    act('systemctl restart audit');
    expect(failed(grade())).toEqual(['recover']);
  }, 60_000);
});
