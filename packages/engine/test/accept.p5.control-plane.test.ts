import {describe, expect, it} from 'vitest';
import type {ControlPlaneView} from '../src/contracts/process.js';
import type {VtyLoginRow} from '../src/contracts/tables.js';
import {SEC} from '../src/contracts/time.js';
import {labDocumentOf} from '../src/contracts/lab-document.js';
import {parseLabDocument} from '../src/io/lab-schema.js';
import type {LoginGuardView} from '../src/protocols/login-guard.js';
import {evaluateLab} from '../src/sim/lab-checks.js';
import {createReplay} from '../src/sim/replay.js';
import {createSimulation} from '../src/sim/simulation.js';
import {encorSecurity as lab, SECURITY_ACTIVITY} from '../src/sim/scenarios/encor-security.js';
import {ping} from './sim.harness.js';

function campus() {
  const doc = parseLabDocument(labDocumentOf(lab));
  const sim = createSimulation({seed: doc.meta.seed});
  sim.loadTopology(doc.topology);
  sim.runToIdle();
  const config = (commands: readonly string[], device = 'edge') => {
    const r = sim.configure(device, commands);
    expect(r.lines.filter(l => !l.ok)).toEqual([]);
  };
  const solve = () => {config(doc.solution!.EDGE!); sim.runToIdle();};
  const edge = () => sim.device('edge')!;
  const view = () => edge().processes.get('ipv4')!.stateSnapshot().state.controlPlane as ControlPlaneView;
  const guard = () => edge().processes.get('vty')!.stateSnapshot().state.loginGuard as LoginGuardView;
  const grade = () => evaluateLab(sim, lab);
  const logins = () => edge().tables.get<VtyLoginRow>('vty-logins')!.rows();
  const login = (from: string, answer: string) => {
    const terminal = sim.cli.open(from, 'console');
    const before = logins().at(-1)?.seq;
    sim.cli.exec(terminal, 'ssh -l manager 10.52.1.1');
    sim.runFor(SEC);
    if (logins().at(-1)?.seq === before) {
      sim.cli.exec(terminal, answer);
      sim.runFor(SEC);
    }
    return terminal;
  };
  const send = (line: string, id = 'guest') => {
    const session = sim.cli.open(id, 'console');
    expect(sim.cli.exec(session, line).error).toBeUndefined();
    sim.cli.close(session);
  };
  return {config, solve, sim, grade, login, logins, view, guard, send};
}

