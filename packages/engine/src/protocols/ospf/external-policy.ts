/** OSPFv2 external policy. The CLI and a loaded configuration share these parsers. */
import { OSPF_LS_INFINITY } from '../../core/ospf-spf.js';

export interface NssaOptions {
  noSummary?: true;
  noRedistribution?: true;
  originate?: true;
  metric?: number;
  metricType?: 1 | 2;
  nssaOnly?: true;
  translate?: true;
  always?: true;
  suppressFa?: true;
}

export interface StaticPolicy {
  subnets?: true;
  metric?: number;
  metricType?: 1 | 2;
  tag?: number;
  nssaOnly?: true;
}

function numeric(value: string | undefined, max: number): value is string {
  return !!value && /^\d{1,10}$/.test(value) && Number(value) <= max;
}

export function parseNssa(words: readonly string[]): NssaOptions | undefined {
  const options: NssaOptions = {};
  const seen = new Set<string>();
  for (let i = 0; i < words.length; i++) {
    const word = words[i]!.toLowerCase();
    if (seen.has(word)) return undefined;
    seen.add(word);
    const next = words[i + 1]?.toLowerCase();
    if (word === 'no-summary') options.noSummary = true;
    else if (word === 'no-redistribution') options.noRedistribution = true;
    else if (word === 'default-information-originate') options.originate = true;
    else if (word === 'metric' && options.originate && numeric(next, OSPF_LS_INFINITY - 1)) {
      options.metric = Number(next);
      i++;
    } else if (word === 'metric-type' && options.originate && (next === '1' || next === '2')) {
      options.metricType = next === '1' ? 1 : 2;
      i++;
    } else if (word === 'nssa-only' && options.originate) options.nssaOnly = true;
    else if (word === 'translate' && next === 'type7') {
      options.translate = true;
      i++;
    } else if (word === 'always' && options.translate) options.always = true;
    else if (word === 'suppress-fa' && options.translate) options.suppressFa = true;
    else return undefined;
  }
  return options;
}

function metricWords(opts: NssaOptions | StaticPolicy): string[] {
  return [...(opts.metric === undefined ? [] : ['metric', String(opts.metric)]),
    ...(opts.metricType === undefined ? [] : ['metric-type', String(opts.metricType)])];
}

export function nssaWords(opts: NssaOptions): string[] {
  const out: string[] = [];
  if (opts.noRedistribution) out.push('no-redistribution');
  if (opts.originate) out.push('default-information-originate', ...metricWords(opts), ...(opts.nssaOnly ? ['nssa-only'] : []));
  if (opts.noSummary) out.push('no-summary');
  if (opts.translate) out.push('translate', 'type7', ...(opts.always ? ['always'] : []), ...(opts.suppressFa ? ['suppress-fa'] : []));
  return out;
}

/** A negated option clears that function while leaving unrelated options active. */
export function editNssa(current: NssaOptions, change: NssaOptions, remove: boolean): NssaOptions {
  if (!remove) return { ...current, ...change };
  const result = { ...current };
  if (change.noRedistribution) delete result.noRedistribution;
  if (change.noSummary) delete result.noSummary;
  if (change.originate) {
    delete result.originate;
    delete result.metric;
    delete result.metricType;
    delete result.nssaOnly;
  }
  if (change.translate) {
    if (change.always) delete result.always;
    if (change.suppressFa) delete result.suppressFa;
    if (!change.always && !change.suppressFa) {
      delete result.translate;
      delete result.always;
      delete result.suppressFa;
    }
  }
  return result;
}

export function parseStaticPolicy(words: readonly string[]): StaticPolicy | undefined {
  const options: StaticPolicy = {};
  const seen = new Set<string>();
  for (let i = 0; i < words.length; i++) {
    const word = words[i]!.toLowerCase();
    if (seen.has(word)) return undefined;
    seen.add(word);
    const next = words[i + 1];
    if (word === 'subnets') options.subnets = true;
    else if (word === 'nssa-only') options.nssaOnly = true;
    else if (word === 'metric' && numeric(next, OSPF_LS_INFINITY - 1)) {
      options.metric = Number(next);
      i++;
    } else if (word === 'metric-type' && (next === '1' || next === '2')) {
      options.metricType = next === '1' ? 1 : 2;
      i++;
    } else if (word === 'tag' && numeric(next, 0xffffffff)) {
      options.tag = Number(next);
      i++;
    } else return undefined;
  }
  return options;
}

export function staticWords(opts: StaticPolicy): string[] {
  return [...metricWords(opts), ...(opts.subnets ? ['subnets'] : []), ...(opts.tag === undefined ? [] : ['tag', String(opts.tag)]),
    ...(opts.nssaOnly ? ['nssa-only'] : [])];
}
