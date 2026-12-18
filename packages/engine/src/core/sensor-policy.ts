import type { SensorRule } from '../contracts/zones.js';

export const MAX_SIGNATURES = 64;
const positive = (s: string, max: number) => /^[1-9][0-9]{0,4}$/.test(s) && Number(s) <= max;

export function signature(args: readonly string[]): SensorRule | undefined {
  if (args.length !== 8 && args.length !== 12) return;
  const [id, action, methodKey, method, pathKey, path, tagKey, tag, countKey, count, secondsKey, seconds] = args;
  if (!id || !positive(id, 65535) || (action !== 'alert' && action !== 'block')) return;
  if (methodKey !== 'method' || (method !== 'GET' && method !== 'POST' && method !== 'any')) return;
  if (pathKey !== 'path' || !path || (path !== 'any' && (!/^\/[A-Za-z0-9._~/-]{0,127}$/.test(path)
    || path.includes('//') || path.split('/').some(part => part === '.' || part === '..')))) return;
  if (tagKey !== 'tag' || !tag || !/^[A-Za-z0-9_-]{1,32}$/.test(tag)) return;
  const row: SensorRule = {seq: Number(id), action, method, path, tag};
  if (args.length === 12) {
    if (countKey !== 'threshold' || secondsKey !== 'seconds' || !count || !seconds
      || !positive(count, 32) || Number(count) < 2 || !positive(seconds, 300)) return;
    row.threshold = {count: Number(count), seconds: Number(seconds)};
  }
  return row;
}

export const signatureTokens = (r: SensorRule) => [
  'sensor', 'signature', String(r.seq), r.action, 'method', r.method, 'path', r.path, 'tag', r.tag,
  ...(r.threshold ? ['threshold', String(r.threshold.count), 'seconds', String(r.threshold.seconds)] : []),
];
