import {describe, expect, it} from 'vitest';
import {labDocumentOf} from '../src/contracts/lab-document.js';
import {PROVIDER_IDS, PROVIDER_STUDIES, providerOutput, providerPair, traceProvider, type ProviderView} from '../src/core/provider.js';
import {parseLabDocument} from '../src/io/lab-schema.js';
import {evaluateLab} from '../src/sim/lab-checks.js';
import {createReplay} from '../src/sim/replay.js';
import {encorProvider as lab} from '../src/sim/scenarios/encor-provider.js';
import {createSimulation} from '../src/sim/simulation.js';
import {recordProvider} from './fixtures/provider.js';

function session() {
  const doc = parseLabDocument(labDocumentOf(lab));
  const sim = createSimulation({seed:doc.meta.seed});
  sim.loadTopology(doc.topology);
  sim.runToIdle();
  const send = (command: string, principal = 'designer') =>
    sim.securityCommand({kind: 'endpoint-command', device:'planning', principal, command});
  const open = () => JSON.parse(send('provider open').output!) as ProviderView;
  return {sim, send, open, grade: () => evaluateLab(sim, lab), solve: (wrong = false) => recordProvider(a => sim.securityCommand(a), wrong)};
}

describe('Provider MPLS forwarding and saved evidence', () => {
  it('preserves overlapping customer addresses and selects the correct egress VRF', () => {
    const [a,b] = providerPair('push');
    expect(a.destination).toBe(b.destination);
    expect(a.hops.map(providerOutput)).toEqual(['104/240','208/240','240','IP']);
    expect(b.hops.map(providerOutput)).toEqual(['104/360','208/360','360','IP']);
    expect(a.hops.map(h => h.bytes)).toEqual([508,508,504,500]);
    expect(a.hops.at(-1)?.next).toBe('Amber');
    expect(b.hops.at(-1)?.next).toBe('Teal');
  });
  it('uses the downstream binding at P1 and can finish the transport tunnel at either router', () => {
    const [old, next] = providerPair('swap');
    expect(old.hops[0]).toEqual(next.hops[0]);
    expect(next.hops[1]?.after).toEqual([219,240]);
    expect(next.hops[2]?.before).toEqual([219,240]);
    expect(next.hops[2]?.after).toEqual(old.hops[2]?.after);
    const [php, east] = providerPair('pop');
    expect(php.hops[2]?.action).toBe('pop-tunnel');
    expect(east.hops.map(h => h.action)).toEqual(['push','swap','swap','pop-tunnel','deliver']);
    expect(east.hops[3]).toMatchObject({at:'PE-E', next:'PE-E', before:[312,240], after:[240]});
    expect(east.hops.at(-1)).toEqual(php.hops.at(-1));
  });
  it('discards at the first unresolved binding without falling through to a customer IP table', () => {
    for (const name of ['Amber','Teal'] as const) {
      const core = traceProvider(name,'missing-transit');
      expect(core.hops).toHaveLength(2);
      expect(core.hops[1]).toMatchObject({at:'P1',action:'drop',bytes:0,next:null});
      const stale = traceProvider(name,'stale-vpn');
      expect(stale.hops).toHaveLength(4);
      expect(stale.hops.at(-1)).toMatchObject({at:'PE-E', action:'drop', before:[490], next:null});
    }
  });
  it('uses the preceding stack at every operation and regenerates each study deterministically', () => {
    expect(PROVIDER_STUDIES.map(s => s.id)).toEqual(PROVIDER_IDS);
    for (const id of PROVIDER_IDS) {
      const paths = providerPair(id);
      expect(paths).toEqual(providerPair(id));
      for (const path of paths) for (const [i, hop] of path.hops.entries()) {
        expect(hop.before).toEqual(i === 0 ? [] : path.hops[i - 1]!.after);
        if (i) expect(path.hops[i - 1]!.next).toBe(hop.at);
        expect(hop.after.length).toBeLessThanOrEqual(2);
      }
    }
    expect(() => traceProvider('toString' as 'Amber')).toThrow();
    expect(() => traceProvider('Amber','bad' as 'normal')).toThrow();
  });
  it('requires the requested operation, the actual output and a justified explanation', () => {
    const {send, open, solve, grade} = session();
    expect(grade().score).toBe(0);
    solve();
    expect(grade().score).toBe(100);
    const version = solve(true);
    expect(grade().score).toBe(80);
    expect(grade().results.filter(t => !t.pass).map(t => t.task)).toEqual(['pop']);
    expect(send('provider save swap 0 104/240 0 ' + version).ok).toBe(true);
    expect(grade().score).toBe(65);
    expect(send('provider save binding 3 DROP 1 ' + open().report!.sha256).ok).toBe(true);
    expect(grade().score).toBe(50);
    expect(open().report!.answers).toHaveLength(6);
    solve();
    expect(grade().score).toBe(100);
  });
  it('rejects missing runs, mismatched identities, invalid outputs, stale saves and out-of-path steps', () => {
    const {send, solve, grade} = session();
    expect(send('provider run push','admin').ok).toBe(false);
    expect(send('provider run constructor').ok).toBe(false);
    expect(send('provider save push 0 104/240 1 -').ok).toBe(false);
    const version = solve();
    for (const bad of ['push 0 104/240/7 1', 'service 1 1048576 1', 'transit 2 DROP 0',
      'pop 4 IP 1', 'binding 3 DROP 8', 'swap 01 208/240 0', 'swap 1 208//240 0', 'push 0 104/240 -1']) {
      expect(send('provider save ' + bad + ' ' + version).ok, bad).toBe(false);
    }
    expect(send('provider save push 0 104/240 1 -').ok).toBe(false);
    expect(grade().score).toBe(100);
  });
  it('invalidates a report edited from the workstation and permits fresh evidence', () => {
    const {send, open, solve, grade} = session();
    solve();
    expect(send('echo altered > /reports/provider.json').ok).toBe(true);
    expect(open().report).toBeUndefined();
    expect(open().warning).toBeDefined();
    expect(grade().score).toBe(0);
    solve();
    expect(grade().score).toBe(100);
  });
  it('preserves both traces through journal replay, a topology round trip and regrading', () => {
    const {sim,open,solve} = session();
    solve();
    solve(true);
    const report = open().report!;
    for (const r of report.answers) expect(r.evidence).toEqual(providerPair(r.id).map(p => p.hops[r.step]));
    const replay = createReplay(sim.journal(), {traceCapacity:10000});
    expect(replay.advance(sim.position()).reached).toBe(true);
    expect(JSON.stringify(replay.sim.snapshot())).toBe(JSON.stringify(sim.snapshot()));
    expect(replay.sim.trace(0)).toEqual(sim.trace(0));
    const project = sim.exportTopology();
    const copy = createSimulation({seed:project.seed});
    copy.loadTopology(project);
    expect(evaluateLab(copy,lab).score).toBe(80);
    const loaded = copy.securityCommand({kind:'endpoint-command',device:'planning',principal:'designer',command:'provider open'});
    expect(JSON.parse(loaded.output!).report).toEqual(report);
  });
});
