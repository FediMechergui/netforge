import { z } from 'zod';
import { evidenceDigest } from './evidence.js';

const label = z.string().min(1).max(128).regex(/^[^\u0000-\u001f\u007f]+$/);
const id = z.string().min(1).max(48).regex(/^[A-Za-z0-9._-]+$/);
const instant = z.iso.datetime({ offset: false }).refine(value => /:\d{2}(?:\.\d{1,3})?Z$/.test(value));
const common = { id, time: instant, observed: instant };
const record = z.discriminatedUnion('source', [
  z.object({ ...common, source: z.literal('identity'), machine: label, user: label, logon: label, result: z.enum(['allowed', 'denied']) }).strict(),
  z.object({ ...common, source: z.literal('process'), computer: label, user: label, logon: label, guid: label, image: label }).strict(),
  z.object({ ...common, source: z.literal('dns'), client: label, guid: label, question: label, answer: label }).strict(),
  z.object({ ...common, source: z.literal('flow'), exporterHost: label, destination: label, port: z.number().int().min(1).max(65535), bytes: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER), protection: z.enum(['tls', 'clear', 'unknown']).optional() }).strict(),
  z.object({ ...common, source: z.literal('arp'), client: label, address: z.ipv4(), mac: z.string().regex(/^(?:[\da-f]{2}:){5}[\da-f]{2}$/i) }).strict(),
  z.object({ ...common, source: z.literal('dhcp'), client: label, server: z.ipv4(), gateway: z.ipv4(), lease: z.ipv4() }).strict(),
  z.object({ ...common, source: z.literal('web'), client: label, account: label, request: id, route: label, status: z.number().int().min(100).max(599), verdict: label }).strict(),
]);

export type Observation = z.input<typeof record>;
const fields = ['id', 'source', 'host', 'account', 'session', 'process', 'name', 'peer', 'result', 'port', 'protection', 'mac', 'gateway', 'lease', 'request', 'status', 'from', 'until'] as const;
type Field = typeof fields[number];
type Filters = Partial<Record<Field, string>>;

export interface LogHit {
  id: string;
  source: Observation['source'];
  time: string;
  observed: string;
  host: string;
  account?: string;
  session?: string;
  process?: string;
  name?: string;
  peer?: string;
  result?: string;
  port?: string;
  bytes?: number;
  protection?: string;
  mac?: string;
  gateway?: string;
  lease?: string;
  request?: string;
  status?: string;
}

function normalize(item: Observation): LogHit {
  const base = { id: item.id, source: item.source, time: new Date(item.time).toISOString(), observed: new Date(item.observed).toISOString() };
  switch (item.source) {
    case 'identity': return { ...base, host: item.machine, account: item.user, session: item.logon, result: item.result };
    case 'process': return { ...base, host: item.computer, account: item.user, session: item.logon, process: item.guid, name: item.image };
    case 'dns': return { ...base, host: item.client, process: item.guid, name: item.question, peer: item.answer };
    case 'flow': return { ...base, host: item.exporterHost, peer: item.destination, port: String(item.port), bytes: item.bytes, ...(item.protection ? { protection: item.protection } : {}) };
    case 'arp': return { ...base, host: item.client, peer: item.address, mac: item.mac.toLowerCase() };
    case 'dhcp': return { ...base, host: item.client, peer: item.server, gateway: item.gateway, lease: item.lease };
    case 'web': return { ...base, host: item.client, account: item.account, request: item.request, name: item.route, status: String(item.status), result: item.verdict };
  }
}

export function parseLogFilters(terms: readonly string[]): Filters {
  if (terms.length > fields.length) throw new Error('Too many search terms.');
  const filters: Filters = {};
  for (const term of terms) {
    const match = /^([a-z]+)=(.{1,128})$/u.exec(term);
    if (!match || !fields.includes(match[1] as Field)) throw new Error('Use field=value. Fields: ' + fields.join(', ') + '.');
    const field = match[1] as Field;
    if (Object.hasOwn(filters, field)) throw new Error('Use each field once.');
    let value = label.parse(match[2]);
    if (field === 'from' || field === 'until') {
      if (!instant.safeParse(value).success) throw new Error('Use a UTC date and time ending in Z.');
      value = new Date(value).toISOString();
    }
    filters[field] = value;
  }
  if (filters.from && filters.until && filters.from >= filters.until) throw new Error('The end of the window must follow its start.');
  return filters;
}

export function matchesLog(hit: LogHit, filters: Filters): boolean {
  return (Object.entries(filters) as [Field, string][]).every(([field, value]) => {
    if (field === 'from') return hit.time >= value;
    if (field === 'until') return hit.time < value;
    return hit[field] === value;
  });
}

export function searchObservations(text: string, terms: readonly string[]): LogHit[] {
  const filters = parseLogFilters(terms);
  if (text.length > 65_536) throw new Error('Log file exceeds 65,536 characters.');
  const lines = text.trim().split(/\r?\n/);
  if (lines.length > 256) throw new Error('Log file exceeds 256 records.');
  const ids = new Set<string>();
  const hits: LogHit[] = [];
  for (const [index, line] of lines.entries()) {
    if (lines.length === 1 && line === '') return [];
    let parsed: ReturnType<typeof record.safeParse>;
    try { parsed = record.safeParse(JSON.parse(line)); } catch { throw new Error('Invalid JSON on line ' + (index + 1) + '.'); }
    if (!parsed.success) throw new Error('Invalid log fields on line ' + (index + 1) + '.');
    const hit = normalize(parsed.data);
    if (ids.has(hit.id)) throw new Error('Duplicate record ID ' + hit.id + '.');
    ids.add(hit.id);
    if (matchesLog(hit, filters)) hits.push(hit);
  }
  return hits.sort((a, b) => a.time < b.time ? -1 : a.time > b.time ? 1 : a.id < b.id ? -1 : 1);
}

export const logSearchHelp = 'siem find LOG [field=value ...], siem save LOG SEARCH [field=value ...], siem run SEARCH. Fields: ' + fields.join(', ') + '.';

const saved = z.object({ format: z.literal('netforge.log-search/1'), log: z.string().min(1).max(512), terms: z.array(z.string().min(1).max(144)).max(fields.length) }).strict();
export function readSavedSearch(text: string): { log: string; terms: string[] } {
  if (text.length > 4096) throw new Error('Saved search exceeds its size limit.');
  try {
    const query = saved.parse(JSON.parse(text));
    parseLogFilters(query.terms);
    return query;
  } catch { throw new Error('Invalid saved log search.'); }
}

export function formatHits(hits: readonly LogHit[]): string {
  return [`${hits.length} matching records (event time, UTC)`, ...hits.map(hit => {
    const { time, id, source, host, observed, ...details } = hit;
    const fields = Object.entries(details).map(([key, value]) => key + '=' + value).join(' ');
    return `${time} ${id} ${source} host=${host} ${fields} observed=${observed}`;
  })].join('\n');
}

export function logReceipt(log: string, original: string, hits: readonly LogHit[]): string {
  const digest = evidenceDigest(JSON.stringify({ log, originalSha256: evidenceDigest(original), hits }));
  return `${hits.length} matches | ${digest}`;
}
