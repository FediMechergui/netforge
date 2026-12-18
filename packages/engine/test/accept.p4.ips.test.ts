import { describe, expect, it } from 'vitest';
import type { ZoneState } from '../src/contracts/zones.js';
import { labDocumentOf } from '../src/contracts/lab-document.js';
import { SEC } from '../src/contracts/time.js';
import { signature } from '../src/core/sensor-policy.js';
import { parseLabDocument } from '../src/io/lab-schema.js';
import { RequestSensor } from '../src/protocols/request-sensor.js';
import { evaluateLab } from '../src/sim/lab-checks.js';
import { defIps as lab, ipsSolution } from '../src/sim/scenarios/def-ips.js';
import { createSimulation } from '../src/sim/simulation.js';

function world() {
  const topology = parseLabDocument(labDocumentOf(lab)).topology;
  const sim = createSimulation({seed: topology.seed});
  sim.loadTopology(topology);
  const edge = sim.device('edge')!;
  sim.runFor(edge.model.bootNs + SEC);
  sim.runToIdle();
  const cli = sim.cli.open(edge.id, 'console');
  sim.cli.exec(cli, 'enable');
  const view = () => edge.stateSnapshots().find(p => p.process === 'ipv4')!.state.zones as ZoneState;
  const configure = (...lines: string[]) => expect(sim.configure('edge', lines).lines.filter(l => !l.ok)).toEqual([]);
  const change = (...lines: string[]) => configure('zone-pair security PUBLISH', ...lines, 'exit');
  const solve = () => configure(...ipsSolution);
  const count = () => sim.device('stock')!.stateSnapshots().find(p => p.process === 'http-server')!.state.requests;
  const grade = () => evaluateLab(sim, lab);
  const visit = (path: string, tag?: string) => {
    sim.hostRequest('desk', {app: 'http.request', method: 'GET', url: 'http://10.7.2.20' + path,
      ...(tag ? {headers: [['X-Lab-Tag', tag]] as const} : {})});
    sim.runFor(SEC);
  };
  return {sim, edge, solve, view, grade, change, count, visit, exec: (line: string) => sim.cli.exec(cli, line)};
}

