import { describe, expect, it } from 'vitest';
import { SEC } from '../src/contracts/time.js';
import { readSpanSessions } from '../src/protocols/l2/span.js';
import { createStagedSimulation } from './staged.world.js';

describe('local SPAN console configuration', () => {
  it('expands ranges, updates directions, removes selected sources, and preserves the other session', () => {
    const sim = createStagedSimulation({ seed: 34, stage: 'P3c' });
    sim.addDevice({ id: 'sw', type: 'switch.nfc2960', name: 'SW' }); sim.runFor(60 * SEC);
    const session = sim.cli.open('sw', 'console');
    const cmd = (line: string) => { const out = sim.cli.exec(session, line); expect(out.error, `${line}: ${out.output}`).toBeUndefined(); return out; };
    for (const line of ['enable', 'configure terminal', 'monitor session 1 source interface fa0/1 - 3 rx', 'monitor session 1 destination interface fa0/24 encapsulation replicate', 'monitor session 2 source vlan 10,20-21', 'monitor session 2 destination interface fa0/23', 'monitor session 1 source interface fa0/2 tx', 'no monitor session 1 source interface fa0/1,fa0/3', 'no monitor session 2 source vlan 20', 'end']) cmd(line);
    expect(readSpanSessions(sim.device('sw')!.running)).toEqual([
      { id: 1, sources: [{ port: 'FastEthernet0/2', direction: 'tx' }], vlans: [], destination: 'FastEthernet0/24', replicate: true },
      { id: 2, sources: [], vlans: [10, 21], destination: 'FastEthernet0/23', replicate: false },
    ]);
    expect(cmd('show monitor session 1').output).toContain('Source FastEthernet0/2: tx');
    expect(cmd('show monitor session').output).toContain('Session 2: active');
    cmd('configure terminal'); cmd('no monitor session 1'); cmd('end');
    expect(readSpanSessions(sim.device('sw')!.running).map((s) => s.id)).toEqual([2]);
  });

  it('refuses source/destination conflicts, invalid ports and a third session without changing the configuration', () => {
    const sim = createStagedSimulation({ seed: 34, stage: 'P3c' });
    sim.addDevice({ id: 'sw', type: 'switch.nfc2960', name: 'SW' }); sim.runFor(60 * SEC);
    const session = sim.cli.open('sw', 'console');
    for (const line of ['enable', 'configure terminal', 'monitor session 1 source interface fa0/1 both', 'monitor session 1 destination interface fa0/24', 'monitor session 2 source vlan 10']) expect(sim.cli.exec(session, line).error).toBeUndefined();
    const before = sim.device('sw')!.running.render();
    for (const line of ['monitor session 2 destination interface fa0/24', 'monitor session 2 destination interface fa0/1', 'monitor session 2 source interface fa0/24', 'monitor session 1 source interface fa0/99', 'monitor session 3 source vlan 30', 'monitor session 1 source vlan 20 tx']) expect(sim.cli.exec(session, line).error, line).toBeDefined();
    expect(sim.device('sw')!.running.render()).toBe(before);
  });

  it('keeps the analysis port suppressed during source changes and makes identical commands no-ops', () => {
    const sim = createStagedSimulation({ seed: 34, stage: 'P3c' });
    sim.addDevice({ id: 'sw', type: 'switch.nfc2960', name: 'SW' });
    sim.addDevice({ id: 'analyzer', type: 'pc.nfpc', name: 'Analyzer' });
    sim.addLink({ a: { device: 'sw', port: 'FastEthernet0/24' }, b: { device: 'analyzer', port: 'GigabitEthernet0' } });
    sim.runFor(60 * SEC);
    const session = sim.cli.open('sw', 'console');
    const command = (line: string) => expect(sim.cli.exec(session, line).error, line).toBeUndefined();
    for (const line of ['enable', 'configure terminal', 'monitor session 1 source interface fa0/1 rx', 'monitor session 1 destination interface fa0/24']) command(line);
    const cursor = sim.trace(0).next;
    command('monitor session 1 source interface fa0/1 rx');
    command('monitor session 1 destination interface fa0/24');
    expect(sim.trace(cursor).events.filter((e) => e.kind === 'configChange')).toEqual([]);
    command('monitor session 1 source interface fa0/2 tx');
    const changes = sim.trace(cursor).events;
    expect(changes.filter((e) => e.kind === 'pduCreated' && e.device === 'sw' && (e.process === 'stp' || e.process === 'cdp' || e.process === 'lldp'))).toEqual([]);
    expect(readSpanSessions(sim.device('sw')!.running)[0]!.destination).toBe('FastEthernet0/24');
  });
});
