import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { z } from 'zod';
import type { EndpointEvent } from '../contracts/security.js';
import { ENDPOINT_LIMITS } from './endpoint-schema.js';

export const evidenceDigest = (content: string): string => bytesToHex(sha256(utf8ToBytes(content)));

const custodyEntry = z.object({
  sequence: z.number().int().positive(), at: z.number().int().nonnegative(),
  actor: z.string().min(1).max(64), action: z.enum(['collect', 'note', 'handoff']),
  detail: z.string().min(1).max(512),
}).strict();
const packet = z.object({
  format: z.literal('netforge.evidence/1'), host: z.string().min(1).max(64), source: z.string().min(1).max(512),
  sha256: z.string().regex(/^[0-9a-f]{64}$/), bytes: z.number().int().nonnegative(), content: z.string().max(ENDPOINT_LIMITS.fileChars),
  custody: z.array(custodyEntry).min(1).max(ENDPOINT_LIMITS.events),
  exportedBy: z.string().min(1).max(64), exportedAt: z.number().int().nonnegative(),
  manifestSha256: z.string().regex(/^[0-9a-f]{64}$/),
}).strict();
type CustodyEntry = z.infer<typeof custodyEntry>;
type EvidencePacket = z.infer<typeof packet>;
function manifestDigest(value: Omit<EvidencePacket, 'manifestSha256'>): string {
  const entries = value.custody.map(entry => [entry.sequence, entry.at, entry.actor, entry.action, entry.detail]);
  return evidenceDigest(JSON.stringify([value.format, value.host, value.source, value.sha256, value.bytes, entries, value.exportedBy, value.exportedAt]));
}

/** Only the endpoint's recorded, successful actions establish custody. A lost collection receipt requires reacquisition. */
export function retainedCustody(events: readonly EndpointEvent[], path: string): CustodyEntry[] {
  const entries: CustodyEntry[] = [];
  for (const event of events) {
    if (event.target !== path || event.outcome !== 'allowed') continue;
    const action = event.action.slice('evidence.'.length);
    if (event.action === 'evidence.collect') entries.length = 0;
    else if (!entries.length || (event.action !== 'evidence.note' && event.action !== 'evidence.handoff')) continue;
    entries.push({ sequence: event.sequence, at: event.at, actor: event.actor, action: action as CustodyEntry['action'], detail: event.reason });
  }
  return entries;
}

export function custodyHolder(entries: readonly CustodyEntry[]): string | undefined {
  let holder = entries[0]?.actor;
  for (const entry of entries) if (entry.action === 'handoff') holder = entry.detail;
  return holder;
}

export function evidencePacket(host: string, source: string, content: string, custody: CustodyEntry[], actor: string, at: number): EvidencePacket {
  const body = { format: 'netforge.evidence/1' as const, host, source, sha256: evidenceDigest(content), bytes: utf8ToBytes(content).length,
    content, custody, exportedBy: actor, exportedAt: at };
  return { ...body, manifestSha256: manifestDigest(body) };
}

/** A consistency check of the exported copy. Independent provenance comes from the original receipt and the school journal. */
export function verifyEvidence(text: string): EvidencePacket {
  if (text.length > ENDPOINT_LIMITS.fileChars) throw new Error('The evidence package exceeds the endpoint file limit.');
  let value: EvidencePacket;
  try { value = packet.parse(JSON.parse(text)); } catch { throw new Error('Invalid NetForge evidence package.'); }
  const first = value.custody[0]!;
  if (value.bytes !== utf8ToBytes(value.content).length || value.sha256 !== evidenceDigest(value.content)
      || first.action !== 'collect' || first.detail !== value.sha256) throw new Error('The collected bytes and their receipt disagree.');
  let holder = first.actor, previous = first;
  for (const entry of value.custody.slice(1)) {
    if (entry.action === 'collect' || entry.actor !== holder || entry.sequence <= previous.sequence || entry.at < previous.at) {
      throw new Error('The custody entries are inconsistent.');
    }
    if (entry.action === 'handoff') holder = entry.detail;
    previous = entry;
  }
  if (value.exportedBy !== holder || value.exportedAt < previous.at) throw new Error('The export does not match the last custodian.');
  if (value.manifestSha256 !== manifestDigest(value)) throw new Error('The custody manifest digest does not match.');
  return value;
}
