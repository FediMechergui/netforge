import type { ProcessCtx } from '../contracts/process.js';
import type { Pdu } from '../contracts/pdu.js';

/** Lower an advertised MSS on a SYN or SYN-ACK. Never increase it or change established streams. */
export function adjustWanMss(ctx: ProcessCtx, pdu: Pdu, port: string, limit: number | undefined): boolean {
  if (limit === undefined) return false;
  const fields = pdu.layer('tcp')?.fields;
  if (typeof fields?.flags !== 'string' || !fields.flags.includes('S') ||
      typeof fields.mss !== 'number' || fields.mss <= limit) return false;
  ctx.mutate(pdu,'tcp.mss',limit,'Other','ip tcp adjust-mss ' + limit + ' on ' + port);
  return true;
}
