import { describe, expect, it } from 'vitest';
import { createSimulation } from '../src/sim/simulation.js';
import { evaluateLab } from '../src/sim/lab-checks.js';
import { createReplay } from '../src/sim/replay.js';
import { encorCampusDesign, encorCampusSwitching } from '../src/sim/scenarios/encor-campus.js';
import { labDocumentOf } from '../src/contracts/lab-document.js';
import { parseLabDocument } from '../src/io/lab-schema.js';
import { courseById, ENCOR_OBJECTIVES } from '../src/curriculum/index.js';
import { ENCOR_LABS } from '../src/sim/scenarios/ccnp.js';

describe('ENCOR campus failure domains', () => {
  it('maps each lesson and campus task to a taught objective', () => {
    const lessons = courseById('encor')!.modules.flatMap(module => module.lessons);
    expect(lessons.map(row => row.lab)).toEqual(ENCOR_LABS.map(lab => lab.name));
    expect(new Set(ENCOR_OBJECTIVES.map(o => o.id)).size).toBe(ENCOR_OBJECTIVES.length);
    for (const lab of [encorCampusDesign, encorCampusSwitching]) {
      expect(lessons.find(row => row.lab === lab.name)?.theory.length).toBeGreaterThan(900);
      const objectives = ENCOR_OBJECTIVES.filter(o => o.lab === lab.name);
      expect(objectives.every(o => o.lesson === lessons.find(row => row.lab === lab.name)?.id)).toBe(true);
      expect(objectives.map(o => o.task)).toEqual(lab.tasks!.map(task => task.id));
      for (const id of objectives.flatMap(o => o.prerequisites)) expect(ENCOR_OBJECTIVES.some(o => o.id === id)).toBe(true);
    }
  });
  for (const lab of [encorCampusDesign, encorCampusSwitching]) {
    it(lab.name + ' tests normal traffic, fault copies, wrong repairs and exact replay', () => {
      const document = parseLabDocument(labDocumentOf(lab));
      const sim = createSimulation({ seed: lab.seed!, traceCapacity: 4096 });
      sim.loadTopology(document.topology);
      sim.runToIdle();
      function configure(device: string, lines: readonly string[]) {
        const applied = sim.configure(device.toLowerCase(), lines);
        expect(applied.lines.filter(result => !result.ok)).toEqual([]);
        sim.runToIdle();
      }
      function grade(score: number) {
        const before = sim.position();
        const result = evaluateLab(sim, lab);
        expect(sim.position()).toEqual(before);
        const failures = result.results.map(r => [r.task, r.pass, r.assertions.filter(a => !a.pass).map(a => a.detail)]);
        expect(result.score, JSON.stringify(failures)).toBe(score);
      }
      grade(0);
      for (const [name, lines] of Object.entries(lab.solution!)) configure(name, lines);
      grade(100);
      const replay = createReplay(sim.journal());
      expect(replay.advance(sim.position()).reached).toBe(true);
      expect(evaluateLab(replay.sim, lab).score).toBe(100);
      if (lab === encorCampusDesign) {
        configure('r1', ['interface GigabitEthernet0/0', 'no standby 10 track 1', 'exit']);
        grade(75);
        configure('sw1', ['interface FastEthernet0/2', 'switchport access vlan 1', 'exit']);
        expect(evaluateLab(sim, lab).results.find(r => r.task === 'isolate')?.pass).toBe(false);
      } else {
        configure('as1', ['interface FastEthernet0/24', 'switchport trunk allowed vlan 10', 'exit']);
        const pruned = evaluateLab(sim, lab);
        expect(pruned.results.filter(r => !r.pass).map(r => r.task)).toContain('transport');
        configure('as1', lab.solution!.AS1!);
        configure('ds2', ['interface GigabitEthernet0/2', 'switchport mode access', 'exit']);
        const broken = evaluateLab(sim, lab);
        expect(broken.results.filter(r => !r.pass).map(r => r.task)).toEqual(expect.arrayContaining(['bundle', 'outages']));
      }
    }, 60000);
  }
});
