import { describe, expect, it } from 'vitest';
import { SEC } from '../src/contracts/time.js';
import { labDocumentOf } from '../src/contracts/lab-document.js';
import type { VtyLoginRow } from '../src/contracts/tables.js';
import { parseLabDocument } from '../src/io/lab-schema.js';
import { radiusSummary } from '../src/pdu/codecs/radius.js';
import type { AaaView } from '../src/protocols/aaa.js';
import { evaluateLab } from '../src/sim/lab-checks.js';
import { defAaa as lab } from '../src/sim/scenarios/def-aaa.js';
import { createSimulation } from '../src/sim/simulation.js';

function world() {
  const doc = parseLabDocument(labDocumentOf(lab));
  const sim = createSimulation({seed: doc.meta.seed});
  sim.loadTopology(doc.topology);
  sim.runToIdle();
  const configure = (id: string, commands: readonly string[]) => {
    const result = sim.configure(id, commands);
    expect(result.lines.filter(l => !l.ok)).toEqual([]);
  };
  function solve() {
    for (const [id, lines] of Object.entries(lab.solution!)) configure(id.toLowerCase(), lines);
    sim.runToIdle();
  }
  const console = sim.cli.open('desk', 'console');
  const type = (line: string, seconds = 1) => {
    const cursor = sim.trace(0).next;
    sim.cli.exec(console, line);
    sim.runFor(seconds * SEC, {maxEvents: 20000});
    return sim.trace(cursor).events.flatMap(e => e.kind === 'cliOutput' && e.session === console ? [e.text] : []).join('');
  };
  const login = (user = 'observer', password = 'Read41', seconds = 1) => {
    type('ssh -l ' + user + ' 10.41.1.1');
    type(password, seconds);
  };
  const rows = () => sim.device('edge')!.tables.get<VtyLoginRow>('vty-logins')!.rows();
  const state = (id = 'edge') => sim.device(id)!.processes.get('vty')!.stateSnapshot().state.aaa as AaaView;
  const grade = () => evaluateLab(sim, lab);
  return {sim, solve, configure, type, login, rows, state, grade};
}

describe('SEC-04 RADIUS over simulated UDP', () => {
  it('assesses an imported lab with real directory replies, outage and paired accounting, without modifying the live state', () => {
    const {grade, state, solve, configure} = world();
    expect(grade().score).toBe(0);
    solve();
    expect(grade().score).toBe(100);
    expect(state('auth').history).toEqual([]);
    configure('edge', ['no aaa accounting exec default start-stop group radius']);
    expect(grade().results.filter(t => !t.pass).map(t => t.task)).toEqual(['audit']);
    configure('edge', ['aaa accounting exec default start-stop group radius', 'aaa authentication login default group radius']);
    expect(grade().results.filter(t => !t.pass).map(t => t.task)).toEqual(['outage']);
    configure('edge', ['aaa authentication login default local']);
    expect(grade().score).toBe(0);
  });
  it('uses the central role instead of local privilege and refuses abbreviated escalation', () => {
    const {sim, solve, type, login, rows, state} = world();
    solve();
    login();
    expect(rows()[0]).toMatchObject({result: 'success', user: 'observer', source: 'radius', role: 'operator'});
    expect(sim.cli.sessions().find(s => s.via === 'vty')?.privilege).toBe(1);
    expect(type('en')).toContain('AAA authorization denied');
    expect(type('show aaa servers')).toContain('radius then local');
    type('exit');
    expect(state('auth').history.map(h => h.operation)).toEqual(['Access', 'Start', 'Stop']);
    expect(state('auth').history.slice(1).every(r => r.session === rows()[0]!.sessionId)).toBe(true);
    expect(state().pending).toBe(0);
    expect(JSON.stringify(state())).not.toMatch(/Campus41|Read41|Local41/);
    login('lead', 'Lead41');
    expect(sim.cli.sessions().find(s => s.via === 'vty')?.privilege).toBe(15);
    type('exit');
  });
  it('ends the method list on rejection, even for a valid matching local secret', () => {
    const {solve, login, rows, state} = world();
    solve();
    login('observer', 'Local41', 4);
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({source: 'radius', result: 'failed', reason: 'RADIUS rejected the login'});
    expect(state('auth').history.map(r => r.result)).toEqual(['reject']);
    expect(state().history.some(r => r.peer === 'fallback')).toBe(false);
  });
  it('discards a bad authenticator, waits for the deadline, then uses only the configured local fallback', () => {
    const {sim, solve, login, configure, type, rows, state} = world();
    solve();
    configure('auth', ['radius-server client 10.41.2.1 key OtherLab']);
    login('recovery', 'Rescue41');
    expect(rows()).toHaveLength(0);
    expect(state('auth').discarded).toBe(1);
    expect(state().pending).toBe(1);
    sim.runFor(2 * SEC);
    expect(rows()[0]).toMatchObject({result: 'success', role: 'admin', source: 'fallback'});
    type('exit');
    sim.runFor(4 * SEC);
    expect(state().history.filter(r => r.result === 'undelivered')).toHaveLength(2);
    expect(state().pending).toBe(0);
  });
  it('tries a second host in order without using the local account when the second server answers', () => {
    const {solve, login, configure, type, rows, state} = world();
    solve();
    configure('edge', ['no radius-server host 10.41.2.2 key Campus41', 'radius-server host 10.41.2.3 key Silent41',
      'radius-server host 10.41.2.2 key Campus41']);
    login('observer', 'Read41', 4);
    expect(rows()[0]).toMatchObject({result: 'success', role: 'operator', source: 'radius'});
    expect(state().history.slice(0, 2).map(r => [r.peer, r.result])).toEqual([['10.41.2.3', 'timeout'], ['10.41.2.2', 'operator']]);
    type('exit', 4);
    expect(state().pending).toBe(0);
  });
  it('rearms a per-line idle timer and records exactly one Stop at expiry', () => {
    const {sim, solve, login, configure, type, state} = world();
    solve();
    configure('edge', ['line vty 0 4', 'exec-timeout 0 5', 'exit']);
    login('lead', 'Lead41', 3);
    type('show users', 3);
    expect(sim.cli.sessions().some(s => s.via === 'vty')).toBe(true);
    sim.runFor(4 * SEC);
    expect(sim.cli.sessions().some(s => s.via === 'vty')).toBe(false);
    expect(state('auth').history.filter(h => h.operation === 'Stop')).toHaveLength(1);
    expect(state().history.some(r => r.result === 'idle timeout')).toBe(true);
  });
  it('records the actual six wire messages and round trips keys and methods through project text', () => {
    const {sim, solve, type, login} = world();
    solve();
    const cursor = sim.trace(0).next;
    login();
    type('exit');
    const messages = sim.trace(cursor).events.flatMap(e => {
      if (e.kind !== 'pduCreated' || e.process !== 'udp') return [];
      const packet = sim.pdu(e.pdu.id);
      const udp = packet?.layer('udp');
      if (!packet || !udp) return [];
      const meta = radiusSummary(packet.bytes.slice(udp.offset + 8, udp.offset + udp.length));
      return meta ? [meta.name] : [];
    });
    expect(messages).toEqual(['Access-Request', 'Access-Accept', 'Accounting-Request', 'Accounting-Response',
      'Accounting-Request', 'Accounting-Response']);
    const saved = sim.exportTopology();
    expect(JSON.stringify(saved)).not.toContain('Campus41');
    const copy = createSimulation({seed: saved.seed});
    copy.loadTopology(saved);
    copy.runToIdle();
    expect(evaluateLab(copy, lab).score).toBe(100);
  });
});
