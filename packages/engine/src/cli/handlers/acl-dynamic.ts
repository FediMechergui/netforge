import type { CommandHandler } from '../../contracts/cli.js';
import { formatClock } from '../../contracts/clock.js';
import { parseAbsoluteTime, parsePeriodicTime, readTimeRanges, timeRangeActive, validAclDynamicName, TIME_RANGE_LIMIT, TIME_RANGE_PERIODIC_LIMIT } from '../../core/time-range.js';
import { ACL_DYNAMIC_HANDLERS as H } from '../grammar/acl-dynamic.js';
import { enterMode, outcomeOf } from './common.js';

const enter: CommandHandler = (ctx, args, no) => {
  const name = args.name ?? '';
  if (!validAclDynamicName(name)) return { error: '% A time-range name uses 1–64 letters, digits, dots, underscores or hyphens.' };
  const ranges = readTimeRanges(ctx.running);
  if (!no && !ranges.has(name) && ranges.size >= TIME_RANGE_LIMIT) return { error: `% The ${TIME_RANGE_LIMIT} time-range limit is reached.` };
  const line = ['time-range', name], error = ctx.config(line, no, []);
  if (error) return { error };
  if (!no) enterMode(ctx, 'config-time-range', [line]);
  return {};
};
const setting: CommandHandler = (ctx, args, no) => {
  const selected = ctx.context.at(-1);
  if (selected?.[0] !== 'time-range') return { error: '% Enter a time range first.' };
  const kind = args.kind!;
  if (no && args.interval === undefined) return outcomeOf(ctx.config([kind], true));
  const tokens = (args.interval ?? '').trim().split(/\s+/);
  const parsed = kind === 'absolute' ? parseAbsoluteTime(tokens) : parsePeriodicTime(tokens);
  if (!parsed) return { error: '% Invalid interval. Use valid local times and dates; the end must differ from the start.' };
  const range = readTimeRanges(ctx.running).get(selected[1]!);
  if (no && kind === 'absolute' && range?.absolute?.text !== parsed.text) return {};
  if (!no && kind === 'periodic' && (range?.periodic.length ?? 0) >= TIME_RANGE_PERIODIC_LIMIT && !range?.periodic.some(row => row.text === parsed.text)) return { error: `% A time range accepts at most ${TIME_RANGE_PERIODIC_LIMIT} periodic intervals.` };
  return outcomeOf(ctx.config(parsed.text.split(' '), no));
};
const show: CommandHandler = (ctx, args) => {
  const clock = ctx.clock(), ranges = [...readTimeRanges(ctx.running).values()].filter(range => !args.name || range.name === args.name);
  const lines = [`Device clock: ${formatClock(clock, 'show-clock')}${clock.authoritative ? '' : ' (not synchronized)'}`];
  for (const range of ranges) lines.push(`time-range ${range.name}: ${timeRangeActive(range, clock) ? 'active' : 'inactive'}${range.invalid ? ` (${range.invalid})` : ''}`, ...(range.absolute ? [`  ${range.absolute.text}`] : []), ...range.periodic.map(row => `  ${row.text}`));
  if (!ranges.length) lines.push('No matching time range is configured.');
  return { output: lines.join('\n') };
};
const reflexiveTimeout: CommandHandler = (ctx, args, no) => {
  const seconds = args.seconds;
  if (!no && seconds === undefined) return { error: '% Give an idle timeout in seconds.' };
  if (seconds !== undefined && (!/^\d+$/.test(seconds) || Number(seconds) < 1 || Number(seconds) > 2_147_483)) {
    return { error: '% The idle timeout must be from 1 through 2147483 seconds.' };
  }
  const line = ['ip', 'reflexive-list', 'timeout', ...(no || seconds === undefined ? [] : [seconds])];
  return outcomeOf(ctx.config(line, no, []));
};
export const aclDynamicHandlers: Record<string, CommandHandler> = {
  [H.aclTimeRange]: enter,
  [H.aclTimeSetting]: setting,
  [H.aclTimeShow]: show,
  [H.aclReflexiveTimeout]: reflexiveTimeout,
};
