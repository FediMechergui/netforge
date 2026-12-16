import { describe, expect, it } from 'vitest';
import { labDocumentOf } from '../src/contracts/lab-document.js';
import type { OspfLsaRow, OspfNeighborRow } from '../src/contracts/tables.js';
import { SEC } from '../src/contracts/time.js';
import { parseLabDocument } from '../src/io/lab-schema.js';
import { evaluateLab } from '../src/sim/lab-checks.js';
import { encorOspfAreas as lab } from '../src/sim/scenarios/encor-ospf.js';
import { createSimulation } from '../src/sim/simulation.js';

const branch = '0.0.0.20', exit = '0.0.0.0/0', service = '172.22.20.0/24';
const floorRoute = '172.20.8.0/23';

function start() {
  const doc = parseLabDocument(labDocumentOf(lab));
  const sim = createSimulation({ seed: doc.meta.seed });
  sim.loadTopology(doc.topology);
  sim.runToIdle();
  function configure(id: string, ...lines: string[]) {
    expect(sim.configure(id, ['router ospf 1', ...lines, 'exit']).lines.filter(line => !line.ok)).toEqual([]);
    sim.runToIdle();
  }
  function apply() {
    for (const [label, lines] of Object.entries(doc.solution!)) {
      expect(sim.configure(label.toLowerCase(), lines).ok).toBe(true);
      sim.runToIdle();
    }
  }
  function show(id: string, line: string) {
    const session = sim.cli.open(id, 'console');
    sim.cli.exec(session, 'enable');
    const output = sim.cli.exec(session, line).output;
    sim.cli.close(session);
    return output;
  }
  const rib = (id: string, key: string) => sim.device(id)!.tables.rib.rows().find(row => row.key === key);
  const lsas = (id: string) => sim.device(id)!.tables.get<OspfLsaRow>('ospf-lsdb')!.rows().filter(row => !row.maxAge);
  const neighbors = (id: string) => sim.device(id)!.tables.get<OspfNeighborRow>('ospf-neighbors')!.rows().filter(n => n.state === 'full');
  return { sim, configure, apply, show, rib, lsas, neighbors, grade: () => evaluateLab(sim, lab) };
}

