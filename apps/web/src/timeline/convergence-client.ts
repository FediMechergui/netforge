import type { ConvergenceOptions, ConvergenceResult, TraceEvent, TraceQuery, TraceQueryResult } from '@netforge/engine';
import { measureConvergence } from '@netforge/engine/web';

export const CONVERGENCE_TRACE_LIMIT = 100_000;
const PAGE_SIZE = 2_000;

export interface ConvergenceReport {
  control: ConvergenceResult;
  to: number;
  firstPing: { at: number; device: string; session: string; rtt: number } | null;
}

/** Read a complete retained interval. Never mistake an evicted or partially fetched trace for a quiet network. */
export async function readConvergence(
  query: (request: TraceQuery) => Promise<TraceQueryResult>,
  options: ConvergenceOptions & { to: number },
  cancelled: () => boolean = () => false,
): Promise<ConvergenceReport> {
  if (!Number.isSafeInteger(options.from) || !Number.isSafeInteger(options.to) || options.from < 0 || options.to < options.from) throw new Error('Choose a start time between zero and the current simulation time.');
  if (options.quietMs !== undefined && (!Number.isFinite(options.quietMs) || options.quietMs <= 0)) throw new Error('The quiet period must be positive.');
  const events: TraceEvent[] = [];
  let cursor = 0, firstCursor = 0, head: number | undefined;
  for (let pages = 0; pages < 500; pages++) {
    if (cancelled()) throw new Error('Measurement cancelled.');
    const page = await query({ from: cursor, limit: PAGE_SIZE });
    if (head === undefined) {
      head = page.head;
      const first = page.events[0];
      if (page.oldest > 0 && (first === undefined || first.event.t >= options.from)) throw new Error('The start of this interval has left the trace buffer. Choose a later start time.');
    } else if (page.oldest > cursor || page.head < head) throw new Error('The trace changed while reading it. Pause the simulation and measure again.');
    let pastEnd = false;
    for (const row of page.events) {
      if (row.cursor >= head || row.event.t > options.to) { pastEnd = true; break; }
      if (row.event.t < options.from) continue;
      if (events.length === 0) firstCursor = row.cursor;
      if (events.length >= CONVERGENCE_TRACE_LIMIT) throw new Error('This interval exceeds 100,000 events. Choose a later start time.');
      events.push(row.event);
    }
    if (pastEnd || page.next >= head) {
      const reply = events.find((event) => event.kind === 'debug' && (event.event.process === 'icmpv4' || event.event.process === 'icmpv6')
        && typeof event.event.data?.['session'] === 'string' && typeof event.event.data?.['rtt'] === 'number'
        && (options.devices === undefined || options.devices.includes(event.event.device)));
      return {
        control: measureConvergence(events, { ...options, firstCursor }), to: options.to,
        firstPing: reply?.kind === 'debug' ? { at: reply.t, device: reply.event.device, session: String(reply.event.data!['session']), rtt: Number(reply.event.data!['rtt']) } : null,
      };
    }
    if (page.next <= cursor) throw new Error('The trace reader made no progress. Measure again after pausing.');
    cursor = page.next;
  }
  throw new Error('This trace is too large to read in one measurement.');
}
