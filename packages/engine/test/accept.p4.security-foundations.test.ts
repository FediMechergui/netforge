import { describe, expect, it } from 'vitest';
import { COURSES, courseById } from '../src/curriculum/index.js';
import { SECURITY_FOUNDATIONS_OBJECTIVES } from '../src/curriculum/security-foundations/objectives.js';
import type { ScenarioInfo } from '../src/contracts/scenario.js';
import { evaluateLab } from '../src/sim/lab-checks.js';
import { SECURITY_FOUNDATIONS_LABS } from '../src/sim/scenarios/security-foundations.js';
import { createSimulation } from '../src/sim/simulation.js';
import { CASE_RESPONSES } from './fixtures/report-responses.js';

const bootAndSettle = (lab: ScenarioInfo) => {
  const sim = createSimulation({ seed: lab.seed ?? 1 });
  sim.loadTopology({ ...lab.build(), lab: { name: lab.name, version: lab.version ?? 1 } });
  sim.runToIdle();
  return sim;
};

const endpointId = (sim: ReturnType<typeof bootAndSettle>): string => {
  const host = sim.devices().find((device) => device.spec.name === 'HOST');
  if (host === undefined) throw new Error('Security Foundations lab has no HOST endpoint.');
  return host.id;
};

function endpointCommandResult(sim: ReturnType<typeof bootAndSettle>, principal: string, command: string) {
  return sim.securityCommand({ kind: 'endpoint-command', device: endpointId(sim), principal, command });
}

function endpointCommand(sim: ReturnType<typeof bootAndSettle>, principal: string, command: string): boolean {
  return endpointCommandResult(sim, principal, command).ok;
}

function submitCaseResponse(
  sim: ReturnType<typeof bootAndSettle>,
  lab: ScenarioInfo,
  changes: Partial<{ finding: string; control: string; evidence: string }> = {},
): void {
  const answer = { ...CASE_RESPONSES[lab.name]!, ...changes };
  const report = `finding: ${answer.finding}; control: ${answer.control}; evidence: ${answer.evidence}`;
  expect(endpointCommand(sim, 'analyst', `echo "${report}" > /home/analyst/answer.txt`), lab.name).toBe(true);
}

describe('P4 Security Foundations: complete course and graded labs', () => {
  it('registers twelve lessons, twelve labs, and a stable objective for each graded task', () => {
    const course = courseById('security-foundations');
    expect(COURSES).toContain(course);
    expect(course?.status).toBe('in-progress');
    const lessons = course?.modules.flatMap((module) => module.lessons) ?? [];
    expect(lessons).toHaveLength(12);
    expect(lessons.every((lesson) => lesson.theory.trim().length > 0 && lesson.lab !== undefined)).toBe(true);

    const lessonLabs = lessons.map((lesson) => lesson.lab);
    expect(SECURITY_FOUNDATIONS_LABS.map((lab) => lab.name)).toEqual(lessonLabs);
    expect(new Set(lessonLabs).size).toBe(12);
    expect(new Set(SECURITY_FOUNDATIONS_OBJECTIVES.map((objective) => objective.id)).size).toBe(SECURITY_FOUNDATIONS_OBJECTIVES.length);
    expect(SECURITY_FOUNDATIONS_OBJECTIVES).toHaveLength(40);
    for (const objective of SECURITY_FOUNDATIONS_OBJECTIVES) {
      const lesson = lessons.find((candidate) => candidate.id === objective.lesson);
      const lab = SECURITY_FOUNDATIONS_LABS.find((candidate) => candidate.name === objective.lab);
      expect(lesson, objective.id).toBeDefined();
      expect(lesson?.lab, objective.id).toBe(objective.lab);
      expect(lab?.tasks?.some((task) => task.id === objective.task), objective.id).toBe(true);
    }
  });

  for (const [labName, response] of Object.entries(CASE_RESPONSES)) {
    const lab = SECURITY_FOUNDATIONS_LABS.find((candidate) => candidate.name === labName)!;
    it(`${labName}: the case rubric distinguishes incomplete, incorrect, and complete reports`, () => {
      expect(evaluateLab(bootAndSettle(lab), lab).score).toBe(0);

      const incorrect = bootAndSettle(lab);
      submitCaseResponse(incorrect, lab, { control: 'disable the business service and delete the evidence' });
      const incorrectStatus = evaluateLab(incorrect, lab);
      expect(incorrectStatus.score).toBeLessThan(100);
      expect(incorrectStatus.results.find((result) => result.task === 'control')?.pass).toBe(false);

      const solved = bootAndSettle(lab);
      submitCaseResponse(solved, lab);
      const solvedStatus = evaluateLab(solved, lab);
      expect(solvedStatus, JSON.stringify(solvedStatus.results)).toMatchObject({ score: 100, total: 100 });
    });
  }

  it('checks DAC, MAC, RBAC, and ABAC through real endpoint permissions and audit events', () => {
    const lab = SECURITY_FOUNDATIONS_LABS.find((candidate) => candidate.name === 'sec-access-matrix')!;
    expect(evaluateLab(bootAndSettle(lab), lab).score).toBe(0);

    const wrong = bootAndSettle(lab);
    expect(endpointCommand(wrong, 'analyst', 'cat /srv/secret.txt')).toBe(true);
    expect(endpointCommand(wrong, 'analyst', 'echo changed > /srv/public.txt')).toBe(true);
    expect(endpointCommand(wrong, 'guest', 'cat /srv/role.txt')).toBe(true);
    expect(endpointCommand(wrong, 'fieldtech', 'cat /srv/attribute.txt')).toBe(true);
    expect(evaluateLab(wrong, lab).score).toBe(0);

    const solved = bootAndSettle(lab);
    expect(endpointCommand(solved, 'analyst', 'policy load /home/analyst/policy.json')).toBe(true);
    expect(endpointCommand(solved, 'analyst', 'cat /srv/secret.txt')).toBe(false);
    expect(endpointCommand(solved, 'analyst', 'echo changed > /srv/public.txt')).toBe(false);
    const roleRead = endpointCommandResult(solved, 'analyst', 'cat /srv/role.txt');
    expect(roleRead.ok, roleRead.reason).toBe(true);
    expect(endpointCommand(solved, 'guest', 'cat /srv/role.txt')).toBe(false);
    expect(endpointCommand(solved, 'analyst', 'cat /srv/attribute.txt')).toBe(true);
    expect(endpointCommand(solved, 'fieldtech', 'cat /srv/attribute.txt')).toBe(false);
    expect(evaluateLab(solved, lab)).toMatchObject({ score: 100, total: 100 });
  });

  it('hardens the endpoint while keeping the approved business service available', () => {
    const lab = SECURITY_FOUNDATIONS_LABS.find((candidate) => candidate.name === 'sec-host-baseline')!;
    const unsolved = evaluateLab(bootAndSettle(lab), lab);
    expect(unsolved.score).toBeLessThan(unsolved.total);
    expect(unsolved.results.find((result) => result.task === 'prevention')?.pass).toBe(false);
    expect(unsolved.results.find((result) => result.task === 'contain-indicator')?.pass).toBe(false);
    const solved = bootAndSettle(lab);
    for (const command of [
      'policy protection on',
      'policy allowlist add /opt/netforge/bin/web',
      'policy allowlist on',
      'scan',
    ]) expect(endpointCommand(solved, 'admin', command), command).toBe(true);
    const status = evaluateLab(solved, lab);
    expect(status, JSON.stringify(status.results)).toMatchObject({ score: 100, total: 100 });
  });
});
