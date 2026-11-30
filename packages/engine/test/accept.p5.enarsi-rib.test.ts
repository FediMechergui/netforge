import { describe, expect, it } from 'vitest';
import { courseById, ENARSI_OBJECTIVES } from '../src/curriculum/index.js';
import { evaluateLab } from '../src/sim/lab-checks.js';
import { createReplay } from '../src/sim/replay.js';
import { enarsiRib as lab } from '../src/sim/scenarios/enarsi-rib.js';
import { createSimulation } from '../src/sim/simulation.js';

function branch() {
  const sim = createSimulation({ seed: lab.seed! });
  sim.loadTopology({ ...lab.build(), lab: { name: lab.name, version: 1 } });
  sim.runToIdle();
  const console = sim.cli.open('r1', 'console');
  sim.cli.exec(console, 'enable');
  return { sim, grade: () => evaluateLab(sim, lab),
    show: (destination: string) => sim.cli.exec(console, 'show ip route ' + destination).output,
    configure: (lines: readonly string[]) => {
      expect(sim.configure('r1', lines).lines.filter(line => !line.ok)).toEqual([]);
      sim.runToIdle();
    } };
}

describe('ENARSI recursive route repair', () => {
  it('shows longest-prefix resolution, changes the outgoing interface on withdrawal and replays the solved grade', () => {
    expect(courseById('enarsi')!.modules.flatMap(module => module.lessons).find(lesson => lesson.lab === lab.name)?.theory).toContain('next hop');
    expect(ENARSI_OBJECTIVES.filter(objective => objective.lab === lab.name).map(objective => objective.task)).toEqual(lab.tasks!.map(task => task.id));
    const { sim, grade, show, configure } = branch();
    expect(grade().score).toBe(0);
    expect(show('198.51.100.10')).toBe('No installed route matches 198.51.100.10.');
    expect(show('203.0.113.9')).toContain('via 10.0.0.6 [40/0]');
    configure(lab.solution!.R1!);
    const before = sim.position();
    expect(grade().score).toBe(100);
    expect(sim.position()).toEqual(before);
    expect(show('198.51.100.10')).toContain('Resolved outgoing interface: GigabitEthernet0/1');
    expect(show('203.0.113.9')).toContain('via 10.0.0.2 [5/0]');
    const replay = createReplay(sim.journal());
    expect(replay.advance(sim.position()).reached).toBe(true);
    expect(evaluateLab(replay.sim, lab).score).toBe(100);
    configure(['interface GigabitEthernet0/1', 'shutdown', 'exit']);
    expect(show('198.51.100.10')).toContain('Resolved outgoing interface: Serial0/0/0');
    configure(['interface Serial0/0/0', 'shutdown', 'exit']);
    expect(show('198.51.100.10')).toBe('No installed route matches 198.51.100.10.');
    expect(show('203.0.113.9')).toBe('No installed route matches 203.0.113.9.');
  });

  it('rejects a working shortcut and a backup with the wrong preference', () => {
    const { grade, configure } = branch();
    configure(['no ip route 203.0.113.9 255.255.255.255 10.0.0.2 200', 'ip route 203.0.113.9 255.255.255.255 10.0.0.2 5',
      'ip route 198.51.100.0 255.255.255.0 10.0.0.2']);
    const shortcut = grade();
    expect(shortcut.results.find(task => task.task === 'service')?.assertions.at(-1)?.pass).toBe(true);
    expect(shortcut.score).toBe(30);
    configure(['no ip route 198.51.100.0 255.255.255.0 10.0.0.2', 'ip route 198.51.100.0 255.255.255.0 203.0.113.9',
      'no ip route 203.0.113.9 255.255.255.255 10.0.0.6 40', 'ip route 203.0.113.9 255.255.255.255 10.0.0.6 75']);
    expect(grade().score).toBe(60);
  });
});
