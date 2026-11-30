/** Control-plane convergence in an isolated fault clone (P3c S8, RC14). */
import type { LabAssertion } from '../../contracts/scenario.js';
import type { Simulation } from '../../contracts/simulation.js';
import { MS } from '../../contracts/time.js';
import { CONVERGENCE_QUIET_MS } from '../../contracts/timeline.js';
import type { TraceEvent } from '../../contracts/trace.js';
import { measureConvergence } from '../../timeline/convergence.js';
import { canonicalJson, fail, resolveFaults, type Check, type CloneHost } from './core.js';

export const LAB_CONVERGENCE_MAX_MS = 300_000;
export const LAB_CONVERGENCE_MAX_EVENTS = 200_000;
type Assertion = Extract<LabAssertion, { kind: 'convergence' }>;
const bound = (value: number) => Number.isFinite(value) && value >= 0 && value <= LAB_CONVERGENCE_MAX_MS;

export function checkConvergence(sim: Simulation, host: CloneHost, a: Assertion, maxEvents = LAB_CONVERGENCE_MAX_EVENTS): Check {
  const windowMs = a.windowMs ?? 120_000;
  if (!Object.prototype.hasOwnProperty.call(CONVERGENCE_QUIET_MS, a.protocol)) return fail('Choose a known convergence protocol.');
  if (!bound(a.withinMs) || !bound(a.atLeastMs ?? 0) || !bound(windowMs) || windowMs <= 0) return fail('Convergence bounds must be between 0 and 300000 ms, with a positive observation window.');
  if ((a.atLeastMs ?? 0) > a.withinMs) return fail('The convergence minimum cannot exceed its maximum.');
  if (a.only !== undefined && (a.protocol !== 'routing' || (a.only !== 'ospf' && a.only !== 'eigrp'))) return fail('A routing process can only narrow a routing convergence check.');
  if (windowMs < CONVERGENCE_QUIET_MS[a.protocol]) return fail('The convergence window must contain a full quiet period.');
  const faults = resolveFaults(sim, [a.fault]);
  if (!faults.ok) return fail(faults.detail);
  return host.run(faults.faults, 0, canonicalJson(a), (entry) => {
    const clone = entry.clone;
    if (clone === undefined) return fail(entry.error ?? 'This world could not be copied for a convergence check.');
    const from = clone.now, events: TraceEvent[] = [];
    let overflow = false;
    const stop = clone.onTrace((event) => {
      if (events.length >= LAB_CONVERGENCE_MAX_EVENTS) overflow = true;
      else events.push(event);
    });
    try {
      const run = clone.runFor(windowMs * MS, { maxEvents });
      if (run.stopped === 'maxEvents' || overflow) return fail('The convergence observation reached its event limit; shorten the window or reduce traffic.');
      const result = measureConvergence(events, { protocol: a.protocol, from, to: clone.now, ...(a.only === undefined ? {} : { only: a.only }) });
      const last = result.last === undefined ? '' : ` Last change: ${clone.device(result.last.device)?.spec.name ?? result.last.device}, ${result.last.subject}.`;
      if (result.durationNs === null) return fail(`${a.protocol} did not complete a quiet period within ${windowMs} ms.${last}`);
      const ms = result.durationNs / MS;
      const detail = `${a.protocol} settled in ${ms.toFixed(3)} ms after ${result.changes} changes.${last}`;
      if (ms > a.withinMs) return fail(`${detail} Expected at most ${a.withinMs} ms.`);
      if (ms < (a.atLeastMs ?? 0)) return fail(`${detail} Expected at least ${a.atLeastMs} ms.`);
      return { pass: true, detail };
    } finally { stop(); }
  }, { isolated: true });
}
