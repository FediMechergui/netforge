import type { AclListView, AnyPacketTuple } from '@netforge/engine';
import { lintAcl, lintAcl6, parseAclEntry, parseAcl6Entry, parseIpv4, parseIpv6 } from '@netforge/engine/pure';
import type { AclList, Acl6List } from '@netforge/engine/pure';

export interface AclPacketInput {
  family: 4 | 6;
  src: string;
  dst: string;
  protocol: string;
  srcPort?: string;
  dstPort?: string;
  icmpType?: string;
  icmpCode?: string;
  tcpFlags?: string;
  dscp?: string;
  fragment?: boolean;
}

function integer(raw: string, label: string, max: number): number {
  if (!/^\d+$/.test(raw.trim()) || Number(raw) > max) throw new Error(`${label} must be an integer from 0 to ${max}.`);
  return Number(raw);
}

/** Validate a packet before submitting it; omitted L4 fields really are absent. */
export function aclPacket(input: AclPacketInput): AnyPacketTuple {
  const src = input.src.trim(), dst = input.dst.trim();
  const valid = input.family === 4 ? parseIpv4 : parseIpv6;
  if (valid(src) === null || valid(dst) === null) throw new Error(`Enter two valid IPv${input.family} addresses.`);
  const names: Record<string, number> = { tcp: 6, udp: 17, icmp: input.family === 4 ? 1 : 58, esp: 50, ah: 51 };
  const proto = names[input.protocol.toLowerCase()] ?? integer(input.protocol, 'Protocol', 255);
  const fields: { srcPort?: number; dstPort?: number; icmpType?: number; icmpCode?: number; tcpFlags?: number } = {};
  if (!input.fragment) {
    for (const [field, label, max] of [['srcPort', 'Source port', 65535], ['dstPort', 'Destination port', 65535], ['icmpType', 'ICMP type', 255], ['icmpCode', 'ICMP code', 255], ['tcpFlags', 'TCP flags', 255]] as const) {
      const raw = input[field];
      if (raw !== undefined && raw.trim() !== '') fields[field] = integer(raw, label, max);
    }
    if ((fields.srcPort !== undefined || fields.dstPort !== undefined) && proto !== 6 && proto !== 17) throw new Error('Ports apply to TCP and UDP packets.');
    if (fields.tcpFlags !== undefined && proto !== 6) throw new Error('TCP flags apply to TCP packets.');
    if ((fields.icmpType !== undefined || fields.icmpCode !== undefined) && proto !== (input.family === 4 ? 1 : 58)) throw new Error('ICMP fields require the ICMP protocol.');
    if (fields.icmpCode !== undefined && fields.icmpType === undefined) throw new Error('Enter an ICMP type with the code.');
  }
  const base = { proto, src, dst, ...fields, ...(input.fragment ? { fragment: 'non-initial' as const } : {}) };
  return input.family === 6 ? { family: 6, ...base } : {
    family: 4, ...base, ...(input.dscp?.trim() ? { dscp: integer(input.dscp, 'DSCP', 63) } : {}),
  };
}

export type WorkbenchList = AclList | Acl6List;

/** Parse ACEs only; comments/remarks are ignored and duplicate sequence numbers are rejected. */
export function aclDraft(view: Pick<AclListView, 'name' | 'type'>, text: string): WorkbenchList {
  if (text.length > 100_000) throw new Error('Keep a draft below 100,000 characters.');
  const parsed: { seq: number; text: string; tokens: string[] }[] = [];
  let next = 10;
  for (const [index, raw] of text.split(/\r?\n/).entries()) {
    const tokens = raw.trim().split(/\s+/);
    if (tokens[0] === '' || tokens[0] === '!' || tokens[0] === 'remark') continue;
    const seq = /^\d+$/.test(tokens[0]!) ? integer(tokens.shift()!, `Line ${index + 1} sequence`, 2147483647) : next;
    if (seq === 0 || parsed.some((row) => row.seq === seq)) throw new Error(`Line ${index + 1}: use a unique, positive sequence number.`);
    next = Math.max(next, seq + 10);
    if (tokens[0] === 'remark') continue;
    parsed.push({ seq, text: tokens.join(' '), tokens });
    if (parsed.length > 512) throw new Error('Preview at most 512 entries at a time.');
  }
  parsed.sort((a, b) => a.seq - b.seq);
  if (view.type === 'ipv6') return { name: view.name, type: 'ipv6', remarks: [], entries: parsed.map((row) => {
    const entry = parseAcl6Entry(row.tokens);
    if (entry === undefined) throw new Error(`Entry ${row.seq}: invalid IPv6 access-list rule.`);
    return { seq: row.seq, text: row.text, entry };
  }) };
  const type = view.type;
  return { name: view.name, type, remarks: [], entries: parsed.map((row) => {
    const entry = parseAclEntry(type, row.tokens);
    if (entry === undefined) throw new Error(`Entry ${row.seq}: invalid ${view.type} access-list rule.`);
    return { seq: row.seq, text: row.text, entry };
  }) };
}

export function aclDraftText(view: AclListView): string {
  return view.entries.filter((entry) => entry.seq !== null).map((entry) => `${entry.seq} ${entry.text}`).join('\n');
}

export function aclFindings(list: WorkbenchList) {
  // Empty configured lists are inactive in the daemon; do not report a false implicit-deny warning.
  return list.entries.length === 0 ? [] : list.type === 'ipv6' ? lintAcl6(list) : lintAcl(list);
}
