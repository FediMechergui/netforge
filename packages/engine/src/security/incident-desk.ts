import type { EndpointIncident, IncidentReview } from '../contracts/security.js';
import { evidenceDigest } from './evidence.js';
import { canReview, incidentId, reviewSchema } from './incident-schema.js';
import { matchesLog, parseLogFilters, searchObservations, type LogHit } from './log-search.js';

export const deskHelp = [
  'siem desk LOG [PAGE]',
  'siem detect LOG signature source=TYPE [field=value ...]',
  'siem detect LOG window host|account|peer COUNT SECONDS source=TYPE [field=value ...]',
  'siem open LOG CASE ID,ID',
  'siem review LOG CASE VERSION investigating|escalated|resolved|benign low|medium|high FINDING ID,ID "Reason for decision"',
  'siem inspect LOG CASE VERSION',
  'siem report LOG CASE VERSION',
].join('\n');

function integer(text: string | undefined, min: number, max: number): number {
  if (!text || !/^[1-9]\d{0,5}$/.test(text) || +text < min || +text > max) throw new Error('Use a whole number from ' + min + ' to ' + max + '.');
  return Number(text);
}

/** Passive replay. Each qualifying record produces one alert with the preceding supporting records. */
export function detect(hits: readonly LogHit[], args: readonly string[]) {
  const [kind, group, count, span] = args;
  if (kind !== 'signature' && kind !== 'window') throw new Error('Choose signature or window.');
  const by = kind === 'window' ? group : 'host';
  if (by !== 'host' && by !== 'account' && by !== 'peer') throw new Error('Group the window by host, account or peer.');
  const threshold = kind === 'window' ? integer(count, 2, 256) : 1;
  const seconds = kind === 'window' ? integer(span, 1, 86400) : 0;
  const filters = parseLogFilters(args.slice(kind === 'window' ? 4 : 1));
  if (!filters.source || !['identity', 'process', 'dns', 'flow', 'arp', 'dhcp', 'web'].includes(filters.source)
    || filters.id || filters.from || filters.until || filters.request) throw new Error('Require a known source. Record IDs, requests and absolute time bounds cannot be detection criteria.');
  const rule = { kind, by, threshold, seconds, filters: Object.fromEntries(Object.entries(filters).sort(([a], [b]) => a < b ? -1 : 1)) };
  const queues = new Map<string, LogHit[]>();
  const alerts: string[] = [];
  const evidence = new Set<string>();
  for (const hit of hits) {
    const key = hit[by];
    if (!key || !matchesLog(hit, filters)) continue;
    const queue = queues.get(key) ?? [];
    queues.set(key, queue);
    const cutoff = Date.parse(hit.time) - seconds * 1000;
    while (queue.length && Date.parse(queue[0]!.time) < cutoff) queue.shift();
    queue.push(hit);
    if (queue.length >= threshold) {
      alerts.push(hit.id);
      for (const row of queue) evidence.add(row.id);
    }
  }
  return { rule, alerts, evidence: hits.filter(hit => evidence.has(hit.id)).map(hit => hit.id), total: hits.length };
}

export function detectorReceipt(log: string, sha256: string, result: ReturnType<typeof detect>): string {
  return result.alerts.length + ' alerts | ' + evidenceDigest(JSON.stringify({ log, sha256, ...result }));
}

export function reviewReceipt(sha256: string, review: IncidentReview): string {
  const { state, confidence, finding, ids } = review;
  return [state, confidence, finding, evidenceDigest(JSON.stringify({ sha256, ids }))].join(' | ');
}

interface DeskResult { data: unknown; target: string; receipt: string; update?: EndpointIncident }

