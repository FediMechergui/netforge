import { describe, expect, it } from 'vitest';
import { SEC } from '../src/contracts/time.js';
import type { TraceEvent } from '../src/contracts/trace.js';
import { evaluateLab } from '../src/sim/lab-checks.js';
import { defRspan } from '../src/sim/scenarios/def-rspan.js';
import { createSimulation } from '../src/sim/simulation.js';
import { ofKind, ping } from './sim.harness.js';

function world(solved: boolean) {
  const sim = createSimulation({ seed: defRspan.seed! });
  sim.loadTopology(defRspan.build());
  sim.runFor(90 * SEC);
  if (solved) {
    for (const [name, lines] of Object.entries(defRspan.solution!)) {
      const command = sim.configure(name.toLowerCase(), lines);
      expect(command.ok, JSON.stringify(command)).toBe(true);
    }
    sim.runFor(70 * SEC);
  }
  return sim;
}

function exchange(sim: ReturnType<typeof world>) {
  const frames: TraceEvent[] = [];
  const unsubscribe = sim.onTrace(event => {
    if (event.kind === 'frameRx' && sim.pdu(event.pdu.id)?.layer('icmpv4')) frames.push(event);
  });
  try {
    expect(ping(sim, 'client', '192.0.2.20').result.error).toBeUndefined();
    sim.runFor(5 * SEC);
    return ofKind(frames, 'frameRx');
  } finally { unsubscribe(); }
}

describe('remote SPAN across a transit switch', () => {
  it('grades the initial and solved lab in the normal catalog', () => {
    expect(evaluateLab(world(false), defRspan).score).toBe(0);
    const report = evaluateLab(world(true), defRspan);
    expect(report, JSON.stringify(report.results)).toMatchObject({ score: 100, total: 100 });
  });

  it('delivers one clean copy per direction without learning or forwarding to an access port', () => {
    const sim = world(true);
    expect(sim.configure('transit', ['interface FastEthernet0/2', 'switchport access vlan 911']).ok).toBe(true);
    sim.runFor(35 * SEC);
    const frames = exchange(sim);
    const received = frames.filter(e => e.device === 'analyzer').map(e => sim.pdu(e.pdu.id)!);
    expect(received.map(p => p.get('icmpv4.type'))).toEqual([8, 0, 8, 0, 8, 0, 8, 0, 8, 0]);
    expect(received.every(p => p.meta.mirror && !p.meta.rspan && !p.layer('dot1q'))).toBe(true);
    expect(frames.filter(e => e.device === 'desk')).toHaveLength(0);
    expect(frames.filter(e => e.device === 'app')).toHaveLength(5);
    for (const name of ['edge', 'transit', 'soc']) {
      expect(sim.device(name)!.tables.cam.rows().filter(row => row.vlan === 911)).toEqual([]);
    }
  });

  it('honors source direction, trunk pruning and live removal of the transit VLAN role', () => {
    const sim = world(true);
    expect(sim.configure('edge', ['monitor session 1 source interface Fa0/1 rx']).ok).toBe(true);
    expect(exchange(sim).filter(e => e.device === 'analyzer').map(e => sim.pdu(e.pdu.id)!.get('icmpv4.type'))).toEqual([8, 8, 8, 8, 8]);
    const wrong = evaluateLab(sim, defRspan);
    expect(wrong.score).toBeLessThan(100);
    expect(wrong.results.find(r => r.task === 'evidence')?.pass).toBe(false);
    expect(sim.configure('transit', ['interface GigabitEthernet0/2', 'switchport trunk allowed vlan 1']).ok).toBe(true);
    const pruned = exchange(sim);
    expect(pruned.filter(e => e.device === 'analyzer')).toHaveLength(0);
    expect(pruned.filter(e => e.device === 'client')).toHaveLength(5);
    expect(sim.configure('transit', ['interface GigabitEthernet0/2', 'switchport trunk allowed vlan 1,911', 'exit', 'vlan 911', 'no remote-span']).ok).toBe(true);
    sim.runFor(70 * SEC);
    expect(exchange(sim).filter(e => e.device === 'analyzer')).toHaveLength(0);
    expect(sim.configure('transit', ['vlan 911', 'remote-span']).ok).toBe(true);
    sim.runFor(70 * SEC);
    expect(exchange(sim).filter(e => e.device === 'analyzer')).toHaveLength(5);
    const session = sim.cli.open('soc', 'console');
    expect(sim.cli.exec(session, 'show monitor session 2').output).toContain('Source remote VLAN: 911');
    expect(sim.configure('soc', ['vlan 911', 'no remote-span']).ok).toBe(true);
    expect(sim.cli.exec(session, 'show monitor session 2').output).toContain('inactive');
  });
});
