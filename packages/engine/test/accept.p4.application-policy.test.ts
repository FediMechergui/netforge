import { describe, expect, it } from 'vitest';
import { labDocumentOf } from '../src/contracts/lab-document.js';
import { SEC } from '../src/contracts/time.js';
import type { WebProfile, ZoneState } from '../src/contracts/zones.js';
import { decideWeb, parseWebRule } from '../src/core/web-policy.js';
import { parseLabDocument } from '../src/io/lab-schema.js';
import { createPduFactory } from '../src/pdu/factory.js';
import { inspectRequest } from '../src/protocols/web-inspection.js';
import { evaluateLab } from '../src/sim/lab-checks.js';
import { applicationSolution, defApplicationPolicy as lab } from '../src/sim/scenarios/def-application-policy.js';
import { createSimulation } from '../src/sim/simulation.js';

const name = 'STAFF-WEB';
const profile: WebProfile = {
  name,
  rules: applicationSolution.filter(s => s.startsWith('rule ')).map(s => parseWebRule(s.split(' ').slice(1))!),
};
const target = '10.0.2.20', host = 'Host: ' + target;
const url = 'http://' + target;
const request = (method: string, path: string, headers = host) => decideWeb(profile, method, path, headers);

function world() {
  const topology = parseLabDocument(labDocumentOf(lab)).topology;
  const sim = createSimulation({seed: topology.seed});
  sim.loadTopology(topology);
  const edge = sim.device('edge')!;
  sim.runFor(edge.model.bootNs + SEC);
  sim.runToIdle();
  const session = sim.cli.open(edge.id, 'console');
  const desk = sim.cli.open('desk', 'console');
  const exec = (line: string) => sim.cli.exec(session, line);
  exec('enable');
  const command = (line: string) => {
    const response = exec(line);
    expect(response.error, line + ' ' + response.output).toBeUndefined();
    return response.output;
  };
  const configure = (...lines: string[]) => expect(sim.configure(edge.id, lines).lines.filter(l => !l.ok)).toEqual([]);
  const solve = () => configure(...applicationSolution);
  const view = () => edge.stateSnapshots().find(p => p.process === 'ipv4')!.state.zones as ZoneState;
  const grade = () => evaluateLab(sim, lab);
  const server = () => sim.device('web')!.stateSnapshots().find(p => p.process === 'http-server')!.state;
  const rest = (path: string, plain = true) => {
    const line = 'rest GET ' + url + path + (plain ? ' -H "Accept: text/plain"' : '');
    expect(sim.cli.exec(desk, line).error).toBeUndefined();
    sim.runFor(2 * SEC);
  };
  return {sim, edge, exec, command, configure, solve, grade, view, server, rest};
}

describe('Cleartext application identification', () => {
  it('distinguishes method and management media on the same resource', () => {
    expect(request('GET', '/catalog')).toMatchObject({action: 'permit', application: 'web-read', seq: 20});
    expect(request('HEAD', '/catalog')).toMatchObject({action: 'permit', application: 'web-read', seq: 20});
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      expect(request(method, '/catalog')).toMatchObject({action: 'deny', application: 'web-change', seq: 30});
    }
    expect(request('GET', '/catalog', host + '\naCCept: application/yang-data+json')).toMatchObject({application: 'restconf', seq: 40});
    expect(request('PUT', '/restconf/data')).toMatchObject({application: 'restconf', seq: 40});
    expect(request('GET', '/restconference').application).toBe('web-read');
  });

  it('matches complete segments and canonical hosts, never retaining the query or headers', () => {
    expect(request('GET', '/catalog/drafts/april')).toMatchObject({seq: 10, action: 'deny'});
    expect(request('GET', '/catalog/draftsmanship').seq).toBe(20);
    expect(request('GET', '/catalogue').seq).toBe('implicit');
    expect(request('GET', '/catalog', 'Host: 10.0.2.30').seq).toBe('implicit');
    const event = request('GET', '/catalog/today?q=hidden-query', host + ':80\nX-Fixture: private-header');
    expect(event).toMatchObject({host: target, seq: 20, path: '/catalog/today'});
    expect(JSON.stringify(event)).not.toMatch(/hidden-query|private-header/);
    const rule = parseWebRule('2 permit application web-read host Books.Example path /Titles'.split(' '))!;
    expect(decideWeb({name, rules: [rule]}, 'GET', '/Titles/1', 'host: BOOKS.example').seq).toBe(2);
    expect(decideWeb({name, rules: [rule]}, 'GET', '/titles', 'host: books.example').seq).toBe('implicit');
  });

  it('rejects malformed or unsupported targets and incomplete messages even with a broad permission', () => {
    const allow: WebProfile = {name, rules: [parseWebRule('1 permit application any host any path any'.split(' '))!]};
    for (const [path, headers] of [['/catalog/../staff',host],['/a%2fb',host],['/a//b',host],['/catalog',''],['/catalog',host + '\n' + host]] as const) {
      expect(decideWeb(allow, 'GET', path, headers)).toMatchObject({application: 'unknown', action: 'deny'});
    }
    const factory = createPduFactory();
    const inspect = (text: string) => inspectRequest(factory.build([
      {proto: 'ipv4', fields: {src: '10.0.1.10', dst: target, protocol: 6, ttl: 64}},
      {proto: 'tcp', fields: {srcPort: 30000, dstPort: 8080, flags: 'PA'}},
      {proto: 'payload', fields: {data: new TextEncoder().encode(text)}},
    ], {origin: 'desk', born: 0}), name, allow);
    const complete = 'GET /catalog HTTP/1.1\r\n' + host + '\r\n\r\n';
    expect(inspect(complete)?.action).toBe('permit');
    for (const text of ['unknown', complete.slice(0, -2), complete + complete, 'z'.repeat(8200)]) {
      expect(inspect(text)).toMatchObject({application: 'unknown', action: 'deny'});
    }
  });
});

