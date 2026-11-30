/** Bounded named schedules, evaluated against the simulated device's local calendar. */
import type { DeviceClockView } from '../contracts/clock.js';
import type { ConfigAst } from '../contracts/config.js';
import type { PacketTuple } from '../contracts/process.js';
import { daysFromCivil, daysInMonth } from './calendar.js';

export const TIME_RANGE_LIMIT = 128;
export const TIME_RANGE_PERIODIC_LIMIT = 64;
export const TIME_RANGE_DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'] as const;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const FULL_MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const DAY = 1440, WEEK = 7 * DAY, MINUTE_MS = 60_000;

export interface PeriodicTime {
  readonly text: string;
  /** Minutes from Sunday 00:00; end can extend into the next week. Half-open intervals. */
  readonly intervals: readonly (readonly [number, number])[];
}
export interface AbsoluteTime {
  readonly text: string;
  readonly start?: number;
  readonly end?: number;
}
export interface TimeRange {
  readonly name: string;
  readonly periodic: readonly PeriodicTime[];
  readonly absolute?: AbsoluteTime;
  readonly invalid?: string;
}
export interface AclEvaluationContext {
  readonly timeRanges?: ReadonlyMap<string, TimeRange>;
  readonly clock?: DeviceClockView;
  /** A read-only lookup for an ordered `evaluate NAME` ACL directive. */
  readonly reflexiveMatch?: (name: string, tuple: PacketTuple) => boolean;
}

export function validAclDynamicName(name: string): boolean { return /^[A-Za-z0-9_.-]{1,64}$/.test(name); }
function minute(text: string | undefined): number | undefined {
  const m = /^(\d{1,2}):(\d{2})$/.exec(text ?? '');
  return m && Number(m[1]) < 24 && Number(m[2]) < 60 ? Number(m[1]) * 60 + Number(m[2]) : undefined;
}
function timeText(n: number): string { return `${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`; }
function daySet(tokens: readonly string[]): { days: number[]; text: string } | undefined {
  const lower = tokens.map(t => t.toLowerCase());
  if (lower.length === 1) {
    const group = lower[0];
    if (group === 'daily') return { days: [0, 1, 2, 3, 4, 5, 6], text: group };
    if (group === 'weekdays') return { days: [1, 2, 3, 4, 5], text: group };
    if (group === 'weekend') return { days: [0, 6], text: group };
  }
  if (lower.length < 1 || lower.length > 7) return undefined;
  const days = lower.map(token => token.length < 3 ? -1 : TIME_RANGE_DAYS.findIndex(day => day.startsWith(token)));
  if (days.includes(-1) || new Set(days).size !== days.length) return undefined;
  days.sort((a, b) => a - b);
  return { days, text: days.map(day => TIME_RANGE_DAYS[day]).join(' ') };
}

export function parsePeriodicTime(tokens: readonly string[]): PeriodicTime | undefined {
  if (tokens.length > 19) return undefined;
  const split = tokens.indexOf('to'), startAt = split - 1;
  if (split < 2 || split >= tokens.length - 1 || tokens.indexOf('to', split + 1) !== -1) return undefined;
  const from = minute(tokens[startAt]), to = minute(tokens.at(-1));
  const starts = daySet(tokens.slice(0, startAt));
  if (from === undefined || to === undefined || !starts) return undefined;
  const endTokens = tokens.slice(split + 1, -1), ends = endTokens.length ? daySet(endTokens) : undefined;
  if (endTokens.length && !ends) return undefined;
  if (!ends || ends.days.join(',') === starts.days.join(',')) {
    if (from === to) return undefined;
    const length = (to - from + DAY) % DAY;
    return { text: `periodic ${starts.text} ${timeText(from)} to ${timeText(to)}`, intervals: starts.days.map(day => [day * DAY + from, day * DAY + from + length]) };
  }
  // Different endpoint days describe one continuous weekly interval, not a Cartesian product of day lists.
  if (starts.days.length !== 1 || ends.days.length !== 1) return undefined;
  const start = starts.days[0]! * DAY + from, end = ends.days[0]! * DAY + to;
  const length = (end - start + WEEK) % WEEK;
  if (length === 0) return undefined;
  return { text: `periodic ${starts.text} ${timeText(from)} to ${ends.text} ${timeText(to)}`, intervals: [[start, start + length]] };
}

