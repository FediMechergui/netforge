import { describe, expect, it } from 'vitest';
import { labDocumentOf } from '../src/contracts/lab-document.js';
import { SEC } from '../src/contracts/time.js';
import type { TraceEvent } from '../src/contracts/trace.js';
import { parseLabDocument } from '../src/io/lab-schema.js';
import { evaluateLab } from '../src/sim/lab-checks.js';
import { EVIDENCE_ACTIVITY, enarsiEvidence as lab } from '../src/sim/scenarios/enarsi-evidence.js';
import { createSimulation } from '../src/sim/simulation.js';

const lookup = 'show ip route 10.44.8.40';
const pair = 'debug platform condition ipv4 10.17.0.10 10.44.8.40';
const port = 'debug platform condition interface gi0/0 ingress';
const start = 'debug platform condition start', stop = 'debug platform condition stop';
const right = 'ip route 10.44.8.0 255.255.255.0 10.17.12.2';
const wrong = 'ip route 10.44.80.0 255.255.255.0 10.17.12.2';

function world() {
  const doc = parseLabDocument(labDocumentOf(lab));
  const sim = createSimulation({ seed: doc.meta.seed!, pduRegistryLimit: 0, traceCapacity: 0 });
  sim.loadTopology(doc.topology);
  for (const entry of doc.faults!) sim.injectFault(entry.at, entry.fault);
  sim.runFor(49 * SEC);
  const edge = sim.device('edge')!;
  const session = sim.cli.open(edge.id, 'console');
  const exec = (line: string) => sim.cli.exec(session, line);
  const command = (line: string) => {
    const response = exec(line);
    expect(response.error, line + ' ' + response.output).toBeUndefined();
    return response.output;
  };
  command('enable');
  expect(command(lookup)).toContain('10.44.8.0/24');
  sim.runFor(2 * SEC);
  expect(command(lookup)).toContain('No installed route');
  const run = (from: string, lines: readonly string[]) => {
    const sid = sim.cli.open(from.toLowerCase(), 'console');
    for (const line of lines) expect(sim.cli.exec(sid, line).error, line).toBeUndefined();
    sim.runToIdle();
    sim.cli.close(sid);
  };
  const ping = (ip = '10.44.8.40') => run('DESK', ['ping ' + ip]);
  const configure = (...lines: string[]) => expect(sim.configure('edge', lines).lines.filter(l => !l.ok)).toEqual([]);
  const begin = () => configure(...doc.solution!.EDGE!);
  const stage = (index: number) => run(EVIDENCE_ACTIVITY[index]!.from, EVIDENCE_ACTIVITY[index]!.lines);
  const grade = () => evaluateLab(sim, lab);
  const view = () => edge.diagnostics!.view()!;
  return { sim, doc, edge, command, exec, session, run, ping, view, configure, grade, begin, stage };
}

