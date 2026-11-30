import { describe, expect, it } from 'vitest';
import { parseConfigText } from '../src/cli/config-ast.js';
import { daysFromCivil } from '../src/core/calendar.js';
import { aclEntryText, evaluateAcl, lintAcl, parseAclEntry, readAcls } from '../src/core/acl.js';
import { evaluateAcl6, lintAcl6, readAcls6 } from '../src/core/acl6.js';
import { parseAbsoluteTime, parsePeriodicTime, readTimeRanges, timeRangeActive, TIME_RANGE_PERIODIC_LIMIT } from '../src/core/time-range.js';
import type { DeviceClockView } from '../src/contracts/clock.js';
const clock = (day: number, hour: number, minute = 0, offset = 0): DeviceClockView => ({ source: 'user', authoritative: true, unixMs: daysFromCivil(2025, 1, day) * 86_400_000 + (hour * 60 + minute) * 60_000, subMsNs: 0, tz: { name: 'TEST', offsetMin: offset } });
const range = (...lines: string[]) => readTimeRanges(parseConfigText(`time-range WORK\n${lines.map(line => ` ${line}`).join('\n')}\n!\n`)).get('WORK');
describe('Deterministic local-clock ACL schedules', () => {
  it('combines recurring rows with OR, absolute bounds with AND and exact half-open boundaries', () => {
    const r = range('periodic weekdays 08:00 to 12:00', 'periodic monday 14:00 to 18:00', 'absolute start 08:00 6 Jan 2025 end 17:00 7 Jan 2025');
    expect([clock(6, 7, 59), clock(6, 8), clock(6, 11, 59), clock(6, 12), clock(6, 14), clock(6, 18), clock(7, 10), clock(8, 10)].map(c => timeRangeActive(r, c))).toEqual([false, true, true, false, true, false, true, false]);
  });
  it('handles overnight rows, week wrap, multiple start days, timezone offsets and sub-minute boundaries', () => {
    const overnight = range('periodic friday saturday 22:00 to 02:00');
    expect([clock(10, 22), clock(11, 1), clock(11, 2), clock(12, 1), clock(12, 22)].map(c => timeRangeActive(overnight, c))).toEqual([true, true, false, true, false]);
    const weekend = range('periodic saturday 22:00 to monday 08:00');
    expect([clock(11, 21), clock(11, 22), clock(12, 16), clock(13, 7), clock(13, 8)].map(c => timeRangeActive(weekend, c))).toEqual([false, true, true, true, false]);
    const local = range('periodic daily 08:00 to 09:00');
    const end = clock(6, 7, 0, 120);
    expect(timeRangeActive(local, { ...end, unixMs: end.unixMs - 1, subMsNs: 999_999 })).toBe(true);
    expect(timeRangeActive(local, end)).toBe(false);
    expect(timeRangeActive(local, clock(6, 6, 0, 120))).toBe(true);
  });
  it('supports one-sided absolute bounds and refuses impossible dates, bad syntax and ambiguous intervals', () => {
    expect(timeRangeActive(range('absolute start 08:00 6 Jan 2025'), clock(7, 0))).toBe(true);
    expect(timeRangeActive(range('absolute end 08:00 6 Jan 2025'), clock(5, 0))).toBe(true);
    expect(parseAbsoluteTime('start 00:00 29 Feb 2024'.split(' '))).toBeDefined();
    for (const text of ['start 24:00 1 Jan 2025', 'start 00:00 29 Feb 2025', 'start 00:00 0 Jan 2025', 'start 00:00 6 Jan 2025 end 00:00 5 Jan 2025', 'start 00:00 6 Jan 2025 start 00:00 7 Jan 2025']) expect(parseAbsoluteTime(text.split(' ')), text).toBeUndefined();
    for (const text of ['daily 08:00 to 08:00', 'monday monday 08:00 to 12:00', 'weekdays 08:00 to sunday 12:00', 'daily 8:60 to 12:00', 'garbage 08:00 to 12:00']) expect(parsePeriodicTime(text.split(' ')), text).toBeUndefined();
  });
  it('fails closed for missing, empty, malformed, duplicated and oversized ranges', () => {
    for (const r of [undefined, range(), range('periodic rubbish'), range('absolute start 08:00 6 Jan 2025', 'unsupported setting'), range(...Array.from({ length: TIME_RANGE_PERIODIC_LIMIT + 1 }, (_, i) => `periodic daily 00:00 to ${String(1 + Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}`))]) expect(timeRangeActive(r, clock(6, 0))).toBe(false);
    const root = { key: '', args: [], children: [{ key: 'time-range', args: ['DUP'], children: [] }, { key: 'time-range', args: ['DUP'], children: [{ key: 'periodic', args: ['daily', '00:00', 'to', '23:59'], children: [] }] }] };
    expect(timeRangeActive(readTimeRanges({ root }).get('DUP'), clock(6, 10))).toBe(false);
  });
  it('uses identical activity decisions for IPv4 and IPv6, with explicit inactive trail evidence', () => {
    const config = parseConfigText('time-range WORK\n periodic weekdays 08:00 to 09:00\n!\nip access-list extended V4\n permit ip any any time-range WORK log\n deny ip any any\n!\nipv6 access-list V6\n permit ipv6 any any time-range WORK log\n deny ipv6 any any\n!\n');
    const a = readAcls(config).get('V4')!, b = readAcls6(config).get('V6')!, timeRanges = readTimeRanges(config);
    for (const hour of [7, 8, 9]) {
      const context = { timeRanges, clock: clock(6, hour) };
      const d4 = evaluateAcl(a, { family: 4, proto: 1, src: '10.0.0.1', dst: '10.0.0.2' }, context), d6 = evaluateAcl6(b, { family: 6, proto: 58, src: '2001:db8::1', dst: '2001:db8::2' }, context);
      expect(d4.action).toBe(hour === 8 ? 'permit' : 'deny'); expect(d6.action).toBe(d4.action);
      if (hour !== 8) expect(d4.trail[0]?.failed).toBe('time-range');
    }
    expect(evaluateAcl(a, { family: 4, proto: 1, src: '10.0.0.1', dst: '10.0.0.2' }).action).toBe('deny');
    expect(lintAcl(a).filter(f => f.code === 'unreachable')).toEqual([]); expect(lintAcl6(b).filter(f => f.code === 'unreachable')).toEqual([]);
  });
  it('preserves unscheduled entry text and canonicalizes scheduled tails without admitting duplicates', () => {
    const parse = (text: string) => parseAclEntry('extended', text.split(' '));
    expect(aclEntryText(parse('permit tcp any any eq 443 log-input time-range WORK')!)).toBe('permit tcp any any eq 443 time-range WORK log-input');
    expect(aclEntryText(parse('permit tcp any any eq www log')!)).toBe('permit tcp any any eq www log');
    expect(parse('permit ip any any time-range X time-range Y')).toBeUndefined();
    expect(parse('permit ip any any time-range bad/name')).toBeUndefined();
    expect(parseAclEntry('standard', 'permit any time-range X'.split(' '))).toBeUndefined();
  });
  it('skips inactive deny rules and never reports a differently scheduled fallback as unreachable', () => {
    const config = parseConfigText('time-range WORK\n periodic daily 08:00 to 09:00\n!\nip access-list extended EDGE\n deny ip any any time-range WORK\n permit ip any any\n!\n');
    const list = readAcls(config).get('EDGE')!, tuple = { family: 4 as const, proto: 6, src: '10.0.0.1', dst: '10.0.0.2' };
    expect(evaluateAcl(list, tuple, { timeRanges: readTimeRanges(config), clock: clock(6, 8) }).action).toBe('deny');
    expect(evaluateAcl(list, tuple, { timeRanges: readTimeRanges(config), clock: clock(6, 9) }).action).toBe('permit');
    expect(lintAcl(list).some(row => row.code === 'unreachable')).toBe(false);
  });
});