describe('Enterprise management security', () => {
  it('rejects impossible recovery and packet checks when a lab is imported', () => {
    const doc = labDocumentOf(lab);
    const check = (assertion: unknown) => parseLabDocument({
      ...doc, tasks: [{...doc.tasks[0], assertions: [assertion]}],
    });
    const quiet = {recoveryFrom: 'RESERVE', attempts: 2, window: 20, block: 20};
    const login = {kind: 'service', from: 'DESK', to: 'EDGE', service: 'ssh', expect: 'success',
      user: 'manager', password: 'Shift52', quiet};
    expect(() => check(login)).not.toThrow();
    expect(() => check({...login, quiet: {...quiet, recoveryFrom: 'DESK'}})).toThrow(/different recovery desk/);
    expect(() => check({...login, quiet: {...quiet, attempts: 7}})).toThrow(/quiet\.attempts: must be between 1 and 6/);
    expect(() => check({...login, quiet: {...quiet, block: 61}})).toThrow(/quiet\.block: must be between 1 and 60/);
    expect(() => check({...login, quiet: {...quiet, window: 0}})).toThrow(/quiet\.window: must be between 1 and 60/);
    const controlPlane = {className: 'STATUS', conform: 3, exceed: 7, dropped: 7};
    const expected = {flow: 'probe', receiver: 'EDGE', controlPlane};
    const traffic = {kind: 'traffic', runMs: 2300,
      flows: [{id: 'probe', from: 'GUEST', to: 'EDGE', dst: '10.52.2.1', dstPort: 17052, sizeBytes: 500, count: 10, pps: 20}]};
    expect(() => check({...traffic, expect: [expected]})).not.toThrow();
    for (const change of [{receiver: 'PORTAL'}, {maxLossPct: 0},
        {controlPlane: {...controlPlane, exceed: 6}}, {controlPlane: {...controlPlane, dropped: 11}}])
      expect(() => check({...traffic, expect: [{...expected, ...change}]})).toThrow(/control-plane decisions/);
  });
  it('keeps probes isolated and detects loss of the tail even when the final datagram never arrives', () => {
    const {sim, solve, grade, config, view, guard, logins} = campus();
    expect(grade().score).toBe(0);
    solve();
    expect(grade().score).toBe(100);
    expect(view().classes[0]?.matched).toBe(0);
    expect(guard().blocks).toBe(0);
    expect(logins()).toHaveLength(0);
    config(['interface gi0/1', 'service-policy input GUARD', 'exit']);
    const wrong = grade();
    expect(wrong.score).toBe(55);
    expect(wrong.results.filter(r => !r.pass).map(r => r.task)).toEqual(['limit', 'boundary']);
    expect(JSON.stringify(wrong)).toContain('lost 7 of 10');
    config(['interface gi0/1', 'no service-policy input GUARD', 'exit']);
    const project = sim.exportTopology();
    const restored = createSimulation({seed: project.seed});
    restored.loadTopology(project);
    restored.runToIdle();
    expect(evaluateLab(restored, lab).score).toBe(100);
  }, 35000);
  it('requires the correct burst, rate and scope, and rejects a permissive exception or a ping-only filter', () => {
    const {solve, config, grade} = campus();
    solve();
    const failed = () => grade().results.filter(r => !r.pass).map(r => r.task);
    config(['login quiet-mode access-class 10']);
    expect(failed()).toEqual(['quiet']);
    config(['login quiet-mode access-class 11', 'policy-map GUARD', 'class STATUS', 'police 8000 1500 conform-action transmit exceed-action transmit', 'exit', 'exit']);
    expect(failed()).toEqual(['limit']);
    config(['policy-map GUARD', 'class STATUS', 'police 8000 1500', 'exit', 'exit',
      'no access-list 115', 'access-list 115 permit udp any any']);
    expect(failed()).toEqual(['limit']);
    config(['no access-list 115', 'access-list 115 permit udp any any eq 17052',
      'no access-list 114', 'access-list 114 deny icmp any host 10.52.1.2', 'access-list 114 permit ip any any']);
    expect(failed()).toEqual(['boundary']);
  }, 35000);
  it('counts IP bytes once, shares a bucket between ports, and gives transit traffic its own path', () => {
    const {solve, config, sim, send, view} = campus();
    solve();
    send(SECURITY_ACTIVITY[0].lines[0]);
    send(SECURITY_ACTIVITY[0].lines[1]);
    sim.runFor(2 * SEC);
    const first = view();
    expect(first.classes[0]).toMatchObject({name:'STATUS', matched:10, bytes:5000, conform:3, exceed:7, dropped:7});
    const portal = sim.device('portal')!.tables.get<import('../src/contracts/tables.js').FlowRow>('flows')!.rows();
    expect(portal.some(r => r.received === 10 && r.ended)).toBe(true);
    config(['access-list 12 permit host 10.52.1.12']);
    expect(view().revision).toBe(first.revision);
    send('flow start 10.52.2.1 pps 20 size 500 port 17052 count 2');
    send('flow start 10.52.1.1 pps 20 size 500 port 17052 count 2', 'desk');
    sim.runFor(SEC);
    expect(view().classes[0]).toMatchObject({matched: 14, conform:6, exceed:8, dropped:8});
    config(['control-plane', 'no service-policy input GUARD', 'exit']);
    expect(view()).toBeUndefined();
    config(['control-plane', 'service-policy input GUARD', 'exit']);
    expect(view().classes[0]?.matched).toBe(0);
    expect(view().revision).not.toBe(first.revision);
  });
  it('counts IPv6 local delivery and exempts a locally originated self ping', () => {
    const {config, sim, view} = campus();
    config(['ipv6 unicast-routing', 'interface gi0/1', 'ipv6 address 2001:db8:52::1/64', 'exit']);
    config(['ipv6 address 2001:db8:52::2/64'], 'guest');
    sim.runFor(5 * SEC);
    ping(sim, 'guest', '2001:db8:52::1');
    config(['policy-map DEFAULT', 'class class-default', 'police 8000 1500', 'exit', 'exit',
      'control-plane', 'service-policy input DEFAULT', 'exit']);
    ping(sim, 'guest', '2001:db8:52::1');
    expect(view().classes[0]!.conform).toBeGreaterThan(0);
    expect(view().classes[0]!.bytes).toBeGreaterThan(40);
    const before = view().classes[0]!.matched;
    ping(sim, 'edge', '2001:db8:52::1');
    expect(view().classes[0]!.matched).toBe(before);
  });
  it('keeps existing sessions, enforces the recovery password and resumes ordinary SSH at the deadline', () => {
    const {solve, sim, login, logins, guard} = campus();
    solve();
    const existing = login('reserve', 'Shift52');
    login('desk', 'wrong');
    expect(guard()).toMatchObject({failures:1, quiet:false});
    login('desk', 'wrong');
    const deadline = logins().at(-1)!.at + 20 * SEC;
    expect(guard()).toMatchObject({quiet:true, blocks:1});
    login('desk', 'Shift52');
    expect(logins().at(-1)?.reason).toBe('login quiet mode');
    login('reserve', 'wrong');
    expect(logins().at(-1)?.reason).toBe('RADIUS rejected the login');
    expect(sim.cli.sessions().some(s => s.device === 'edge' && s.via === 'vty')).toBe(true);
    // With no frame at the deadline, two positions share a trace cursor but have different guard state.
    const checkReplay = () => {
      const replay = createReplay(sim.journal(), {traceCapacity: 10000});
      expect(replay.advance(sim.position()).reached).toBe(true);
      expect(sim.trace(0).dropped).toBe(0);
      expect(JSON.stringify(replay.sim.trace(0))).toBe(JSON.stringify(sim.trace(0)));
      expect(JSON.stringify(replay.sim.snapshot())).toBe(JSON.stringify(sim.snapshot()));
    };
    sim.runFor(deadline - sim.now - 1);
    expect(guard()).toMatchObject({quiet: true, remaining: 1});
    checkReplay();
    sim.runFor(1);
    expect(guard()).toMatchObject({quiet: false, remaining: 0});
    checkReplay();
    login('desk', 'Shift52');
    expect(logins().at(-1)?.result).toBe('success');
    sim.cli.exec(existing, 'exit');
    checkReplay();
  }, 20000);
  it('ignores outages and source refusals, and requires both access lists during quiet mode', () => {
    const {solve, sim, login, logins, guard, config} = campus();
    solve();
    login('guest', 'Shift52');
    expect(logins().at(-1)).toMatchObject({result: 'refused', reason: 'access-class 10'});
    sim.setPower('auth', false);
    login('desk', 'Shift52');
    sim.runFor(4 * SEC);
    expect(logins().at(-1)?.reason).toBe('RADIUS unavailable');
    expect(guard()).toMatchObject({quiet: false, failures: 0, blocks: 0});
    sim.setPower('auth', true);
    sim.runToIdle();
    config(['no access-list 11']);
    login('desk', 'wrong');
    login('desk', 'wrong');
    login('reserve', 'Shift52');
    expect(logins().at(-1)?.reason).toBe('login quiet mode');
    config(['access-list 11 permit host 10.52.1.11', 'access-list 11 permit host 10.52.2.10']);
    login('guest', 'Shift52');
    expect(logins().at(-1)?.reason).toBe('access-class 10');
    login('reserve', 'Shift52');
    expect(logins().at(-1)?.result).toBe('success');
    expect(guard()).toMatchObject({quiet: true, refused: 1, blocks: 1});
  });
  it('ages out failures, leaves quiet mode when disabled and removes a server without asking for its key', () => {
    const {solve, sim, login, guard, config} = campus();
    solve();
    login('desk', 'wrong');
    sim.runFor(20 * SEC);
    login('desk', 'wrong');
    expect(guard()).toMatchObject({failures: 1, quiet: false});
    login('desk', 'wrong');
    expect(guard().quiet).toBe(true);
    config(['no login block-for', 'no login quiet-mode access-class', 'no radius-server host 10.52.1.2']);
    expect(guard()).toBeUndefined();
    expect(sim.device('edge')!.processes.get('vty')!.stateSnapshot().state.aaa).toMatchObject({servers: []});
    expect(sim.configure('edge', ['login block-for']).ok).toBe(false);
  });
  it('refuses a missing map, a queued policy and a removal for the wrong attachment', () => {
    const {solve, config, sim, view} = campus();
    solve();
    config(['policy-map BAD', 'class STATUS', 'bandwidth 64', 'exit', 'exit']);
    for (const cmd of ['service-policy input ABSENT', 'service-policy input BAD', 'no service-policy input OTHER']) {
      expect(sim.configure('edge', ['control-plane', cmd, 'exit']).ok).toBe(false);
      expect(view().policy).toBe('GUARD');
    }
  });
});