describe('SEC-06 HTTP training signatures', () => {
  it('refuses malformed filters and bounds rates and signature numbers', () => {
    const base = '1 alert method GET path /stock tag any';
    expect(signature(base.split(' '))).toMatchObject({seq: 1, path: '/stock'});
    for (const line of ['0 block method GET path / tag any', base + ' threshold 1 seconds 5',
      base + ' threshold 33 seconds 60', base + ' threshold 2 seconds 301', base + ' extra',
      base.replace('/stock', '/a/../b'), base.replace('any', 'x\r\ny'), base.replace('any', 'a'.repeat(33))]) {
      expect(signature(line.split(' '))).toBeUndefined();
    }
  });
  it('counts unique requests per client and server in a half-open time window', () => {
    const sensor = new RequestSensor();
    const pair = {name: 'pair', source: 'IN', destination: 'OUT', sensor: 'inline' as const,
      signatures: [signature('4 alert method GET path /stock tag any threshold 2 seconds 30'.split(' '))!]};
    const hit = (time: number, key: string, src = 'A', dst = 'B') => sensor.check(pair, {
      profile: 'P', seq: 1, application: 'web-read', method: 'GET', path: '/stock', host: 'stock', action: 'permit',
    }, '', time * SEC, src, dst, key);
    expect(hit(0, '1')).toBeUndefined();
    expect(hit(1, '1')).toBeUndefined();
    expect(hit(5, '2', 'C')).toBeUndefined();
    expect(hit(15, '3', 'A', 'D')).toBeUndefined();
    expect(hit(30, '4')).toBeUndefined();
    expect(hit(31, '5')).toMatchObject({action: 'alert', count: 2, seconds: 30});
    sensor.clear();
    expect(hit(32, '6')).toBeUndefined();
  });
  it('observes matching requests in monitor mode and stops only the target after tuning', () => {
    const {visit, count, view, exec, solve, sim} = world();
    visit('/imports', 'drill');
    expect(count()).toBe(1);
    expect(view().recent.find(e => e.sensor)?.sensor).toMatchObject({mode: 'monitor', action: 'alert', requested: 'block'});
    solve();
    visit('/imports', 'review');
    visit('/imports', 'routine');
    visit('/imports/help', 'drill');
    expect(count()).toBe(4);
    const start = sim.trace(0).next;
    visit('/imports', 'drill');
    expect(count()).toBe(4);
    const hit = sim.trace(start).events.find(e => e.kind === 'drop' && e.device === 'edge' && e.reason === 'zone-deny');
    expect(hit).toMatchObject({rule: {kind: 'zone', list: 'PUBLISH', key: 'Sensor', seq: 10}});
    expect(exec('show zone-pair security alerts').output).toMatch(/#20  alert \(inline\)[^]*#10  block \(inline\)/);
    expect(view().recent.at(-1)).toMatchObject({action: 'drop', logged: true, sensor: {seq: 10, action: 'block'}});
    expect(JSON.stringify(view().recent)).not.toContain('X-Lab-Tag');
  });
  it('grades the isolated service and evidence, not just the inline switch', () => {
    const {grade, solve, view, change, sim} = world();
    expect(grade().score).toBe(0);
    solve();
    const pos = sim.position();
    expect(grade().score).toBe(100);
    expect(sim.position()).toEqual(pos);
    expect(view().recent).toEqual([]);
    change('sensor signature 10 block method GET path /imports tag any');
    const wrong = grade();
    expect(wrong.score).toBe(65);
    expect(wrong.results.filter(r => !r.pass).map(r => r.task)).toEqual(['review', 'routine']);
    solve();
    change('sensor signature 10 alert method GET path /imports tag drill');
    expect(grade().score).toBe(70);
    expect(sim.configure('stock', ['service http off']).ok).toBe(true);
    expect(grade().score).toBe(15);
  });
  it('tracks a burst at the firewall, resets on edits and removes signatures by number', () => {
    const {change, view, visit, solve} = world();
    solve();
    change('sensor signature 5 alert method GET path /status tag any threshold 3 seconds 30');
    expect(view().pairs[0]?.signatures?.map(s => s.seq)).toEqual([5, 10, 20]);
    visit('/status');
    visit('/status');
    expect(view().recent.some(e => e.sensor)).toBe(false);
    visit('/status');
    expect(view().recent.find(e => e.sensor)?.sensor).toMatchObject({seq: 5, count: 3, seconds: 30});
    change('no sensor signature 5', 'no sensor mode');
    expect(view().pairs[0]?.sensor).toBeUndefined();
    expect(view().pairs[0]?.signatures?.map(s => s.seq)).toEqual([10, 20]);
    change('sensor mode inline', 'sensor signature 5 alert method GET path /status tag any threshold 3 seconds 30');
    visit('/status');
    expect(view().recent.filter(e => e.sensor).length).toBe(1);
  });
  it('saves tuned signatures and starts with fresh counters after a reload', () => {
    const {solve, sim, visit, edge, exec} = world();
    solve();
    visit('/imports', 'review');
    expect(exec('write memory').error).toBeUndefined();
    sim.runToIdle();
    const doc = sim.exportTopology();
    const copy = createSimulation({seed: doc.seed});
    copy.loadTopology(doc);
    copy.runFor(edge.model.bootNs + SEC);
    copy.runToIdle();
    const saved = copy.device('edge')!.stateSnapshots().find(p => p.process === 'ipv4')!.state.zones as ZoneState;
    expect(saved.recent).toEqual([]);
    expect(evaluateLab(copy, lab).score).toBe(100);
  });
});
