import {PROVIDER_IDS, PROVIDER_STUDIES, providerOutput, providerPair,
  type ProviderAnswer, type ProviderId, type ProviderReport, type ProviderView} from '../core/provider.js';
import type {EndpointEvent} from '../contracts/security.js';
import {evidenceDigest} from './evidence.js';

export const providerPath = '/reports/provider.json';
type Result = {action: 'provider.open' | 'provider.run' | 'provider.save'; view: ProviderView; receipt: string; write?: string};
const runId = (id: ProviderId) => id + ' ' + evidenceDigest(JSON.stringify(providerPair(id)));

function justified({id, output, reason, evidence: [a, b]}: ProviderAnswer): boolean {
  if (output !== providerOutput(a)) return false;
  switch (id) {
    case 'push': return reason === 1 && a.action === 'push' && b.action === 'push' && a.after[1] !== b.after[1];
    case 'swap': return reason === 0 && a.at === 'P1' && a.action === 'swap' && a.after[0] !== b.after[0];
    case 'pop': return reason === 2 && a.at === 'P2' && a.action === 'pop-tunnel' && b.action === 'swap';
    case 'service': return reason === 1 && a.action === 'deliver' && a.next === 'Teal' && b.next === 'Amber';
    case 'transit': return reason === 0 && a.action === 'drop' && a.at === 'P1' && b.action === 'swap';
    case 'binding': return reason === 2 && a.action === 'drop' && a.at === 'PE-E' && b.action === 'deliver';
  }
}

function answer(id: ProviderId, step: number, output: string, reason: number): ProviderAnswer {
  const study = PROVIDER_STUDIES.find(c => c.id === id);
  if (!study || !Number.isInteger(reason) || !study.reasons[reason]) throw new Error('Select a listed explanation.');
  const [left, right] = providerPair(id);
  const a = left.hops[step], b = right.hops[step];
  if (!Number.isInteger(step) || !a || !b) throw new Error('Choose an operation that both traces reached.');
  if (typeof output !== 'string' || !/^(IP|DROP|[1-9]\d{0,6}(\/[1-9]\d{0,6})?)$/.test(output)
      || output.split('/').some(s => Number(s) > 1048575)) throw new Error('Enter IP, DROP or one or two labels, top first.');
  return {id, step, output, reason, evidence: [a, b]};
}

function build(answers: ProviderAnswer[], author: string, at: number): ProviderReport {
  const payload = {format: 'netforge.provider/1' as const, author, at, answers};
  return {...payload, sha256: evidenceDigest(JSON.stringify(payload))};
}
const receipt = (r: ProviderReport) => ['provider', ...r.answers.filter(justified).map(a => a.id), r.sha256].join(' ');

function restore(content: string, actor: string, events: readonly EndpointEvent[]): ProviderReport | undefined {
  const last = [...events].reverse().find(e => e.target === providerPath && e.outcome === 'allowed'
    && ['provider.save', 'file.write', 'file.remove'].includes(e.action));
  if (last?.action !== 'provider.save' || last.actor !== actor || content.length > 16384) return;
  try {
    const {answers} = JSON.parse(content) as ProviderReport;
    if (!Array.isArray(answers) || !answers.length || answers.length > PROVIDER_IDS.length ||
        new Set(answers.map(a => a.id)).size !== answers.length) return;
    const rebuilt = build(answers.map(a => answer(a.id, a.step, a.output, a.reason)), actor, last.at);
    if (content === JSON.stringify(rebuilt) && last.reason === receipt(rebuilt)) return rebuilt;
  } catch { /* Invalid or out-of-date evidence is never treated as a saved decision. */ }
}

export function providerReport(content: string, actor: string, at: number, events: readonly EndpointEvent[], args: readonly string[]): Result {
  if (actor !== 'designer') throw new Error('Use the assigned designer account.');
  const report = restore(content, actor, events);
  const recorded = new Set(events.filter(e => e.actor === actor && e.action === 'provider.run'
    && e.outcome === 'allowed' && e.target === providerPath).map(e => e.reason));
  const runs = PROVIDER_IDS.filter(id => recorded.has(runId(id)));
  const view: ProviderView = {runs, ...(report && {report}), ...(content && !report &&
    {warning: 'The file no longer matches a saved report. Saving starts a new report.'})};
  const [verb, key, step, output, reason, revision] = args;
  if (verb === 'open' && args.length === 1) return {action: 'provider.open', receipt: 'provider', view};
  const id = PROVIDER_IDS.find(i => i === key);
  if (!id) throw new Error('Select a provider case.');
  if (verb === 'run' && args.length === 2) {
    if (!runs.includes(id)) runs.push(id);
    return {action: 'provider.run', receipt: runId(id), view};
  }
  if (verb !== 'save' || args.length !== 6 || !output || !/^[0-9]$/.test(step ?? '') || !/^[0-9]$/.test(reason ?? ''))
    throw new Error('Use provider save CASE STEP OUTPUT REASON PRIOR-DIGEST or - for a new report.');
  if (!runs.includes(id)) throw new Error('Run this pair of traces first.');
  if (revision !== (report?.sha256 ?? '-')) throw new Error('The saved report changed. Reload it before continuing.');
  const revised = answer(id, Number(step), output, Number(reason));
  const next = build(PROVIDER_IDS.flatMap(k => k === id ? [revised] : report?.answers.filter(a => a.id === k) ?? []), actor, at);
  return {action: 'provider.save', receipt: receipt(next), write: JSON.stringify(next), view: {runs, report: next}};
}
