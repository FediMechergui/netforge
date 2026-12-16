import { describe, expect, it } from 'vitest';
import type { OspfLsaRow } from '../src/contracts/tables.js';
import { SEC } from '../src/contracts/time.js';
import { labDocumentOf } from '../src/contracts/lab-document.js';
import { evaluatePrefixList, readPrefixRule } from '../src/core/prefix-list.js';
import { parseLabDocument } from '../src/io/lab-schema.js';
import { applyAreaPolicy, parseAreaRange } from '../src/protocols/ospf/area-policy.js';
import { evaluateLab } from '../src/sim/lab-checks.js';
import { enarsiOspfSummary as lab } from '../src/sim/scenarios/enarsi-ospf.js';
import { createSimulation } from '../src/sim/simulation.js';

const summary = '10.44.0.0/22', west = '10.44.0.0/24', east = '10.44.1.0/24';
const answer = lab.solution!.R2!;
function start() {
  const doc = parseLabDocument(labDocumentOf(lab));
  const sim = createSimulation({ seed: doc.meta.seed });
  sim.loadTopology(doc.topology);
  sim.runToIdle();
  function configure(...lines: string[]) {
    expect(sim.configure('r2', lines).lines.filter(line => !line.ok)).toEqual([]);
    sim.runToIdle();
  }
  function show(line: string) {
    const session = sim.cli.open('r2', 'console');
    sim.cli.exec(session, 'enable');
    const output = sim.cli.exec(session, line).output;
    sim.cli.close(session);
    return output;
  }
  const rib = (id: string, key: string) => sim.device(id)!.tables.rib.rows().find(r => r.key === key);
  const type3 = () => sim.device('r3')!.tables.get<OspfLsaRow>('ospf-lsdb')!.rows()
    .filter(row => row.type === 3 && !row.maxAge && row.advRouter === '2.2.2.2' && row.lsid.startsWith('10.44.'));
  const grade = () => evaluateLab(sim, lab);
  return { sim, show, configure, rib, type3, grade };
}