describe('OSPFv2 area types in Enterprise Core', () => {
  it('rejects mismatched E bits, recovers the adjacency and keeps the backbone database intact', () => {
    const { sim, configure, show, rib, lsas, neighbors } = start();
    expect(rib('r1', exit)?.routeType).toBe('E2');
    expect(lsas('r1').some(row => row.type === 4)).toBe(true);
    expect(lsas('r1').some(row => row.type === 5)).toBe(true);
    const since = neighbors('r3')[0]!.stateSince;
    configure('r1', 'area 20 stub');
    sim.runFor(45 * SEC);
    expect(neighbors('r1')).toHaveLength(0);
    expect(show('r1', 'show ip ospf interface')).toContain('external routing capability (E bit)');
    expect(rib('r1', exit)).toBeUndefined();
    expect(lsas('r1').some(row => row.type > 2)).toBe(false);
    configure('r2', 'area 0.0.0.20 stub');
    expect(neighbors('r2')).toHaveLength(2);
    expect(neighbors('r3')[0]?.stateSince).toBe(since);
    expect(rib('r1', exit)).toMatchObject({ source: 'O', routeType: 'IA', metric: 4, isDefault: true });
    expect(rib('r1', service)).toMatchObject({ routeType: 'IA', metric: 5 });
    expect(lsas('r1').every(row => row.scope === branch && row.type <= 3 && row.options === 0)).toBe(true);
    expect(lsas('r2').some(row => row.scope === 'as' && row.type === 5)).toBe(true);
    expect(lsas('r2').some(row => row.scope === branch && row.type === 4)).toBe(false);
    expect(rib('r2', exit)?.routeType).toBe('E2');
    configure('r1', 'default-information originate always');
    expect(lsas('r1').some(row => row.type === 5)).toBe(false);
    expect(lsas('r2').some(row => row.type === 5 && row.advRouter === '1.1.1.1')).toBe(false);
  }, 45_000);

  it('recomputes a changed default cost without resetting peers and restores ordinary stub and normal areas', () => {
    const { configure, show, rib, lsas, neighbors } = start();
    configure('r2', 'area 20 default-cost 12', 'area 20 stub no-summary');
    configure('r1', 'area 20 stub');
    const since = neighbors('r1')[0]!.stateSince;
    expect(show('r2', 'show ip ospf')).toContain('Area 0.0.0.20 (stub, no-summary)');
    expect(lsas('r1').filter(row => row.type === 3)).toMatchObject([{ metric: 12, mask: '0.0.0.0', options: 0 }]);
    expect(rib('r1', exit)?.metric).toBe(15);
    expect(rib('r1', service)).toBeUndefined();
    configure('r2', 'area 20 default-cost 30');
    expect(rib('r1', exit)?.metric).toBe(33);
    configure('r2', 'no area 20 default-cost', 'no area 20 stub no-summary');
    expect(rib('r1', exit)?.metric).toBe(4);
    expect(rib('r1', service)?.metric).toBe(5);
    expect(neighbors('r1')[0]?.stateSince).toBe(since);
    configure('r2', 'no area 20 stub');
    configure('r1', 'no area 20 stub');
    expect(rib('r1', exit)?.routeType).toBe('E2');
    expect(lsas('r1').some(row => row.type === 3 && row.mask === '0.0.0.0')).toBe(false);
    expect(lsas('r1').some(row => row.type === 4)).toBe(true);
    expect(lsas('r1').some(row => row.type === 5)).toBe(true);
  }, 45_000);

  it('prevents unsupported backbone and metric values from disturbing a working area', () => {
    const { sim, apply, show, rib } = start();
    apply();
    for (const line of ['area 0 stub', 'area 0.0.0.0 stub no-summary', 'area 0 default-cost 40', 'area 20 default-cost 16777215',
      'area 20 default-cost -1', 'area 20 stub bogus']) {
      expect(sim.configure('r2', ['router ospf 1', line]).ok, line).toBe(false);
    }
    sim.runToIdle();
    expect(show('r2', 'show ip protocols')).toContain('Area 20 stub no-summary default cost 12');
    expect(rib('r1', exit)?.metric).toBe(15);
    expect(rib('r3', floorRoute)?.metric).toBe(11);
    const snapshot = sim.exportTopology();
    const reopened = createSimulation({ seed: snapshot.seed });
    reopened.loadTopology(snapshot);
    reopened.runToIdle();
    expect(reopened.device('r1')!.tables.rib.rows().find(row => row.key === exit)?.metric).toBe(15);
    expect(reopened.device('r1')!.tables.get<OspfLsaRow>('ospf-lsdb')!.rows().some(row => row.type > 3)).toBe(false);
  }, 45_000);

  it('grades both directions and rejects ordinary stubs and pinned summaries even though traffic passes', () => {
    const { grade, apply, configure, sim, rib } = start();
    expect(grade().score).toBe(0);
    apply();
    const before = sim.position();
    expect(grade().score).toBe(100);
    expect(sim.position()).toEqual(before);
    configure('r2', 'no area 20 stub no-summary');
    expect(rib('r1', service)?.metric).toBe(5);
    const ordinary = grade();
    expect(ordinary.results.filter(row => !row.pass).map(row => row.task)).toEqual(['default']);
    expect(ordinary.score).toBe(75);
    configure('r2', 'area 20 stub no-summary', 'area 20 range 172.20.8.0 255.255.254.0 cost 10');
    const pinned = grade();
    expect(pinned.results.filter(row => !row.pass).map(row => row.task)).toEqual(['outage']);
    expect(pinned.score).toBe(70);
    sim.removeLink('upper-r1');
    sim.runFor(45 * SEC);
    expect(rib('r3', floorRoute)?.metric).toBe(11);
    sim.removeLink('lower-r1');
    sim.runFor(45 * SEC);
    expect(rib('r3', floorRoute)).toBeUndefined();
    expect(rib('r2', floorRoute)).toBeUndefined();
    expect(rib('r1', exit)?.metric).toBe(15);
  }, 90_000);
});
