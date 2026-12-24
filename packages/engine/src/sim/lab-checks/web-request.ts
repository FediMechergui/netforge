import type { LabAssertion, LabTrafficTrial } from '../../contracts/scenario.js';
import type { Simulation } from '../../contracts/simulation.js';
import type { ZoneState } from '../../contracts/zones.js';
import { SEC } from '../../contracts/time.js';
import { canonicalJson, deviceNamed, fail, noDevice, pingAddressOf, type Check, type CloneEntry, type CloneHost } from './core.js';

type Assertion = Extract<LabAssertion, {kind: 'webRequest'}>;
type Response = {phase: string; status?: number; body?: string};

/** Compare a fresh client transaction with both the firewall evidence and the origin's counter. */
export function checkWebRequest(sim: Simulation, host: CloneHost, a: Assertion): Check {
  const trial: LabTrafficTrial | undefined = a.workload ? {
    workload: a.workload, from: a.from, server: a.server, path: a.path, outcome: 'unverified',
    ...(a.sensor?.tag && { tag: a.sensor.tag }),
  } : undefined;
  const report = (check: Check): Check => trial ? { ...check, trial: { ...trial } } : check;
  for (const name of [a.from, a.firewall, a.server]) if (!deviceNamed(sim, name)) return report(noDevice(name));
  if (!/^\/[A-Za-z0-9._~/-]{0,255}$/.test(a.path)) return report(fail('Use a simple HTTP request path.'));
  return host.run([], 0, canonicalJson(a), entry => report(inspectRequest(a, entry, trial)), {isolated: true});
}

function inspectRequest(a: Assertion, entry: CloneEntry, trial?: LabTrafficTrial): Check {
  if (!entry.clone) return fail(entry.error ?? 'Unable to copy this topology for an HTTP request.');
  const clone = entry.clone;
  const source = deviceNamed(clone, a.from)!, origin = deviceNamed(clone, a.server)!, firewall = deviceNamed(clone, a.firewall)!;
  const src = pingAddressOf(source, 4), dst = pingAddressOf(origin, 4);
  if (!src || !dst) return fail('Both endpoints need an IPv4 address.');
  const server = () => origin.stateSnapshots().find(p => p.process === 'http-server')?.state;
  const before = server();
  if (before?.enabled !== true || typeof before.requests !== 'number') return fail('Enable the simulated HTTP service on ' + a.server + '.');
  if (!source.stateSnapshots().some(p => p.process === 'http-client')) return fail('The chosen workstation has no HTTP client.');
  const start = clone.now;
  const headers: [string, string][] = [];
  if (a.yang) headers.push(['Accept', 'application/yang-data+json']);
  if (a.sensor?.tag) {
    if (!/^[A-Za-z0-9_-]{1,32}$/.test(a.sensor.tag)) return fail('Use a short training label.');
    headers.push(['X-Lab-Tag', a.sensor.tag]);
  }
  const ticket = clone.hostRequest(source.id, {
    app: 'http.request', method: a.method, url: 'http://' + dst + a.path,
    ...(headers.length ? {headers} : {}),
  });
  const run = clone.runFor(6 * SEC, {maxEvents: 100_000});
  if (run.stopped === 'maxEvents') return fail('HTTP check exceeded its event limit.');
  const state = firewall.stateSnapshots().find(p => p.process === 'ipv4')?.state.zones as ZoneState | undefined;
  // A learner can be waiting on a refused page during grading. Retransmissions on
  // that older session are evidence for their attempt, never for this new probe.
  const event = state?.recent.find(e => e.segment !== undefined && e.segment.opened > start && e.src === src && e.dst === dst
    && e.application?.path === a.path && e.application.host === dst && e.application.method === a.method);
  const calls = source.stateSnapshots().find(p => p.process === 'http-client')?.state.requests as Record<string, Response> | undefined;
  const response = calls?.[ticket.requestId];
  const requests = server()?.requests;
  const served = requests === before.requests + 1 && response?.phase === 'done' && response.status === 200
    && (a.responseContains === undefined || response.body?.includes(a.responseContains) === true);
  if (trial) {
    // A policy mismatch can still deliver a request. A disconnected server cannot prove a block.
    if (served) trial.outcome = 'served';
    else if (requests === before.requests + 1) trial.outcome = 'reached';
    else if (requests === before.requests && response && response.status === undefined
      && event?.action === 'drop' && event.logged) trial.outcome = 'blocked';
  }
  const decision = event?.application;
  const label = a.method + ' ' + dst + a.path;
  if (!event || !decision) return fail('No new application decision for ' + label + ' at ' + a.firewall + '. Check the zone pair and web service.');
  if (a.sensor) {
    if (state?.pairs.find(p => p.name === event.pair)?.sensor !== 'inline') {
      return fail('Enable inline inspection on ' + event.pair + ' to test the tuned rules.');
    }
    const rule = event.sensor;
    if (a.sensor.decision === 'clear' ? !!rule
      : !rule || !event.logged || rule.seq !== a.sensor.sequence || rule.action !== a.sensor.decision || rule.mode !== 'inline') {
      return fail(label + (rule ? ' matched signature #' + rule.seq + ' (' + rule.action + ' in ' + rule.mode + ' mode).' : ' needs a matching inline signature.'));
    }
  }
  const block = a.sensor?.decision === 'block';
  if (decision.profile !== a.profile || decision.seq !== a.sequence || decision.application !== a.application
    || decision.action !== (block ? 'permit' : a.expect) || event.action !== (a.expect === 'deny' ? 'drop' : 'inspect')) {
    return fail(label + ' matched ' + decision.profile + ' #' + decision.seq + ' (' + decision.application + ', ' + decision.action + ').');
  }
  if (!response || typeof requests !== 'number') return fail('No client or server evidence for ' + label + '.');
  if (a.expect === 'permit') {
    if (!served) {
      return fail(label + ' needs a complete HTTP 200 response with the approved page.');
    }
  } else if (requests !== before.requests || response.status !== undefined || !event.logged) {
    return fail(label + ' must be logged and blocked at ' + a.firewall + ' before it reaches ' + a.server + '.');
  }
  if (event.sensor) return {pass: true, detail: label + ' matched signature #' + event.sensor.seq + ' (' + event.sensor.action + ').'};
  return {pass: true, detail: label + ' matched ' + decision.profile + ' #' + decision.seq + ' (' + decision.application + ', ' + decision.action + ').'};
}
