import { describe, expect, it } from 'vitest';
import { courseById, COURSES } from '../src/curriculum/index.js';
import { SECURITY_OPERATIONS_OBJECTIVES } from '../src/curriculum/security-operations/objectives.js';
import { ALL_MODEL_INPUTS, createCatalog } from '../src/device/catalog/index.js';
import { defineModel } from '../src/device/catalog/define.js';
import { PROCESS_FACTORIES } from '../src/protocols/index.js';
import { SEC } from '../src/contracts/time.js';
import type { ScenarioInfo } from '../src/contracts/scenario.js';
import { evaluateLab } from '../src/sim/lab-checks.js';
import { SECURITY_OPERATIONS_LABS, SCENARIOS } from '../src/sim/scenarios.js';
import { createSimulation } from '../src/sim/simulation.js';

const bootAndSettle = (lab: ScenarioInfo) => {
  const sim = createSimulation({ seed: lab.seed ?? 1 });
  sim.loadTopology({ ...lab.build(), lab: { name: lab.name, version: lab.version ?? 1 } });
  sim.runToIdle();
  return sim;
};

function hostId(sim: ReturnType<typeof bootAndSettle>): string {
  const host = sim.devices().find((device) => device.spec.name === 'HOST');
  if (host === undefined) throw new Error('Security Operations lab has no HOST endpoint.');
  return host.id;
}

function endpointCommand(sim: ReturnType<typeof bootAndSettle>, command: string): boolean {
  return sim.securityCommand({ kind: 'endpoint-command', device: hostId(sim), principal: 'analyst', command }).ok;
}

function pids(sim: ReturnType<typeof bootAndSettle>): { loader: number } {
  const endpoint = sim.endpointState(hostId(sim));
  const loader = endpoint?.processes.find((process) => process.executable.includes('fixture-loader'));
  const child = endpoint?.processes.find((process) => process.executable.includes('fixture-beacon') && process.parent !== null);
  if (loader === undefined || child !== undefined) throw new Error('The authored job should start only its loader before the learner acts.');
  return { loader: loader.pid };
}

function childPath(lab: ScenarioInfo): string {
  return lab.name === 'soc-windows-events' ? 'C:\\NetForge\\bin\\fixture-beacon' : '/usr/local/bin/fixture-beacon';
}

function startChild(sim: ReturnType<typeof bootAndSettle>, lab: ScenarioInfo, loaderPid: number): number {
  expect(endpointCommand(sim, `spawn ${loaderPid} ${childPath(lab)} --fixture`)).toBe(true);
  const child = sim.endpointState(hostId(sim))?.processes.find((process) => process.executable.includes('fixture-beacon') && process.parent === loaderPid);
  if (child === undefined) throw new Error('The simulated shell did not create the loader child.');
  return child.pid;
}

function solve(sim: ReturnType<typeof bootAndSettle>, lab: ScenarioInfo): void {
  const { loader } = pids(sim);
  startChild(sim, lab, loader);
  expect(endpointCommand(sim, 'schedule remove fixture-beacon-task')).toBe(true);
  const stop = lab.name === 'soc-windows-events' ? `taskkill /PID ${loader}` : `kill ${loader}`;
  expect(endpointCommand(sim, stop)).toBe(true);
}