describe('IPv4 route prefix policy', () => {
  it('matches length boundaries, returns a decision trail and defaults to deny', () => {
    const rules = ['seq 1 deny 10.44.0.0/24', 'seq 8 permit 10.44.0.0/22 ge 24 le 26', 'seq 9 permit 10.44.0.0/22']
      .map(line => readPrefixRule(line.split(' '))!);
    const select = (network: string, prefixLen: number) => evaluatePrefixList(rules, { network, prefixLen });
    expect(select('10.44.0.0', 24)).toEqual({ action: 'deny', sequence: 1, examined: [1] });
    expect(select('10.44.1.0', 24)).toEqual({ action: 'permit', sequence: 8, examined: [1, 8] });
    expect(select('10.44.3.192', 26).sequence).toBe(8);
    expect(select('10.44.3.192', 27).action).toBe('deny');
    expect(select('10.44.0.0', 22).sequence).toBe(9);
    expect(select('10.44.0.0', 23).action).toBe('deny');
    expect(select('10.44.4.0', 24)).toEqual({ action: 'deny', sequence: undefined, examined: [1, 8, 9] });
    for (const rule of ['deny 10.44.0.1/24', 'deny 10.44.0.0/22 ge 22', 'permit 10.44.0.0/22 le 33',
      'deny 10.44.0.0/22 ge 27 le 26', 'permit 0.0.0.0/0 le 32 le 30', 'seq 0 deny 0.0.0.0/0']) {
      expect(readPrefixRule(rule.split(' '), 5)).toBeUndefined();
    }
  });

  it('keeps source and destination filtering separate and never combines inter-area paths', () => {
    const area = '0.0.0.10';
    const range = parseAreaRange(area, '10.44.0.0', '255.255.252.0', [])!;
    const inner = parseAreaRange(area, '10.44.0.0', '255.255.255.0', ['not-advertise'])!;
    const component = { area, network: '10.44.0.0', prefixLen: 24, cost: 5, hopAreas: [area], inter: false };
    const remote = { ...component, area: '0.0.0.0', inter: true, network: '10.44.2.0' };
    const result = applyAreaPolicy({ ranges: [inner, range], filters: [] },
      [component, { ...component, network: '10.44.1.0', cost: 9 }, remote]);
    expect(result.exported.map(r => [r.network, r.prefixLen, r.cost])).toEqual([['10.44.2.0', 24, 5], ['10.44.0.0', 22, 9]]);
    expect(result.active.map(r => r.components)).toEqual([1, 1]);
    expect(parseAreaRange(area, '10.44.1.0', '255.255.252.0', [])).toBeUndefined();
    expect(parseAreaRange(area, '10.44.0.0', '255.0.255.0', [])).toBeUndefined();
    expect(parseAreaRange(area, '10.44.0.0', '255.255.252.0', ['cost', '16777215'])).toBeUndefined();
  });

  it('preserves sequence order, automatic numbering, non-destructive errors and precise deletion', () => {
    const { sim, show, configure } = start();
    configure('ip prefix-list SITES seq 20 permit 10.44.0.0/22 ge 24 le 26', 'ip prefix-list SITES seq 2 deny 10.44.0.0/24',
      'ip prefix-list SITES deny 0.0.0.0/0 le 32');
    expect(show('show ip prefix-list SITES').match(/seq \d+/g)).toEqual(['seq 2', 'seq 20', 'seq 25']);
    expect(show('show ip prefix-list SITES 10.44.0.0/24')).toContain('deny at sequence 2');
    for (const command of ['ip prefix-list SITES seq 2 permit 10.44.0.0/24', 'ip prefix-list SITES deny 10.44.1.0/22',
      'ip prefix-list SITES permit 10.44.0.0/22 ge 33', 'ip prefix-list SITES deny 10.44.0.0/22 le 20']) {
      expect(sim.configure('r2', [command]).ok, command).toBe(false);
    }
    configure('no ip prefix-list SITES seq 2 permit 10.44.0.0/24');
    expect(show('show ip prefix-list SITES 10.44.0.0/24')).toContain('deny at sequence 2');
    configure('no ip prefix-list SITES seq 2', 'no ip prefix-list SITES seq 25');
    expect(show('show ip prefix-list SITES 10.44.0.0/24')).toContain('permit at sequence 20');
    expect(show('show ip prefix-list SITES 10.44.0.0/22')).toContain('implicit deny');
    configure('no ip prefix-list SITES');
    expect(show('show ip prefix-list SITES')).toContain('No matching');
  }, 45_000);
});

