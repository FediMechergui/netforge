import {describe, expect, it} from 'vitest';
import {labDocumentOf} from '../src/contracts/lab-document.js';
import {OVERLAY_CASES, traceOverlay, validOverlayValue, type OverlayMode, type OverlayView} from '../src/core/overlay.js';
import {parseLabDocument} from '../src/io/lab-schema.js';
import {evaluateLab} from '../src/sim/lab-checks.js';
import {createReplay} from '../src/sim/replay.js';
import {encorFabric, encorOverlay} from '../src/sim/scenarios/encor-overlay.js';
import {createSimulation} from '../src/sim/simulation.js';
import {recordOverlay} from './fixtures/overlay.js';

function session(mode: OverlayMode) {
  const lab = mode === 'fabric' ? encorFabric : encorOverlay;
  const doc = parseLabDocument(labDocumentOf(lab));
  const sim = createSimulation({seed:doc.meta.seed});
  sim.loadTopology(doc.topology);
  sim.runToIdle();
  const send = (command: string, principal = 'designer') =>
    sim.securityCommand({kind:'endpoint-command', device:'planning', principal, command});
  const open = () => JSON.parse(send(mode + ' open').output!) as OverlayView;
  return {lab, sim, send, open, grade: () => evaluateLab(sim, lab), solve: (wrong = false) => recordOverlay(mode,a => sim.securityCommand(a), wrong)};
}

describe('Overlay and fabric forwarding', () => {
  it('changes the bridge domain without moving the VTEP and never falls back to a different tenant', () => {
    const left = traceOverlay({protocol:'EVPN'});
    const right = traceOverlay({protocol:'EVPN', network:'Press'});
    expect(left.destination).toBe(right.destination);
    expect(left.steps[1]?.packet).toMatchObject({vni:5101, to:'192.0.2.22', udp:4789});
    expect(right.steps[1]?.packet).toEqual({...left.steps[1]?.packet, vni:5202});
    expect(right.steps[3]?.value).toBe('Press');
    for (const network of ['Studio','Press'] as const) {
      const path = traceOverlay({protocol:'EVPN', network, missingSegment:true});
      expect(path.steps.at(-1)).toMatchObject({action:'decapsulate', value:'DROP'});
    }
  });
  it('can reach the old tunnel endpoint even after the host moves, then refresh only the outer destination', () => {
    const stale = traceOverlay({protocol:'LISP', moved:true, stale:true});
    const updated = traceOverlay({protocol:'LISP', moved:true});
    expect(stale.steps[0]?.from).toBe('ingress');
    expect(stale.steps[1]?.packet).toEqual({from:'192.0.2.11', to:'192.0.2.22', udp:4341, tunnel:'LISP', inner:'10.64.0.8'});
    expect(stale.steps.at(-1)).toMatchObject({action:'deliver', value:'DROP'});
    expect(updated.steps[0]?.from).toBe('directory');
    expect(updated.steps[1]?.packet).toEqual({...stale.steps[1]?.packet, to:'192.0.2.33'});
    expect(updated.steps.at(-1)?.value).toBe(stale.destination);
  });
  it('keeps registration, lookup and user traffic separate and accounts for a warm cache', () => {
    const empty = traceOverlay({protocol:'SD-Access', unregistered:true});
    expect(empty.steps.map(s => s.action)).toEqual(['register','resolve']);
    expect(empty.steps.map(s => s.value)).toEqual(['NONE','DROP']);
    const cached = traceOverlay({protocol:'SD-Access', unregistered:true, stale:true});
    expect(cached.steps[1]?.from).toBe('ingress');
    expect(cached.steps.at(-1)?.value).toBe(cached.destination);
    const path = traceOverlay({protocol:'SD-Access'});
    expect(path.steps[0]).toMatchObject({from:'egress',to:'directory',value:'192.0.2.22'});
    expect(path.steps[1]).toMatchObject({from:'directory',to:'ingress',value:'192.0.2.22'});
    expect(path.steps[2]?.packet).toMatchObject({udp:4789, vni:8100, sgt:14, to:'192.0.2.22'});
    expect(path.steps.filter(s => s.plane === 'Data').every(s => s.from !== 'directory' && s.to !== 'directory')).toBe(true);
  });
  it('stops at the first failed lookup before enforcing group policy', () => {
    for (const protocol of ['EVPN','LISP','SD-Access'] as const) {
      const trace = traceOverlay({protocol, routeDown:true, guest:true, missingSegment:true});
      expect(trace.steps.at(-1)).toMatchObject({action:'forward', value:'DROP'});
    }
    const editor = traceOverlay({protocol:'SD-Access'});
    const guest = traceOverlay({protocol:'SD-Access', guest:true});
    expect(guest.steps[3]?.packet).toEqual({...editor.steps[3]?.packet, sgt:27});
    expect(guest.steps.at(-1)).toMatchObject({action:'policy', value:'DROP'});
    expect(editor.steps.at(-2)).toMatchObject({action:'policy', value:'ALLOW'});
    expect(editor.steps.at(-1)?.action).toBe('deliver');
  });
  it('distinguishes an external route and a native next hop from the border locator', () => {
    const {nodes,steps} = traceOverlay({protocol:'SD-Access',external:true});
    expect(nodes.egress).toBe('Border');
    expect(steps[2]?.packet).toMatchObject({inner:'198.51.100.8', to:'192.0.2.44'});
    expect(steps.at(-1)).toMatchObject({action:'handoff', value:'203.0.113.1'});
    expect(steps.at(-1)?.packet).toBeUndefined();
  });
  it('keeps every pair deterministic, bounded and stops all forwarding at a discard', () => {
    for (const c of [...OVERLAY_CASES.overlay,...OVERLAY_CASES.fabric]) {
      expect(traceOverlay(c.before)).not.toEqual(traceOverlay(c.after));
      for (const input of [c.before, c.after]) {
        const path = traceOverlay(input);
        expect(path).toEqual(traceOverlay(input));
        expect(path.steps.length).toBeLessThanOrEqual(7);
        expect(path.steps.slice(0,-1).some(s => s.value === 'DROP')).toBe(false);
        for (const s of path.steps) expect(validOverlayValue(s.value.toUpperCase())).toBe(true);
      }
    }
    expect(() => traceOverlay({protocol:'constructor' as 'LISP'})).toThrow();
    expect(() => traceOverlay({protocol:'EVPN',network:'toString' as 'Press'})).toThrow();
  });
});

