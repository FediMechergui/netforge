import { describe, expect, it } from 'vitest';
import { SEC } from '../src/contracts/time.js';
import type { AclRow } from '../src/contracts/tables.js';
import { createStagedSimulation } from './staged.world.js';

function world() {
  const sim = createStagedSimulation({ seed: 81, stage: 'P3c' });
  sim.addDevice({ id: 'r', type: 'router.nf2911', name: 'R1' });
  sim.runFor(sim.device('r')!.model.bootNs + SEC);
  const result = sim.configure('r', [
    'ip access-list extended EDGE', '10 deny tcp any any eq 443', '20 permit ip any any', 'exit',
    'ipv6 access-list EDGE', 'deny tcp any any eq 443', 'exit',
    'ip access-list standard UNBOUND', 'permit host 192.0.2.10', 'exit',
    'ip access-list extended EMPTY', 'exit',
    'interface GigabitEthernet0/0', 'ip access-group EDGE in', 'ipv6 traffic-filter EDGE out', 'exit',
    'line vty 0 4', 'access-class EDGE in', 'ipv6 access-class EDGE in', 'exit',
  ]);
  expect(result.ok, JSON.stringify(result.lines)).toBe(true);
  return sim;
}

describe('read-only ACL workbench projection', () => {
  it('keeps same-name families separate, includes unbound/empty lists and resolves interface and VTY bindings', () => {
    const sim = world();
    const lists = sim.aclLists!('r');
    const v4 = lists.find((list) => list.name === 'EDGE' && list.family === 4)!;
    const v6 = lists.find((list) => list.name === 'EDGE' && list.family === 6)!;
    expect(v4.bindings).toEqual([{ device: 'r', iface: 'GigabitEthernet0/0', dir: 'in' }, { device: 'r', iface: 'vty', dir: 'in' }]);
    expect(v6.bindings).toEqual([{ device: 'r', iface: 'GigabitEthernet0/0', dir: 'out' }, { device: 'r', iface: 'vty', dir: 'in' }]);
    expect(v6.entries.slice(-3).map((row) => row.implicit)).toEqual(['nd-na', 'nd-ns', 'deny']);
    expect(lists.find((list) => list.name === 'UNBOUND')?.bindings).toEqual([]);
    expect(lists.find((list) => list.name === 'EMPTY')?.entries.every((row) => row.seq === null)).toBe(true);
  });

  it('reads family-qualified counts without adding trace, journal or state changes, and returns detached views', () => {
    const sim = world();
    const table = sim.device('r')!.tables.get<AclRow>('acl')!;
    table.set({ ...table.get('4|EDGE|10')!, matches: 7 });
    table.set({ ...table.get('6|EDGE|10')!, matches: 3 });
    const before = JSON.stringify({ journal: sim.journal(), snapshot: sim.snapshot(), trace: sim.trace(0), position: sim.position() });
    const lists = sim.aclLists!('r');
    expect(lists.find((list) => list.name === 'EDGE' && list.family === 4)?.entries[0]?.matches).toBe(7);
    expect(lists.find((list) => list.name === 'EDGE' && list.family === 6)?.entries[0]?.matches).toBe(3);
    expect(JSON.stringify({ journal: sim.journal(), snapshot: sim.snapshot(), trace: sim.trace(0), position: sim.position() })).toBe(before);
    Object.assign(lists[0]!.entries[0]!, { matches: 999 });
    expect(sim.aclLists!('r')[0]!.entries[0]!.matches).toBe(7);
  });

  it('rejects an unknown device and omits old bindings after configuration changes', () => {
    const sim = world();
    expect(() => sim.aclLists!('missing')).toThrow();
    expect(sim.configure('r', ['interface GigabitEthernet0/0', 'no ip access-group EDGE in', 'exit']).ok).toBe(true);
    expect(sim.aclLists!('r').find((list) => list.name === 'EDGE' && list.family === 4)?.bindings).toEqual([{ device: 'r', iface: 'vty', dir: 'in' }]);
  });
});