describe('OSPFv2 area border policy on the shipping catalog', () => {
  it('replaces the type 3 body for a shared LSID, recomputes the surviving cost and flushes the final range', () => {
    const { sim, configure, show, rib, type3 } = start();
    expect(type3()).toMatchObject([{ lsid: '10.44.0.0', mask: '255.255.255.0', metric: 44 }]);
    configure(...answer);
    expect(type3()).toMatchObject([{ lsid: '10.44.0.0', mask: '255.255.252.0', metric: 9 }]);
    expect(show('show ip protocols')).toContain('Area 10 range 10.44.0.0/22 advertise cost maximum');
    expect(show('show ip route 10.44.2.10')).toContain('Forwarding action: discard');
    expect(rib('r2', west)?.metric).toBe(5);
    expect(rib('r2', east)?.metric).toBe(9);
    expect(rib('r2', summary)).toMatchObject({ source: 'O', metric: 9, ad: 110, discard: true });
    expect(rib('r3', summary)).toMatchObject({ source: 'O', routeType: 'IA', metric: 10 });
    const saved = sim.exportTopology();
    const reopened = createSimulation({ seed: saved.seed });
    reopened.loadTopology(saved);
    reopened.runToIdle();
    expect(reopened.device('r3')!.tables.rib.rows().find(r => r.key === summary)?.metric).toBe(10);
    sim.removeLink('east-r1');
    sim.runFor(45 * SEC);
    expect(type3()).toMatchObject([{ mask: '255.255.252.0', metric: 5 }]);
    expect(rib('r3', summary)?.metric).toBe(6);
    sim.removeLink('west-r1');
    sim.runFor(45 * SEC);
    expect(type3()).toEqual([]);
    expect(rib('r3', summary)).toBeUndefined();
    expect(rib('r2', summary)).toBeUndefined();
    expect(rib('r3', '10.0.12.0/30')?.routeType).toBe('IA');
  }, 60_000);

  it('updates source lists and destination lists while both adjacencies stay up', () => {
    const { configure, show, rib, type3 } = start();
    configure(...answer);
    configure('ip prefix-list BRANCH seq 1 deny 10.44.0.0/22 le 32');
    expect(type3()).toEqual([]);
    expect(rib('r2', summary)?.discard).toBe(true);
    configure('no ip prefix-list BRANCH seq 1', 'ip prefix-list BRANCH seq 1 deny 10.44.0.0/24');
    expect(type3()).toHaveLength(1);
    configure('router ospf 1', 'area 0 filter-list prefix TO-CORE in', 'exit');
    expect(show('show ip protocols')).toContain('TO-CORE in (no rules, implicit deny)');
    expect(rib('r3', summary)).toBeUndefined();
    configure('ip prefix-list TO-CORE permit 10.44.0.0/24');
    expect(type3()).toEqual([]);
    configure('ip prefix-list TO-CORE permit 10.44.0.0/22');
    expect(type3()).toHaveLength(1);
    expect(rib('r3', '10.0.12.0/30')).toBeUndefined();
    configure('router ospf 1', 'no area 0 filter-list prefix WRONG in', 'exit');
    expect(rib('r3', '10.0.12.0/30')).toBeUndefined();
    configure('router ospf 1', 'no area 0 filter-list prefix TO-CORE in', 'exit');
    expect(rib('r3', '10.0.12.0/30')?.routeType).toBe('IA');
    configure('no ip prefix-list BRANCH');
    expect(type3()).toEqual([]);
    configure('ip prefix-list BRANCH permit 0.0.0.0/0 le 32');
    expect(type3()).toHaveLength(1);
  }, 60_000);

  it('retains a suppressed range locally and restores component LSAs when the range is deleted', () => {
    const { configure, rib, type3 } = start();
    configure(...answer);
    configure('router ospf 1', 'area 10 range 10.44.0.0 255.255.252.0 not-advertise', 'exit');
    expect(type3()).toEqual([]);
    expect(rib('r2', summary)?.discard).toBe(true);
    expect(rib('r2', east)?.metric).toBe(9);
    configure('router ospf 1', 'no area 0.0.0.10 range 10.44.0.0 255.255.252.0', 'exit');
    expect(type3().map(row => row.mask)).toEqual(['255.255.255.0', '255.255.255.0']);
    expect(rib('r2', summary)).toBeUndefined();
    expect(rib('r3', east)?.metric).toBe(10);
    expect(rib('r3', west)?.metric).toBe(6);
  }, 60_000);

  it('grades the reference, fixed-cost and overbroad alternatives using independent failures', () => {
    const { configure, grade, sim } = start();
    expect(grade().score).toBe(0);
    configure(...answer);
    const before = sim.position();
    expect(grade().score).toBe(100);
    expect(sim.position()).toEqual(before);
    configure('router ospf 1', 'area 10 range 10.44.0.0 255.255.252.0 cost 9', 'exit');
    const fixed = grade();
    expect(fixed.results.find(row => row.task === 'coverage')?.pass).toBe(true);
    expect(fixed.results.find(row => row.task === 'survive')?.pass).toBe(false);
    expect(fixed.score).toBeLessThan(100);
    configure('router ospf 1', 'area 10 range 10.44.0.0 255.255.252.0', 'exit', 'no ip prefix-list BRANCH seq 5');
    expect(grade().results.find(row => row.task === 'export')?.pass).toBe(false);
  }, 90_000);
});
