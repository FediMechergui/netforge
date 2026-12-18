import {OVERLAY_CASES, traceOverlay, validOverlayValue, type OverlayAction, type OverlayAnswer, type OverlayCase,
  type OverlayMode, type OverlayReport, type OverlayView} from '../core/overlay.js';
import type {EndpointEvent} from '../contracts/security.js';
import {evidenceDigest} from './evidence.js';

export const overlayPath = (mode: OverlayMode) => '/reports/' + mode + '.json';
type Result = {action: string; view: OverlayView; receipt: string; write?: string};
const runId = (c: OverlayCase) => c.id + ' ' + evidenceDigest(JSON.stringify([traceOverlay(c.before),traceOverlay(c.after)]));

// A matching number at a different stage is insufficient, for example a cached RLOC vs registration.
const criteria = new Map<string, [OverlayAction, number]>([
  ['mapping',['resolve',1]], ['segment',['encapsulate',2]], ['isolation',['decapsulate',0]],
  ['mobility',['resolve',1]], ['underlay',['forward',2]], ['registration',['register',0]],
  ['transport',['encapsulate',2]], ['groups',['policy',1]], ['border',['handoff',0]], ['outage',['resolve',2]],
]);
function justified({id, output, reason, evidence}: OverlayAnswer) {
  const key = criteria.get(id);
  return key && evidence.action === key[0] && reason === key[1] && output === evidence.value.toUpperCase();
}

function answer(mode: OverlayMode, id: string, step: number, output: string, reason: number): OverlayAnswer {
  const c = OVERLAY_CASES[mode].find(s => s.id === id);
  if (!c || !Number.isInteger(reason) || !c.reasons[reason]) throw new Error('Select an explanation for this case.');
  const evidence = traceOverlay(c.after).steps[step];
  if (!Number.isInteger(step) || !evidence) throw new Error('Select a step in the changed path.');
  if (typeof output !== 'string' || !validOverlayValue(output)) throw new Error('Enter a number, address or result from the trace.');
  return {id, step, output, reason, evidence};
}

function build(mode: OverlayMode, answers: OverlayAnswer[], author: string, at: number): OverlayReport {
  const payload = {format: 'netforge.overlay/1' as const, mode, author, at, answers};
  return {...payload, sha256: evidenceDigest(JSON.stringify(payload))};
}
const receipt = (r: OverlayReport) => [r.mode, ...r.answers.filter(justified).map(a => a.id), r.sha256].join(' ');

function restore(mode: OverlayMode, content: string, actor: string, events: readonly EndpointEvent[]) {
  const last = [...events].reverse().find(e => e.target === overlayPath(mode) && e.outcome === 'allowed'
    && [mode + '.save', 'file.write', 'file.remove'].includes(e.action));
  if (last?.action !== mode + '.save' || last.actor !== actor || content.length > 16384) return;
  try {
    const {answers} = JSON.parse(content) as OverlayReport;
    if (!Array.isArray(answers) || !answers.length || answers.length > OVERLAY_CASES[mode].length ||
        new Set(answers.map(a => a.id)).size !== answers.length) return;
    const rebuilt = build(mode, answers.map(a => answer(mode, a.id, a.step, a.output, a.reason)), actor, last.at);
    if (content === JSON.stringify(rebuilt) && last.reason === receipt(rebuilt)) return rebuilt;
  } catch { /* Only a matching saved decision can be restored. */ }
}

export function overlayReport(mode: OverlayMode) {
  const studies = OVERLAY_CASES[mode];
  return (content: string, actor: string, at: number, events: readonly EndpointEvent[], args: readonly string[]): Result => {
    if (actor !== 'designer') throw new Error('Use the assigned designer account.');
    const report = restore(mode, content, actor, events);
    const recorded = new Set(events.filter(e => e.actor === actor && e.action === mode + '.run'
      && e.outcome === 'allowed' && e.target === overlayPath(mode)).map(e => e.reason));
    const runs = studies.filter(c => recorded.has(runId(c))).map(c => c.id);
    const view: OverlayView = {runs, ...(report && {report}), ...(content && !report &&
      {warning: 'The file no longer matches a saved report. Saving starts a new report.'})};
    const [verb, key, step, output, reason, revision] = args;
    if (verb === 'open' && args.length === 1) return {action:mode + '.open', receipt:mode, view};
    const c = studies.find(s => s.id === key);
    if (!c) throw new Error('Select a case from this lab.');
    if (verb === 'run' && args.length === 2) {
      if (!runs.includes(c.id)) runs.push(c.id);
      return {action:mode + '.run', receipt:runId(c), view};
    }
    if (verb !== 'save' || args.length !== 6 || !output || !/^[0-9]$/.test(step ?? '') || !/^[0-9]$/.test(reason ?? ''))
      throw new Error('Use ' + mode + ' save CASE STEP OUTPUT REASON PRIOR-DIGEST or - for a new report.');
    if (!runs.includes(c.id)) throw new Error('Run the change before saving evidence.');
    if (revision !== (report?.sha256 ?? '-')) throw new Error('The report changed. Reload it before continuing.');
    const revised = answer(mode, c.id, Number(step), output, Number(reason));
    const next = build(mode, studies.flatMap(k => k.id === c.id ? [revised] : report?.answers.filter(a => a.id === k.id) ?? []), actor, at);
    return {action:mode + '.save', receipt:receipt(next), write:JSON.stringify(next), view:{runs, report:next}};
  };
}