/** Input has already passed the caller's file permissions. Revalidate evidence on every operation. */
export function incidentDesk(action: 'desk' | 'detect' | 'open' | 'review' | 'inspect' | 'report', log: string, original: string,
  args: readonly string[], owner: string, at: number, incidents: readonly EndpointIncident[]): DeskResult {
  const hits = searchObservations(original, []);
  const sha256 = evidenceDigest(original);
  const mine = incidents.filter(item => item.owner === owner && item.log === log);
  if (action === 'desk') {
    const pages = Math.max(1, Math.ceil(hits.length / 12));
    if (args.length > 1) throw new Error('Use siem desk LOG [PAGE].');
    const page = integer(args[0] ?? '1', 1, pages);
    const counts: Record<string, number> = {};
    for (const hit of hits) counts[hit.source] = (counts[hit.source] ?? 0) + 1;
    const cases = mine.map(item => {
      const { state, finding, confidence, ids, note } = item.history.at(-1)!;
      return { id: item.id, version: item.history.length, state, finding, confidence, ids, note, stale: item.sha256 !== sha256 };
    });
    return { data: { sha256, page, pages, total: hits.length, counts, cases, hits: hits.slice((page - 1) * 12, page * 12) }, target: log, receipt: sha256 };
  }
  if (action === 'detect') {
    const result = detect(hits, args);
    return { data: result, target: log, receipt: detectorReceipt(log, sha256, result) };
  }
  const id = args[0];
  if (!id || !incidentId.safeParse(id).success) throw new Error('Choose a case ID using 1–32 letters, numbers, dots, dashes or underscores.');
  const existing = mine.find(item => item.id === id);
  if (action === 'open') {
    if (args.length !== 2) throw new Error('Use siem open LOG CASE ID,ID.');
    if (incidents.length >= 24) throw new Error('This workstation already has 24 cases.');
    if (incidents.some(item => item.owner === owner && item.id === id)) throw new Error('This case ID is already assigned to you.');
  } else {
    if (!existing) throw new Error('Choose a case from your queue for this source.');
    if (existing.sha256 !== sha256) throw new Error('Source changed. Restore the original evidence before continuing.');
    if (String(existing.history.length) !== args[1]) throw new Error('Case changed. Reload your queue before continuing.');
    if (action === 'report' || action === 'inspect') {
      if (args.length !== 2) throw new Error('Specify a case and the current revision number.');
      const last = existing.history.at(-1)!;
      if (action === 'report' && (last.state === 'open' || last.state === 'investigating')) throw new Error('Record a disposition before exporting the report.');
      const ids = new Set(hits.map(hit => hit.id));
      if (existing.history.some(row => row.ids.some(id => !ids.has(id)))) throw new Error('The case refers to missing evidence.');
      const packet = { format: 'netforge.incident/1', incident: existing, records: hits.filter(hit => last.ids.includes(hit.id)) };
      const reportSha256 = evidenceDigest(JSON.stringify(packet));
      return { data: { ...packet, reportSha256 }, target: id, receipt: reviewReceipt(sha256, last) + ' | ' + reportSha256 };
    }
    if (args.length !== 7) throw new Error('Specify case, version, state, confidence, finding, IDs and a quoted reason.');
    if (existing.history.length >= 16) throw new Error('This case has reached its 16 revision limit.');
  }
  const selected = args[action === 'open' ? 1 : 5]!.split(',');
  const ids = hits.filter(hit => selected.includes(hit.id)).map(hit => hit.id);
  if (!ids.length || ids.length > 16 || ids.length !== selected.length) throw new Error('Select 1–16 different IDs from the original source.');
  const parsed = reviewSchema.safeParse(action === 'open'
    ? { at, state: 'open', confidence: 'low', finding: 'pending', ids, note: 'Opened for triage.' }
    : { at, state: args[2], confidence: args[3], finding: args[4], ids, note: args[6]!.trim() });
  if (!parsed.success) throw new Error('Use a valid state, confidence, single finding code and a reason of 12–240 characters.');
  const revision = parsed.data;
  const history = existing?.history ?? [];
  if (history.length === 15 && revision.state === 'investigating') throw new Error('The final revision is reserved for a disposition. Start a new case for further investigation.');
  if (!canReview(history.at(-1)?.state, revision.state)) throw new Error('Begin or reopen an investigation before recording a disposition.');
  const update = { id, owner, log, sha256, history: [...history, revision] };
  return { data: { id, version: update.history.length, ...revision }, target: id, receipt: reviewReceipt(sha256, revision), update };
}
