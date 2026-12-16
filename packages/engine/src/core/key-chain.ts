/** Timed routing keys. The receiver and sender each consult their own simulated clock. */
import type { DeviceClockView } from '../contracts/clock.js';
import { daysFromCivil, daysInMonth } from './calendar.js';

export const HMAC_ALGORITHMS = ['hmac-sha-1', 'hmac-sha-256', 'hmac-sha-384', 'hmac-sha-512'] as const;
export type KeyAlgorithm = typeof HMAC_ALGORITHMS[number];
export interface KeyLifetime {
  readonly local: boolean;
  readonly startMs: number;
  readonly endMs?: number;
  readonly text: string;
}
export interface RoutingKey {
  readonly id: number;
  readonly algorithm?: KeyAlgorithm;
  readonly secret?: string;
  readonly send?: KeyLifetime;
  readonly accept?: KeyLifetime;
  readonly invalid?: true;
}
export interface UsableKey extends RoutingKey {
  readonly algorithm: KeyAlgorithm;
  readonly secret: string;
}
export type KeyChains = ReadonlyMap<string, readonly RoutingKey[]>;
export const validChainName = (name: string) => /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,62}$/.test(name);
const months = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

function instant(tokens: readonly string[]): number | undefined {
  const [time = '', a = '', b = '', year = ''] = tokens;
  const [day, name] = /^\d+$/.test(a) ? [a, b] : [b, a];
  const month = name.length < 3 ? 0 : months.findIndex(m => m.startsWith(name.toLowerCase())) + 1;
  if (!/^\d{4}$/.test(year) || +year < 1993 || +year > 2099 || !/^\d{1,2}$/.test(day)
      || +day < 1 || +day > daysInMonth(+year, month) || !/^([01]?\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(time)) return undefined;
  const seconds = time.split(':').reduce((total, part) => total * 60 + Number(part), 0);
  return (daysFromCivil(+year, month, +day) * 86400 + seconds) * 1000;
}

/** Absolute start, followed by infinite, duration in seconds, or an absolute exclusive end. */
export function parseKeyLifetime(text: string): KeyLifetime | undefined {
  const tokens = text.trim().split(/\s+/);
  const local = tokens[0]?.toLowerCase() === 'local';
  const start = local ? 1 : 0;
  const startMs = instant(tokens.slice(start, start + 4));
  if (startMs === undefined) return undefined;
  const base = { local, startMs, text: tokens.join(' ') };
  const tail = tokens.slice(start + 4);
  if (tail.length === 1 && tail[0]?.toLowerCase() === 'infinite') return base;
  if (tail.length === 2 && tail[0]?.toLowerCase() === 'duration' && /^[1-9]\d{0,9}$/.test(tail[1]!) && +tail[1]! <= 2147483647) {
    return { ...base, endMs: startMs + Number(tail[1]) * 1000 };
  }
  const endMs = tail.length === 4 ? instant(tail) : undefined;
  return endMs !== undefined && endMs > startMs ? { ...base, endMs } : undefined;
}

function startOf(life: KeyLifetime | undefined, clock: DeviceClockView): number {
  return life ? life.startMs - (life.local ? clock.tz.offsetMin * 60000 : 0) : -Infinity;
}

export function withinLifetime(life: KeyLifetime | undefined, clock: DeviceClockView): boolean {
  if (!life) return true;
  const now = clock.unixMs + (life.local ? clock.tz.offsetMin * 60000 : 0);
  return life.startMs <= now && (life.endMs === undefined || now < life.endMs);
}

export function usableKey(key: RoutingKey): key is UsableKey {
  return !key.invalid && !!key.secret && !!key.algorithm;
}

/** Prefer the most recently activated sender. Equal starts use the higher ID. */
export function selectKeys(keys: readonly RoutingKey[], clock: DeviceClockView) {
  const receive = new Map<number, UsableKey>();
  let send: UsableKey | undefined;
  for (const key of keys) {
    if (!usableKey(key)) continue;
    if (withinLifetime(key.accept, clock)) receive.set(key.id, key);
    if (!withinLifetime(key.send, clock)) continue;
    const start = startOf(key.send, clock);
    const current = startOf(send?.send, clock);
    if (!send || start > current || (start === current && key.id > send.id)) send = key;
  }
  return { send, receive };
}