for (const mode of ['overlay','fabric'] as const) describe(mode + ' assessment', () => {
  it('grades the exact operation, field and explanation, including a plausible mistake', () => {
    const {solve, send, grade} = session(mode);
    expect(grade().score).toBe(0);
    solve();
    expect(grade().score).toBe(100);
    const version = solve(true);
    expect(grade().score).toBe(80);
    expect(grade().results.filter(r => !r.pass).map(r => r.task)).toEqual([mode === 'fabric' ? 'groups' : 'segment']);
    const wrongStep = mode === 'fabric' ? 'registration 1 192.0.2.22 0' : 'mapping 2 192.0.2.33 1';
    expect(send(mode + ' save ' + wrongStep + ' ' + version).ok).toBe(true);
    expect(grade().score).toBe(60);
    solve();
    expect(grade().score).toBe(100);
  });
  it('rejects foreign cases and files, unrecorded runs, stale saves, invalid fields and altered reports', () => {
    const {send, open, solve, grade} = session(mode);
    const first = mode === 'fabric' ? 'registration' : 'mapping';
    const action = mode + ' save ' + first + ' ';
    expect(send(mode + ' run ' + first, 'admin').ok).toBe(false);
    expect(send(mode === 'fabric' ? 'overlay open' : 'fabric open').ok).toBe(false);
    expect(send(mode + ' run ' + (mode === 'fabric' ? 'mapping' : 'registration')).ok).toBe(false);
    expect(send(action + '0 192.0.2.22 0 -').ok).toBe(false);
    const digest = solve();
    for (const bad of ['8 DROP 0','1 256.0.0.1 1','1 0.9.1 0','0 DROP 5','01 4789 0','1 9-9 0']) {
      expect(send(action + bad + ' ' + digest).ok).toBe(false);
    }
    expect(send(action + '0 192.0.2.22 0 -').ok).toBe(false);
    expect(grade().score).toBe(100);
    expect(send('echo altered > /reports/' + mode + '.json').ok).toBe(true);
    expect(open().warning).toBeDefined();
    expect(open().report).toBeUndefined();
    expect(grade().score).toBe(0);
    solve();
    expect(grade().score).toBe(100);
  });
  it('preserves exact evidence and grades through replay and a topology round trip', () => {
    const {lab,sim,open,solve} = session(mode);
    solve();
    solve(true);
    const report = open().report!;
    for (const [i,r] of report.answers.entries()) expect(r.evidence).toEqual(traceOverlay(OVERLAY_CASES[mode][i]!.after).steps[r.step]);
    const replay = createReplay(sim.journal(), {traceCapacity:10000});
    expect(replay.advance(sim.position()).reached).toBe(true);
    expect(JSON.stringify(replay.sim.snapshot())).toBe(JSON.stringify(sim.snapshot()));
    expect(replay.sim.trace(0)).toEqual(sim.trace(0));
    const project = sim.exportTopology();
    const copy = createSimulation({seed:project.seed});
    copy.loadTopology(project);
    expect(evaluateLab(copy,lab).score).toBe(80);
    const loaded = copy.securityCommand({kind:'endpoint-command',device:'planning',principal:'designer',command:mode + ' open'});
    expect(JSON.parse(loaded.output!).report).toEqual(report);
  });
});
