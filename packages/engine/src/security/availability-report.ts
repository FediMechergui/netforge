import {
  AVAILABILITY_CASES, AVAILABILITY_IDS, availabilityFrame, availabilityTrace,
  type AvailabilityAnswer, type AvailabilityId, type AvailabilityReport, type AvailabilityView,
} from '../core/availability.js';
import type { EndpointEvent } from '../contracts/security.js';
import { evidenceDigest } from './evidence.js';

export const availabilityPath = '/reports/availability.json';
type Result = { action: 'availability.open' | 'availability.run' | 'availability.save'; view: AvailabilityView; receipt: string; write?: string };
const runId = (id: AvailabilityId) => id + ' ' + evidenceDigest(JSON.stringify(availabilityTrace(id)));

/** The checked evidence must show the failure and the contrasting design at the same model second. */
function justified({id, outcome, reason, observed: a, compared: b}: AvailabilityAnswer): boolean {
  switch (id) {
    case 'stack': return outcome === 1 && reason === 2 && a.left === 'Offline' && a.right === 'Active' && a.path === 'lost' && b.path === 'b';
    case 'split': return outcome === 0 && reason === 1 && a.path === 'unsafe' && b.left === 'Isolated' && b.path === 'b';
    case 'forward': return outcome === 2 && reason === 0 && a.interconnect === 'helping' && a.path === 'lost' && b.path === 'a';
    case 'change': return outcome === 1 && reason === 2 && a.right === 'Help ended' && b.interconnect === 'helping';
    case 'expiry': return outcome === 0 && reason === 1 && a.right === 'Expired' && b.right === 'Adjacent';
  }
}

function answer(id: AvailabilityId, outcome: number, reason: number, second: number): AvailabilityAnswer {
  const study = AVAILABILITY_CASES.find(c => c.id === id);
  if (!study || !Number.isInteger(outcome) || !study.choices[outcome] || !Number.isInteger(reason) || !study.reasons[reason]) {
    throw new Error('Select a listed outcome and an explanation.');
  }
  return {id, outcome, reason, second, observed: availabilityFrame(id, false, second), compared: availabilityFrame(id, true, second)};
}

function build(answers: AvailabilityAnswer[], author: string, at: number): AvailabilityReport {
  const payload = {format: 'netforge.availability/1' as const, author, at, answers};
  return {...payload, sha256: evidenceDigest(JSON.stringify(payload))};
}

function receipt(report: AvailabilityReport): string {
  return ['availability', ...report.answers.filter(justified).map(a => a.id), report.sha256].join(' ');
}

function restore(content: string, actor: string, events: readonly EndpointEvent[]): AvailabilityReport | undefined {
  const last = [...events].reverse().find(e => e.target === availabilityPath && e.outcome === 'allowed'
    && ['availability.save', 'file.write', 'file.remove'].includes(e.action));
  if (last?.action !== 'availability.save' || last.actor !== actor || content.length > 8192) return;
  try {
    const raw = JSON.parse(content) as AvailabilityReport;
    if (!Array.isArray(raw.answers) || raw.answers.length > AVAILABILITY_IDS.length) return;
    const rebuilt = build(raw.answers.map(a => answer(a.id, a.outcome, a.reason, a.second)), actor, last.at);
    if (JSON.stringify(rebuilt) === content && last.reason === receipt(rebuilt)) return rebuilt;
  } catch { /* Only the last verified revision can be used. */ }
}

export function availabilityReport(content: string, actor: string, at: number, events: readonly EndpointEvent[], args: readonly string[]): Result {
  if (actor !== 'designer') throw new Error('Use the assigned designer account.');
  const report = restore(content, actor, events);
  const runs = new Set(events.filter(e => e.actor === actor && e.action === 'availability.run'
    && e.outcome === 'allowed' && e.target === availabilityPath).map(e => e.reason));
  const experiments = AVAILABILITY_IDS.filter(id => runs.has(runId(id)));
  const view: AvailabilityView = {experiments, ...(report && {report}),
    ...(content && !report ? {warning: 'The report was changed outside this tool. A new save will start a fresh report.'} : {})};
  const [verb, key, choice, why, second, prior] = args;
  if (verb === 'open' && args.length === 1) return {action: 'availability.open', view, receipt: 'availability'};
  const id = AVAILABILITY_IDS.find(k => k === key);
  if (!id) throw new Error('Select one of the five availability cases.');
  if (verb === 'run' && args.length === 2) {
    if (!experiments.includes(id)) experiments.push(id);
    return {action: 'availability.run', view, receipt: runId(id)};
  }
  if (verb !== 'save' || args.length !== 6 || ![choice, why, second].every(s => s && /^(0|[1-9][0-9]?)$/.test(s))) {
    throw new Error('Use availability save CASE OUTCOME REASON SECOND PRIOR-DIGEST or - for the first version.');
  }
  if (!experiments.includes(id)) throw new Error('Run this comparison before recording a decision.');
  if (prior !== (report?.sha256 ?? '-')) throw new Error('The saved decisions changed. Reload them before saving.');
  const revised = answer(id, Number(choice), Number(why), Number(second));
  const answers = AVAILABILITY_IDS.flatMap(k => k === id ? [revised] : report?.answers.filter(a => a.id === k) ?? []);
  const next = build(answers, actor, at);
  return {action: 'availability.save', view: {experiments, report: next}, receipt: receipt(next), write: JSON.stringify(next)};
}