describe('P4 Security Operations: endpoint process triage', () => {
  it('registers the authored process, session, flow and IPFIX lessons, labs, and stable task objectives', () => {
    const course = courseById('cyberops');
    expect(COURSES).toContain(course);
    expect(course).toMatchObject({ id: 'cyberops', status: 'in-progress' });
    const lessons = course?.modules.flatMap((module) => module.lessons) ?? [];
    expect(lessons.map((lesson) => lesson.id)).toEqual([
      'security-operations-linux-processes', 'security-operations-windows-events', 'security-operations-session-reconstruction',
      'security-operations-flow-baseline', 'security-operations-ipfix-template', 'security-operations-ipfix-export',
    ]);
    expect(lessons.every((lesson) => lesson.theory.trim().length > 0 && lesson.lab !== undefined)).toBe(true);
    expect(SECURITY_OPERATIONS_LABS.map((lab) => lab.name)).toEqual(lessons.map((lesson) => lesson.lab));
    expect(SCENARIOS.filter((scenario) => scenario.course === 'Security operations')).toEqual(SECURITY_OPERATIONS_LABS);
    expect(SECURITY_OPERATIONS_OBJECTIVES).toHaveLength(20);
    expect(new Set(SECURITY_OPERATIONS_OBJECTIVES.map((objective) => objective.id)).size).toBe(20);
    for (const objective of SECURITY_OPERATIONS_OBJECTIVES) {
      const lesson = lessons.find((candidate) => candidate.id === objective.lesson);
      const lab = SECURITY_OPERATIONS_LABS.find((candidate) => candidate.name === objective.lab);
      expect(lesson?.lab, objective.id).toBe(objective.lab);
      expect(lab?.tasks?.some((task) => task.id === objective.task), objective.id).toBe(true);
    }
  });

  for (const lab of SECURITY_OPERATIONS_LABS.filter((candidate) => candidate.name === 'soc-linux-processes' || candidate.name === 'soc-windows-events')) {
    it(`${lab.name}: solve a bounded process investigation and reject incomplete containment`, () => {
      const unsolved = bootAndSettle(lab);
      const before = evaluateLab(unsolved, lab);
      expect(before.score).toBeLessThan(before.total);
      expect(before.results.find((result) => result.task === 'contain-tree')?.pass).toBe(false);
      expect(before.results.find((result) => result.task === 'preserve-service')?.pass).toBe(true);

      const incomplete = bootAndSettle(lab);
      const { loader } = pids(incomplete);
      const childPid = startChild(incomplete, lab, loader);
      expect(endpointCommand(incomplete, 'schedule remove fixture-beacon-task')).toBe(true);
      const stopChild = lab.name === 'soc-windows-events' ? `taskkill /PID ${childPid}` : `kill ${childPid}`;
      expect(endpointCommand(incomplete, stopChild)).toBe(true);
      const partial = evaluateLab(incomplete, lab);
      expect(partial.score).toBeLessThan(partial.total);
      expect(partial.results.find((result) => result.task === 'contain-tree')?.pass).toBe(false);

      const solved = bootAndSettle(lab);
      solve(solved, lab);
      const complete = evaluateLab(solved, lab);
      expect(complete, JSON.stringify(complete.results)).toMatchObject({ score: 100, total: 100 });
    });
  }

  it('reconstructs a configured HTTP session and fails when the fixture page is missing', () => {
    const lab = SECURITY_OPERATIONS_LABS.find((candidate) => candidate.name === 'soc-session-reconstruction')!;
    const untouched = bootAndSettle(lab);
    const empty = evaluateLab(untouched, lab);
    expect(empty.score).toBeLessThan(empty.total);
    const emptyStream = empty.results.find((result) => result.task === 'reconstruct-session');
    expect(emptyStream, JSON.stringify(empty.results)).toBeDefined();
    expect(emptyStream?.assertions[0]?.detail).toContain('No captured TCP conversation');

    const serverOnly = bootAndSettle(lab);
    expect(serverOnly.configure('r1', ['ip http server']).ok).toBe(true);
    const incomplete = evaluateLab(serverOnly, lab);
    expect(incomplete.score).toBeLessThan(incomplete.total);
    expect(incomplete.results.find((result) => result.task === 'enable-fixture-service')?.pass).toBe(false);

    const solved = bootAndSettle(lab);
    expect(solved.configure('r1', [
      'ip http server',
      'ip http page /incident CASE-417: approved test request; source 10.0.0.1',
    ]).ok).toBe(true);
    const complete = evaluateLab(solved, lab);
    expect(complete, JSON.stringify(complete.results)).toMatchObject({ score: 100, total: 100 });
    expect(complete.results.find((result) => result.task === 'reconstruct-session')?.assertions[0]?.detail).toContain('GET /incident HTTP/1.1');
    expect(complete.results.find((result) => result.task === 'interpret-capture-limits')?.assertions[0]?.detail).toContain('0 internal capture gaps');
  });

  it('encodes and collects IPFIX template/data messages and rejects an unavailable fixture', () => {
    const lab = SECURITY_OPERATIONS_LABS.find((candidate) => candidate.name === 'soc-ipfix-template')!;
    const untouched = bootAndSettle(lab);
    const empty = evaluateLab(untouched, lab);
    expect(empty.score).toBeLessThan(empty.total);
    expect(empty.results.find((result) => result.task === 'inspect-template')?.assertions[0]?.detail).toContain('No successful captured HTTP response');

    const solved = bootAndSettle(lab);
    expect(solved.configure('r1', [
      'ip http server',
      'ip http page /baseline CASE-OPS-72: approved inventory heartbeat; workstation PC1',
    ]).ok).toBe(true);
    const complete = evaluateLab(solved, lab);
    expect(complete, JSON.stringify(complete.results)).toMatchObject({ score: 100, total: 100 });
    expect(complete.results.find((result) => result.task === 'inspect-template')?.assertions[0]?.detail).toContain('IPFIX v10 messages');
    expect(complete.results.find((result) => result.task === 'inspect-template')?.assertions[0]?.detail).toContain('template 256');
  });

  it('grades a bidirectional flow baseline from the actual HTTP capture', () => {
    const lab = SECURITY_OPERATIONS_LABS.find((candidate) => candidate.name === 'soc-flow-baseline')!;
    const solved = bootAndSettle(lab);
    expect(solved.configure('r1', [
      'ip http server',
      'ip http page /baseline CASE-OPS-72: approved inventory heartbeat; workstation PC1',
    ]).ok).toBe(true);
    const complete = evaluateLab(solved, lab);
    expect(complete, JSON.stringify(complete.results)).toMatchObject({ score: 100, total: 100 });
  });

  it('exports sampled router flows over simulated UDP and decodes both directions at the remote collector', () => {
    const lab = SECURITY_OPERATIONS_LABS.find((candidate) => candidate.name === 'soc-router-export')!;
    const catalog = createCatalog(PROCESS_FACTORIES, { stage: 'P4', models: ALL_MODEL_INPUTS.map((model) => defineModel(model, 'P4')) });
    const createP4 = () => createSimulation({ seed: lab.seed ?? 1, catalog });
    const untouched = createP4();
    untouched.loadTopology({ ...lab.build(), lab: { name: lab.name, version: lab.version ?? 1 } });
    untouched.runToIdle();
    const empty = evaluateLab(untouched, lab);
    expect(empty.score).toBeLessThan(empty.total);
    expect(empty.results.find((result) => result.task === 'verify-transport')?.assertions[0]?.pass).toBe(false);

    const solved = createP4();
    solved.loadTopology({ ...lab.build(), lab: { name: lab.name, version: lab.version ?? 1 } });
    solved.runToIdle();
    expect(solved.configure('r2', [
      'ip http server',
      'ip http page /incident CASE-OPS-73: approved inventory heartbeat; workstation PC1',
      'ipfix collector',
    ]).ok).toBe(true);
    expect(solved.configure('r1', [
      'flow exporter LAB-EXPORTER destination 10.0.12.2 port 4739 observation-domain 42008',
      'flow monitor LAB-MONITOR exporter LAB-EXPORTER sample-one-in 2 idle-timeout 1',
      'interface GigabitEthernet0/0',
      'ip flow monitor LAB-MONITOR input',
      'interface GigabitEthernet0/1',
      'ip flow monitor LAB-MONITOR input',
    ]).ok).toBe(true);

    const complete = evaluateLab(solved, lab);
    expect(complete, JSON.stringify(complete.results)).toMatchObject({ score: 100, total: 100 });
    expect(complete.results.find((result) => result.task === 'verify-transport')?.assertions[0]?.detail).toContain('over simulated UDP');
    expect(complete.results.find((result) => result.task === 'verify-transport')?.assertions[0]?.detail).toContain('both exchange directions');

    solved.hostRequest('pc1', { app: 'http.get', url: 'http://10.0.12.2/incident' });
    solved.runFor(30 * SEC);
    const collector = solved.device('r2')!;
    const session = solved.cli.open(collector.id, 'console');
    const output = solved.cli.exec(session, 'show ipfix collector').output;
    expect(output).toContain('template 260');
    expect(output).toContain('sample 1-in-2');
    expect(output).toContain('10.0.0.1:');
    expect(output).toContain('10.0.12.2:80');
  });
});
