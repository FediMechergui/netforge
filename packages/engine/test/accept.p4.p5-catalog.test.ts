import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { labDocumentOf } from '../src/contracts/lab-document.js';
import {
  courseById, COURSES, ENARSI_OBJECTIVES, ENCOR_OBJECTIVES, ETHICAL_ASSESSMENT_OBJECTIVES,
  NETWORK_DEFENSE_OBJECTIVES, SECURITY_FOUNDATIONS_OBJECTIVES, SECURITY_OPERATIONS_OBJECTIVES,
} from '../src/curriculum/index.js';
import { parseLabDocument } from '../src/io/lab-schema.js';
import { evaluateLab } from '../src/sim/lab-checks.js';
import { SCENARIOS } from '../src/sim/scenarios.js';
import { SEC } from '../src/contracts/time.js';
import { MONITORING_LAB_ACTIONS } from '../src/sim/scenarios/ccna3/mgmt.js';
import { SECURE_ACCESS_LOGINS } from '../src/sim/scenarios/ccna3/hardening.js';
import { defDynamicAcl, defIpv6Guard, defManagement, defPvlan, defSensors } from '../src/sim/scenarios/security-defense.js';
import { createSimulation } from '../src/sim/simulation.js';

const inventories = [
  ['Foundations', 'security-foundations', SECURITY_FOUNDATIONS_OBJECTIVES, 12],
  ['Operations', 'cyberops', SECURITY_OPERATIONS_OBJECTIVES, 16],
  ['Defense', 'network-security', NETWORK_DEFENSE_OBJECTIVES, 16],
  ['Assessment', 'ethical-hacker', ETHICAL_ASSESSMENT_OBJECTIVES, 12],
  ['Core', 'encor', ENCOR_OBJECTIVES, 26],
  ['Routing', 'enarsi', ENARSI_OBJECTIVES, 24],
] as const;
const rows = ['P4', 'P5'].flatMap(phase =>
  readFileSync(new URL('../../../docs/ARCHITECTURE-' + phase + '.md', import.meta.url), 'utf8').split(/\r?\n/));
const status = readFileSync(new URL('../../../docs/DEVELOPMENT-STATUS.md', import.meta.url), 'utf8');
const scenarios = new Map(SCENARIOS.map(scenario => [scenario.name, scenario]));

describe('P4 and P5 publishing inventory', () => {
  it('links each published lesson lab once and resolves every scenario and theory page', () => {
    const lessons = COURSES.flatMap(course => course.modules.flatMap(module => module.lessons)).filter(l => l.lab);
    expect(new Set(lessons.map(l => l.lab)).size).toBe(lessons.length);
    for (const lesson of lessons) {
      const lab = scenarios.get(lesson.lab!);
      expect(lab, lesson.id).toBeDefined();
      const document = parseLabDocument(labDocumentOf(lab!));
      expect(document.topology.seed, lesson.lab).toBe(document.meta.seed);
      expect(lesson.theory.trim(), lesson.id).not.toBe('');
    }
  });

  for (const [group, course, objectives, planned] of inventories) {
    it(course + ' counts named exercises separately from supplementary labs', () => {
      const inventory = rows.filter(row => row.startsWith('| ' + group + ' / ')).map(row => {
        const id = row.split('|')[3]?.match(/^\s*`([a-z0-9-]+)`:/)?.[1];
        expect(id, row).toBeDefined();
        return id!;
      });
      expect(inventory.length).toBe(planned);
      expect(new Set(inventory).size).toBe(planned);
      const data = courseById(course)!;
      const lessons = data.modules.flatMap(module => module.lessons);
      const live = new Set(lessons.map(lesson => lesson.lab));
      const pending = inventory.filter(id => !live.has(id));
      const label = {
        'security-foundations': 'Security Foundations', cyberops: 'Security Operations', 'network-security': 'Network Defense',
        'ethical-hacker': 'Ethical Assessment', encor: 'Enterprise Core', enarsi: 'Advanced Routing and Services',
      }[course];
      expect(status, 'Pending ' + course + ' exercises: ' + pending.join(', '))
        .toContain('| ' + label + ' | ' + live.size + ' | ' + (planned - pending.length) + ' / ' + planned + ' |');
      if (data.status === 'available') expect(pending).toEqual([]);
    });

    it(course + ' has importable labs, complete tasks and resolvable prerequisites', () => {
      const lessons = courseById(course)!.modules.flatMap(module => module.lessons);
      const ids = new Set(objectives.map(o => o.id));
      expect(ids.size).toBe(objectives.length);
      for (const objective of objectives) {
        expect(objective.course).toBe(course);
        expect(lessons.find(l => l.id === objective.lesson)?.lab, objective.id).toBe(objective.lab);
        expect(scenarios.get(objective.lab)?.tasks?.some(t => t.id === objective.task), objective.id).toBe(true);
        if ('prerequisites' in objective) for (const id of objective.prerequisites) expect(ids.has(id), id).toBe(true);
      }
      for (const lesson of lessons) {
        const lab = scenarios.get(lesson.lab!)!;
        const document = parseLabDocument(labDocumentOf(lab));
        expect(document.tasks.length, lab.name).toBeGreaterThan(0);
        expect(document.tasks.every(task => task.points > 0), lab.name).toBe(true);
        for (const task of document.tasks) {
          expect(objectives.some(o => o.lab === lab.name && o.lesson === lesson.id && o.task === task.id), lab.name + '/' + task.id).toBe(true);
        }
      }
    });
  }
});

