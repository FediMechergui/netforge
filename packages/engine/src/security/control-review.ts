import type { ControlReport, ControlReviewView, ControlStudy, ControlTrial } from '../contracts/control-review.js';
import type { EndpointEvent } from '../contracts/security.js';
import { evidenceDigest } from './evidence.js';
import { reviewCases, type ReviewCase } from './retest-cases.js';

export const observationPath = '/records/observations.json';
export const reportPath = '/report/retest.json';

/** Only signed-off, built-in studies have a model. Imported data never supplies rules or code. */
export function controlStudy(item: ReviewCase): ControlStudy {
  const { id, title, mandate, unit, choices, controls, capacity } = item;
  return {
    id, title, mandate, unit, choices: { ...choices },
    ...(capacity === undefined ? {} : { capacity }),
    controls: Object.entries(controls).map(([id, label]) => ({ id, label })),
    observations: item.samples.map(([id, time, detail, offered]) => ({ id, time, detail, offered })),
  };
}

function lookup(original: string): ReviewCase {
  const item = reviewCases.find(record => JSON.stringify(controlStudy(record)) === original);
  if (!item) throw new Error('The supplied observations differ from the original exercise. Restore the source before continuing.');
  return item;
}

/** Fixed batches share the same service window. A rejected unit frees capacity for later work. */
export function measure(item: ReviewCase, selection: readonly string[]): ControlTrial {
  const enabled = new Set(selection);
  const controls = Object.keys(item.controls).filter(id => enabled.has(id));
  if (controls.length !== selection.length) throw new Error('Use distinct controls from the current study.');
  function play(ids: readonly string[]) {
    let remaining = item.capacity ?? Number.MAX_SAFE_INTEGER;
    return item.samples.map(([id, , , offered, limits]) => {
      const recovery = item.recovery?.[id];
      let delivered = recovery && !ids.includes(recovery) ? 0 : offered;
      let cause = delivered < offered ? 'Unavailable channel' : recovery ? item.controls[recovery]! : '';
      for (const key of ids) {
        const limit = limits[key];
        if (limit !== undefined && limit < delivered) {
          delivered = limit;
          cause = item.controls[key]!;
        }
      }
      if (remaining < delivered) {
        delivered = remaining;
        cause = 'Shared capacity exhausted';
      }
      remaining -= delivered;
      return { id, delivered, cause };
    });
  }
  const base = play([]);
  const rows = play(controls).map(({ id, delivered, cause }, index) => {
    const before = base[index]!.delivered;
    return { id, before, after: delivered, cause: cause || (delivered > before ? 'Capacity recovered' : '') };
  });
  return { controls, rows };
}

function buildReport(item: ReviewCase, reviewer: string, at: number, trial: ControlTrial, classifications: string[], rationale: string): ControlReport {
  if (classifications.length !== item.samples.length || classifications.some(value => typeof value !== 'string' || !Object.hasOwn(item.choices, value))) {
    throw new Error('Choose an original finding for every record.');
  }
  if (typeof rationale !== 'string' || rationale.trim().length < 24 || rationale.length > 350 || /[\x00-\x1f]/.test(rationale)) {
    throw new Error('Give a reason in 24 to 350 printable characters.');
  }
  const source = controlStudy(item);
  const payload = {
    format: 'netforge.control-review/1' as const, study: item.id, source, sourceSha256: evidenceDigest(JSON.stringify(source)),
    reviewer, at, classifications, trial, rationale: rationale.trim(),
  };
  return { ...payload, sha256: evidenceDigest(JSON.stringify(payload)) };
}

/** A saved report must match the issued receipt, original exercise and a fresh calculation. */
function restore(item: ReviewCase, content: string, actor: string, last?: EndpointEvent): ControlReport | undefined {
  if (!last || content.length > 8192 || last.action !== 'assess.save') return undefined;
  try {
    const raw = JSON.parse(content) as ControlReport;
    const report = buildReport(item, actor, last.at, measure(item, raw.trial.controls), raw.classifications, raw.rationale);
    if (JSON.stringify(report) === content && last.reason.endsWith(' ' + report.sha256)) return report;
  } catch { /* Reopen the original observations with a repair message. */ }
  return undefined;
}

function receipt(item: ReviewCase, report: ControlReport): string {
  const { trial, classifications, rationale } = report;
  const labels = item.samples.every((row, index) => row[5] === classifications[index]);
  const limits = item.samples.every((row, index) => trial.rows[index]!.after <= row[6]);
  const service = item.samples.every((row, index) => trial.rows[index]!.after >= row[6]);
  const citations = new Set(rationale.toUpperCase().match(/\b[A-Z]\d+\b/g));
  const cited = (changed: boolean) => trial.rows.some(row => citations.has(row.id) &&
    (changed ? row.before !== row.after : row.before === row.after && row.after > 0));
  return [item.id, labels && 'findings', limits && 'limits', service && 'service',
    cited(true) && cited(false) && 'handoff', report.sha256].filter(Boolean).join(' ');
}

export interface ReviewResult {
  action: 'assess.open' | 'assess.test' | 'assess.save';
  receipt: string;
  data: ControlReviewView | ControlTrial | ControlReport;
  write?: string;
}

export function controlReview(original: string, saved: string, actor: string, at: number, events: readonly EndpointEvent[], args: readonly string[]): ReviewResult {
  const item = lookup(original);
  const study = controlStudy(item);
  const own = events.filter(e => e.actor === actor && e.outcome === 'allowed');
  const version = [...events].reverse().find(e => e.target === reportPath && e.outcome === 'allowed' && (e.action === 'assess.save' || e.action === 'file.write' || e.action === 'file.remove'));
  const report = restore(item, saved, actor, version);
  const [verb, keys, codes, reason, prior] = args;
  if (verb === 'open' && args.length === 1) {
    const warning = saved && !report ? 'The saved report could not be verified. Run a new retest to replace it.' : undefined;
    return { action: 'assess.open', receipt: item.id, data: { study, baseline: measure(item, []), ...(report && { report }), ...(warning && { warning }) } };
  }
  if (!own.some(e => e.action === 'assess.open' && e.reason === item.id)) throw new Error('Open the study first with assess open.');
  if (!keys) throw new Error('Select one or more controls for the retest.');
  const trial = measure(item, keys.split(','));
  const fingerprint = item.id + ' ' + evidenceDigest(JSON.stringify(trial));
  if (verb === 'test' && args.length === 2) return { action: 'assess.test', receipt: fingerprint, data: trial };
  if (verb !== 'save' || !codes || !reason || args.length !== 5) throw new Error('Use assess save CONTROLS FINDINGS "REASON" PRIOR-DIGEST or - for a new report.');
  if ((report?.sha256 ?? '-') !== prior) throw new Error('The report has changed. Reopen it before replacing it.');
  if (own.filter(e => e.action === 'assess.test').at(-1)?.reason !== fingerprint) throw new Error('Run the retest again with the selected controls before saving.');
  const data = buildReport(item, actor, at, trial, codes.split(','), reason);
  return { action: 'assess.save', receipt: receipt(item, data), data, write: JSON.stringify(data) };
}