export function parseAbsoluteTime(tokens: readonly string[]): AbsoluteTime | undefined {
  if (tokens.length !== 5 && tokens.length !== 10) return undefined;
  const values: { start?: number; end?: number } = {}, text: string[] = ['absolute'];
  for (let i = 0; i < tokens.length; i += 5) {
    const kind = tokens[i], time = minute(tokens[i + 1]), dayText = tokens[i + 2], yearText = tokens[i + 4];
    const rawMonth = tokens[i + 3]?.toLowerCase();
    const month = MONTHS.findIndex((name, index) => name.toLowerCase() === rawMonth || FULL_MONTHS[index] === rawMonth) + 1;
    const year = Number(yearText), day = Number(dayText);
    if ((kind !== 'start' && kind !== 'end') || values[kind] !== undefined || time === undefined || !/^\d{1,2}$/.test(dayText ?? '') || !/^\d{4}$/.test(yearText ?? '') || year < 1970 || year > 9999 || !month || day < 1 || day > daysInMonth(year, month)) return undefined;
    values[kind] = daysFromCivil(year, month, day) * DAY * MINUTE_MS + time * MINUTE_MS;
  }
  if (values.start !== undefined && values.end !== undefined && values.start >= values.end) return undefined;
  for (const kind of ['start', 'end']) {
    const at = tokens.indexOf(kind);
    if (at !== -1) text.push(kind, timeText(minute(tokens[at + 1])!), String(Number(tokens[at + 2])), MONTHS.find(name => name.toLowerCase() === tokens[at + 3]!.slice(0, 3).toLowerCase())!, tokens[at + 4]!);
  }
  return { text: text.join(' '), ...values };
}

export function readTimeRanges(config: Pick<ConfigAst, 'root'>): Map<string, TimeRange> {
  const ranges = new Map<string, TimeRange>();
  for (const node of config.root.children) {
    if (node.key !== 'time-range' || !validAclDynamicName(node.args[0] ?? '')) continue;
    const name = node.args[0]!;
    if (!ranges.has(name) && ranges.size >= TIME_RANGE_LIMIT) continue;
    let absolute: AbsoluteTime | undefined, invalid: string | undefined;
    const periodic: PeriodicTime[] = [];
    for (const row of node.children) {
      if (row.key === 'absolute') {
        const parsed = parseAbsoluteTime(row.args);
        if (absolute || !parsed) invalid = 'Invalid or duplicate absolute interval';
        else absolute = parsed;
      } else if (row.key === 'periodic' && periodic.length < TIME_RANGE_PERIODIC_LIMIT) {
        const parsed = parsePeriodicTime(row.args);
        if (!parsed) invalid = 'Invalid periodic interval'; else periodic.push(parsed);
      } else invalid = 'Unknown statement or periodic interval limit exceeded';
    }
    if (node.args.length !== 1 || ranges.has(name)) invalid = 'Invalid or duplicate time range';
    ranges.set(name, { name, periodic, ...(absolute ? { absolute } : {}), ...(invalid ? { invalid } : {}) });
  }
  return ranges;
}

export function timeRangeActive(range: TimeRange | undefined, clock: DeviceClockView | undefined): boolean {
  if (!range || range.invalid || !clock || !Number.isFinite(clock.unixMs) || !Number.isFinite(clock.tz.offsetMin)) return false;
  if (!range.absolute && !range.periodic.length) return false;
  const local = clock.unixMs + clock.tz.offsetMin * MINUTE_MS;
  if (range.absolute?.start !== undefined && local < range.absolute.start || range.absolute?.end !== undefined && local >= range.absolute.end) return false;
  if (!range.periodic.length) return true;
  const days = Math.floor(local / (DAY * MINUTE_MS)), weekday = ((days + 4) % 7 + 7) % 7;
  const point = weekday * DAY + (local - days * DAY * MINUTE_MS) / MINUTE_MS;
  return range.periodic.some(row => row.intervals.some(([start, end]) => point >= start && point < end || point + WEEK >= start && point + WEEK < end));
}

/** Pure callers without a clock never assume that a scheduled entry is active. */
export function aclTimeActive(name: string, context: AclEvaluationContext | undefined): boolean {
  return timeRangeActive(context?.timeRanges?.get(name), context?.clock);
}
