import type { Pdu } from '../contracts/pdu.js';
import type { WebDecision, WebProfile } from '../contracts/zones.js';
import { decideWeb, unknownRequest } from '../core/web-policy.js';
import { parseHttpMessage } from '../pdu/codecs/http.js';

/**
 * SEC-06 inspects complete cleartext HTTP fixture requests from the client on an
 * inspected TCP connection. No payload means a transport event, never a URL decision.
 * Incomplete, opaque or combined messages are outside the mock and fail closed.
 */
export function inspectRequest(pdu: Pdu, name: string, profile: WebProfile | undefined): WebDecision | undefined {
  const tcp = pdu.layer('tcp');
  if (!tcp) return;
  const start = tcp.offset + tcp.headerLength;
  const end = tcp.offset + tcp.length - (tcp.trailerLength ?? 0);
  if (end === start) return;
  if (!profile || end < start || end - start > 8192) return unknownRequest(name);
  const m = parseHttpMessage(pdu.bytes, start, end);
  if (!m || !m.complete || m.kind !== 'request' || !m.method || !m.target || m.consumed !== end - start) {
    return unknownRequest(name);
  }
  return decideWeb(profile, m.method, m.target, m.headers);
}
