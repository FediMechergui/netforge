import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { TraceEvent, TraceQueryResult } from '@netforge/engine';
import { SEC } from '@netforge/engine/contracts';
vi.mock('../src/bridge/client', () => ({ engine: {} }));
import { readConvergence } from '../src/timeline/convergence-client';
import { ConvergenceResultView } from '../src/timeline/ConvergencePanel';

const events: TraceEvent[] = [
  { kind: 'cliOutput', t: 0, session: 's', text: 'fault' },
  { kind: 'tableWrite', t: 4 * SEC, device: 'r', table: 'rib', key: 'test', row: { source: 'O', metric: 20 } },
  { kind: 'debug', t: 5 * SEC, event: { at: 5 * SEC, device: 'pc', process: 'icmpv4', category: 'ip icmp', message: 'echo reply', data: { session: 'ping-session', rtt: 2_000_000 } } },
];
const page = (from: number, oldest = 0): TraceQueryResult => ({ events: events.slice(from, from + 2).map((event, i) => ({ cursor: from + i, event })), head: events.length, oldest, next: Math.min(from + 2, events.length) });

describe('complete retained convergence measurements', () => {
  it('pages the trace, preserves the last-change cursor and reports actual ping success separately', async () => {
    const report = await readConvergence(async ({ from }) => page(from), { protocol: 'routing', from: 0, to: 20 * SEC });
    expect(report.control).toMatchObject({ durationNs: 4 * SEC, changes: 1, last: { cursor: 1, device: 'r', subject: 'rib:test' } });
    expect(report.firstPing).toEqual({ at: 5 * SEC, device: 'pc', session: 'ping-session', rtt: 2_000_000 });
    const html = renderToStaticMarkup(createElement(ConvergenceResultView, { report }));
    expect(html).toContain('4000.000 ms'); expect(html).toContain('5000.000 ms'); expect(html).toContain('does not prove end-to-end connectivity');
  });
  it('does not declare convergence without the complete quiet period or include events after the end', async () => {
    const options = { protocol: 'routing' as const, from: 0, to: 6 * SEC };
    const unfinished = await readConvergence(async ({ from }) => page(from), options);
    expect(unfinished.control.durationNs).toBeNull();
    const early = await readConvergence(async ({ from }) => page(from), { ...options, protocol: 'stp', to: SEC });
    expect(early.firstPing).toBeNull(); expect(early.control.changes).toBe(0);
    expect(renderToStaticMarkup(createElement(ConvergenceResultView, { report: unfinished }))).toContain('No full quiet period');
  });
  it('refuses an evicted start and eviction during pagination', async () => {
    await expect(readConvergence(async () => page(1, 1), { protocol: 'routing', from: 0, to: 20 * SEC })).rejects.toThrow('left the trace buffer');
    await expect(readConvergence(async ({ from }) => from === 0 ? page(0) : page(from, 3), { protocol: 'routing', from: 0, to: 20 * SEC })).rejects.toThrow('changed while reading');
  });
  it('validates the interval, respects device selection, and permits cancellation', async () => {
    await expect(readConvergence(async ({ from }) => page(from), { protocol: 'routing', from: 2, to: 1 })).rejects.toThrow('start time');
    await expect(readConvergence(async ({ from }) => page(from), { protocol: 'routing', from: 0, to: 20 * SEC }, () => true)).rejects.toThrow('cancelled');
    const report = await readConvergence(async ({ from }) => page(from), { protocol: 'routing', devices: ['r'], from: 0, to: 20 * SEC });
    expect(report.firstPing).toBeNull(); expect(report.control.durationNs).toBe(4 * SEC);
  });
});