describe('SEC-06 simulated application policy', () => {
  it('grades both servers, catches shadowing and keeps grading requests out of live history', () => {
    const {sim, solve, command, configure, grade, view, server} = world();
    expect(grade().score).toBe(0);
    solve();
    sim.runToIdle();
    const before = sim.position();
    expect(grade().score).toBe(100);
    expect(sim.position()).toEqual(before);
    expect(view().recent).toEqual([]);
    expect(server().requests).toBe(0);
    configure('application-policy STAFF-WEB', 'no rule 10', 'rule 25 deny application any host 10.0.2.20 path /catalog/drafts', 'exit');
    const wrong = grade();
    expect(wrong.score).toBe(80);
    expect(wrong.results.filter(r => !r.pass).map(r => r.task)).toEqual(['drafts']);
    expect(command('show application-policy')).toMatch(/rule 20[^]*rule 25[^]*rule 30/);
  });

  it('uses the real console client, records the origin count and identifies the exact deny rule on the trace', () => {
    const {sim, solve, view, server, command, rest} = world();
    solve();
    rest('/catalog/today');
    expect(server().requests).toBe(1);
    expect(command('show application-policy decisions')).toContain('STAFF-WEB #20  permit web-read');
    const start = sim.trace(0).next;
    rest('/catalog/drafts');
    expect(server().requests).toBe(1);
    expect(view().recent.at(-1)).toMatchObject({action: 'drop', logged: true, application: {seq: 10, path: '/catalog/drafts'}});
    const event = sim.trace(start).events.find(e => e.kind === 'drop' && e.device === 'edge' && e.reason === 'zone-deny');
    expect(event).toMatchObject({rule: {kind: 'zone', seq: 10, list: 'OUTBOUND', key: 'STAFF-WEB'}});
  });

  it('grades a fresh request when earlier blocked segments are still being retried', () => {
    const {sim, solve, rest, grade, view} = world();
    solve();
    rest('/catalog/drafts');
    const before = sim.position();
    const events = view().recent;
    expect(events.some(e => e.segment && e.application?.seq === 10)).toBe(true);
    expect(grade().score).toBe(100);
    expect(sim.position()).toEqual(before);
    expect(view().recent).toEqual(events);
  });

  it('does not mistake the console management client for the browser', () => {
    const {sim, solve, rest, view, server} = world();
    solve();
    sim.hostRequest('desk', {app: 'http.get', url: url + '/catalog'});
    sim.runFor(2 * SEC);
    expect(server().requests).toBe(1);
    rest('/catalog', false);
    expect(server().requests).toBe(1);
    expect(view().recent.at(-1)?.application).toMatchObject({application: 'restconf', seq: 40, action: 'deny'});
  });

  it('evaluates sequences numerically, replaces by number and rejects broader host permissions', () => {
    const {configure, solve, grade, view} = world();
    solve();
    configure('application-policy STAFF-WEB', 'rule 20 permit application web-read host any path /catalog', 'exit');
    const rules = view().profiles![0]!.rules;
    expect(rules.map(r => r.seq)).toEqual([10, 20, 30, 40]);
    expect(grade().results.filter(r => !r.pass).map(r => r.task)).toEqual(['scope']);
    configure('application-policy STAFF-WEB', 'rule 2 deny application any host any path any', 'exit');
    expect(view().profiles![0]!.rules[0]?.seq).toBe(2);
    expect(grade().results.find(r => r.task === 'read')?.pass).toBe(false);
  });

  it('requires an operational origin and preserves the original inspection policy on detach', () => {
    const {configure, solve, grade, sim, view, exec, command} = world();
    solve();
    command('configure terminal');
    expect(exec('no application-policy STAFF-WEB').error).toBeDefined();
    command('application-policy STAFF-WEB');
    expect(exec('rule 5 permit application any host any path invalid').error).toBeDefined();
    command('exit');
    command('zone-pair security OUTBOUND');
    expect(exec('service-policy type application UNKNOWN').error).toBeDefined();
    command('end');
    expect(sim.configure('web', ['service http off'])).toMatchObject({ok: true, applied: 1});
    expect(grade().results.filter(r => r.pass).map(r => r.task)).toEqual(['profile']);
    configure('zone-pair security OUTBOUND', 'no service-policy type application STAFF-WEB', 'exit', 'no application-policy STAFF-WEB');
    expect(view().pairs).toEqual([{name: 'OUTBOUND', source: 'STAFF', destination: 'SERVICES', policy: 'VISITS'}]);
    expect(view().profiles).toBeUndefined();
  });

  it('round trips the policy and excludes temporary decisions from exported configuration', () => {
    const {sim, edge, solve, command, rest} = world();
    solve();
    rest('/catalog/today');
    command('write memory');
    sim.runToIdle();
    const saved = sim.exportTopology();
    const copy = createSimulation({seed: saved.seed});
    copy.loadTopology(saved);
    copy.runFor(edge.model.bootNs + SEC);
    copy.runToIdle();
    const zones = copy.device('edge')!.stateSnapshots().find(p => p.process === 'ipv4')!.state.zones as ZoneState;
    expect(zones.recent).toEqual([]);
    expect(zones.profiles?.[0]?.rules).toEqual(profile.rules);
    expect(evaluateLab(copy, lab).score).toBe(100);
  });
});