describe('Network Defense publication regressions', () => {
  it('tests every day and both clock boundaries without changing the live router or its counters', () => {
    const doc = parseLabDocument(labDocumentOf(defDynamicAcl));
    const sim = createSimulation({ seed: doc.meta.seed });
    sim.loadTopology(doc.topology);
    sim.runToIdle();
    expect(sim.configure('r1', doc.solution!.R1!).ok).toBe(true);
    sim.runToIdle();
    const grade = () => {
      const before = sim.snapshot();
      const result = evaluateLab(sim, { ...defDynamicAcl, tasks: doc.tasks });
      expect(sim.snapshot()).toEqual(before);
      return result;
    };
    expect(grade().score).toBe(100);
    for (const hours of ['daily 08:00 to 09:00', 'monday 08:00 to 09:00',
      'weekdays 07:59 to 09:00', 'weekdays 08:00 to 08:59', 'weekdays 08:01 to 09:00', 'weekdays 08:00 to 09:01']) {
      expect(sim.configure('r1', ['no time-range CHECKS', 'time-range CHECKS', 'periodic ' + hours, 'exit']).ok).toBe(true);
      sim.runToIdle();
      const result = grade();
      expect(result.score, hours).toBe(80);
      expect(result.results.filter(row => !row.pass).map(row => row.task), hours).toEqual(['diagnostic-window']);
    }
    expect(sim.configure('r1', ['no time-range CHECKS', 'time-range CHECKS',
      'periodic monday tuesday wednesday thursday friday 08:00 to 09:00', 'exit']).ok).toBe(true);
    sim.runToIdle();
    expect(grade().score).toBe(100);
  }, 45_000);

  for (const [lab, actions] of [[defManagement, SECURE_ACCESS_LOGINS], [defSensors, MONITORING_LAB_ACTIONS]] as const) {
    it(lab.name + ' requires the learner’s runtime evidence after configuration', () => {
      const document = parseLabDocument(labDocumentOf(lab));
      const sim = createSimulation({ seed: document.meta.seed });
      sim.loadTopology(document.topology);
      sim.runToIdle();
      const idOf = (name: string) => sim.devices().find(item => item.spec.name === name)!.id;
      for (const [name, lines] of Object.entries(document.solution!)) expect(sim.configure(idOf(name), lines).ok).toBe(true);
      sim.runToIdle();
      expect(evaluateLab(sim, lab).score).toBe(80);
      for (const action of actions) {
        const consoleId = sim.cli.open(idOf(action.from), 'console');
        for (const line of action.lines) {
          sim.cli.exec(consoleId, line);
          sim.runFor(5 * SEC);
        }
        sim.cli.close(consoleId);
      }
      sim.runToIdle();
      expect(evaluateLab(sim, lab).score).toBe(100);
    }, 30_000);
  }

  for (const lab of [defIpv6Guard, defDynamicAcl, defPvlan]) {
    it(lab.name + ' grades the imported topology and rejects an incomplete repair', () => {
      const document = parseLabDocument(labDocumentOf(lab));
      const sim = createSimulation({ seed: document.meta.seed });
      sim.loadTopology(document.topology);
      sim.runToIdle();
      const grade = () => evaluateLab(sim, { ...lab, tasks: document.tasks });
      expect(grade().score).toBe(lab === defPvlan ? 25 : 0);
      const configure = (name: string, commands: readonly string[]) => {
        const device = sim.devices().find(item => item.spec.name === name)!;
        expect(sim.configure(device.id, commands).lines.filter(line => !line.ok)).toEqual([]);
        sim.runToIdle();
      };
      for (const [name, lines] of Object.entries(document.solution!)) configure(name, lines);
      const solved = grade();
      expect(solved.score, JSON.stringify(solved.results)).toBe(100);
      if (lab === defDynamicAcl) configure('R1', ['ip reflexive-list timeout 30']);
      else if (lab === defIpv6Guard) configure('SW1', ['interface FastEthernet0/2', 'no ipv6 dhcp guard', 'exit']);
      else configure('SW1', ['interface FastEthernet0/2', 'switchport private-vlan host-association 100 102', 'exit']);
      expect(grade().score).toBeLessThan(100);
    }, 30_000);
  }
});