describe('ENT-12 conditional packet review', () => {
  it('requires a filter and validates its bounds, scope and lifecycle', () => {
    const { command, exec, view, ping, edge, sim } = world();
    for (const bad of [start, 'debug platform packet-trace packet 65 circular', 'debug platform packet-trace packet 0 circular',
      'debug platform condition ipv4 10.17.0.10 300.9.0.3', 'debug platform condition interface gi9/8 ingress'])
      expect(exec(bad).error, bad).toBeDefined();
    command('debug platform condition interface gi0/1 ingress');
    command(pair);
    command(start);
    expect(exec(port).error).toBeDefined();
    expect(exec('debug platform packet-trace packet 8 circular').error).toBeDefined();
    expect(exec('clear platform condition all').error).toBeDefined();
    ping();
    expect(view().paths).toHaveLength(0);
    command(stop);
    command(port);
    command(start);
    ping();
    command('undebug all');
    expect(view().active).toBe(false);
    expect(view().paths).toHaveLength(5);
    ping();
    expect(view().paths).toHaveLength(5);
    command('clear platform packet-trace statistics');
    expect(view().paths).toHaveLength(0);
    expect(view().condition.ingress).toBe('GigabitEthernet0/0');
    command('clear platform condition all');
    expect(edge.diagnostics!.view()).toBeUndefined();
    expect(sim.snapshot().devices.find(device => device.id === 'edge')?.diagnostics).toBeUndefined();
  });

  it('filters console output without suppressing the raw debug stream and does not merge independent visits', () => {
    const { sim, session, command, ping, view } = world();
    const events: TraceEvent[] = [];
    sim.onTrace(e => events.push(e));
    for (const line of [port, pair, start, 'debug ip packet']) command(line);
    ping('10.44.80.40');
    expect(view().paths).toHaveLength(0);
    expect(events.some(e => e.kind === 'debug' && e.event.device === 'edge' && e.event.category === 'ip packet' && e.event.message.includes('10.44.80.40'))).toBe(true);
    expect(events.some(e => e.kind === 'cliOutput' && e.session === session && e.text.includes('10.44.80.40'))).toBe(false);
    ping();
    expect(events.some(e => e.kind === 'cliOutput' && e.session === session && e.text.includes('10.44.8.40'))).toBe(true);
    const paths = view().paths;
    expect(new Set(paths.map(p => p.pdu)).size).toBe(5);
    for (const path of paths) {
      expect(sim.pdu(path.pdu)).toBeUndefined();
      expect(path.steps.map(s => s.stage)).toEqual(['receive', 'drop']);
      expect(path.steps.at(-1)?.reason).toBe('no-route');
    }
    command(stop);
    expect(command('show platform packet-trace packet 1')).toContain('no-route');
    expect(command('show platform conditions')).toContain('5/16 retained');
  });

  it('evicts whole paths in order, keeps immutable copies and rejects expired numbers', () => {
    const { command, exec, view, ping } = world();
    command('debug platform packet-trace packet 2 circular');
    command(pair);
    command(start);
    ping();
    const captured = view();
    expect(captured.evicted).toBe(3);
    expect(captured.paths.map(p => p.number)).toEqual([4, 5]);
    expect(exec('show platform packet-trace packet 1').error).toBeDefined();
    captured.paths[1]!.steps.length = 0;
    captured.condition.source = 'unrelated';
    expect(view().paths[1]!.steps).toHaveLength(2);
    expect(view().condition.source).toBe('10.17.0.10');
    command(stop);
    command('debug platform packet-trace packet 1 circular');
    expect(view().paths.map(p => p.number)).toEqual([5]);
  });

  it('follows an ACL decision instead of incorrectly reporting a successful forwarding action', () => {
    const { command, view, ping, configure } = world();
    configure(right, 'access-list 107 deny icmp any host 10.44.8.40', 'access-list 107 permit ip any any',
      'interface GigabitEthernet0/1', 'ip access-group 107 out', 'exit');
    command(pair);
    command(start);
    ping();
    const path = view().paths[0]!;
    expect(path.steps.map(s => s.stage)).toEqual(['receive', 'route', 'filter', 'drop']);
    expect(path.steps.at(-1)).toMatchObject({ reason: 'acl-deny', list: '107' });
    expect(path.steps.at(-1)?.sequence).toBeDefined();
  });

  it('limits show comparisons to matching read-only commands and retains up to eight baselines', () => {
    const { command, exec, view, configure } = world();
    expect(exec('diagnostic compare ' + lookup).error).toBeDefined();
    expect(exec('diagnostic baseline show running-config').error).toBeDefined();
    command('diagnostic baseline ' + lookup);
    expect(exec('diagnostic compare show ip route 10.44.8.41').error).toBeDefined();
    expect(command('diagnostic compare ' + lookup)).toContain('No changes.');
    configure(right);
    const diff = command('diagnostic compare ' + lookup);
    expect(diff).toContain('- No installed route');
    expect(diff).toContain('+ S    10.44.8.0/24');
    expect(view().comparisons[0]!.before.winner).toBeUndefined();
    expect(view().comparisons[0]!.after!.winner?.nextHop).toBe('10.17.12.2');
    command('diagnostic baseline show ip interface brief');
    configure('interface gi0/1', 'shutdown', 'exit');
    expect(command('diagnostic compare show ip interface brief')).toContain('GigabitEthernet0/1');
    for (let i = 1; i < 9; i++) command('diagnostic baseline show ip route 192.0.2.' + i);
    expect(view().comparisons).toHaveLength(8);
    expect(exec('diagnostic compare ' + lookup).error).toBeDefined();
  });

  it('clears captured state and debug subscriptions on reload', () => {
    const { sim, edge, session, ping, begin } = world();
    begin();
    ping();
    expect(edge.diagnostics!.view()!.active).toBe(true);
    edge.reload(sim.now);
    sim.runToIdle();
    expect(edge.diagnostics!.view()).toBeUndefined();
    const printed: string[] = [];
    sim.onTrace(e => { if (e.kind === 'cliOutput' && e.session === session) printed.push(e.text); });
    ping('10.44.80.40');
    expect(printed.join('')).not.toContain('10.44.80.40');
    expect(edge.running.render()).toContain(wrong);
  });
});

describe('ENARSI incident and replay evidence', () => {
  it('awards each investigation stage while keeping grading probes out of the captured evidence', () => {
    const { grade, begin, stage, view, configure, sim } = world();
    expect(grade().score).toBe(0);
    begin();
    expect(grade().score).toBe(15);
    expect(view().paths).toHaveLength(0);
    stage(0);
    expect(grade().score).toBe(35);
    stage(1);
    expect(grade().score).toBe(75);
    stage(2);
    expect(grade().score).toBe(75);
    stage(3);
    const before = view(), position = sim.position();
    expect(grade().score).toBe(100);
    expect(sim.position()).toEqual(position);
    expect(view()).toEqual(before);
    expect(before.paths.at(-1)!.steps.map(s => s.stage)).toEqual(['receive', 'route', 'transmit']);
    expect(before.paths.at(-1)!.steps.at(-1)?.ttl).toBe(127);
    configure(wrong);
    expect(grade().results.filter(r => !r.pass).map(r => r.task)).toEqual(['repair']);
  });
  it('withholds evidence credit for good connectivity with no investigation or only a broad trace', () => {
    const { configure, command, ping, grade } = world();
    command(port);
    command(start);
    ping();
    configure('no ' + wrong, right, 'do write memory');
    ping();
    command(stop);
    expect(grade().score).toBe(25);
  });
  it('rejects both a host-only workaround and a complete but unsaved route change', () => {
    const { configure, grade } = world();
    configure('no ' + wrong, 'ip route 10.44.8.40 255.255.255.255 10.17.12.2', 'do write memory');
    let repair = grade().results.find(r => r.task === 'repair')!;
    expect(repair.assertions[2]!.pass).toBe(true);
    expect(repair.assertions[3]!.pass).toBe(false);
    configure(right);
    repair = grade().results.find(r => r.task === 'repair')!;
    expect(repair.assertions.slice(2, 5).every(a => a.pass)).toBe(true);
    expect(repair.assertions[6]!.pass).toBe(false);
    expect(repair.pass).toBe(false);
  });
});
