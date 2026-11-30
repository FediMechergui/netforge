/** IPv6 ACL configuration and verification, P3c S11. Explicit paths keep completion and validation useful. */
import type { ArgSpec, CommandSpec } from '../../contracts/cli.js';
import { ACL_TCP_PORT_NAMES, ACL_UDP_PORT_NAMES } from '../../core/acl.js';
import { ACL6_ICMP_NAMES } from '../../core/acl6.js';
import { choiceArg, intArg, ipv6Arg, prefix6Arg, restArg, wordArg, NFOS_ONLY, type GrammarDebugCategory } from './core-exec.js';

export const ACL6_HANDLERS = Object.freeze({ acl6Section: 'acl6.section', acl6Entry: 'acl6.entry', acl6Remark: 'acl6.remark', acl6Sequence: 'acl6.sequence', acl6Apply: 'acl6.apply', acl6Show: 'acl6.show', acl6Clear: 'acl6.clear' });
const H = ACL6_HANDLERS;
const BASE = { privilege: 15, grammars: NFOS_ONLY, requiresAnyProcess: ['acl'], since: 'P3c', objectives: ['CCNA3.acl.9'] } as const;
const ENTRY = { ...BASE, mode: 'config-ipv6-acl', allowNo: true } as const;
const NAME = wordArg('IPv6 access-list name', { maxLength: 64 });
const SEQ = intArg('Sequence number of the entry (its place in the list)', 1, 2_147_483_647);
const named = (help: string, max: number, names: () => readonly string[]): ArgSpec => ({ type: 'int', help, min: 0, max, get choices() { return names(); } });
type Form = 'any' | 'host' | 'prefix';
type Ports = 'none' | 'op' | 'range';
const addr = (side: string, form: Form): string[] => form === 'any' ? ['any'] : form === 'host' ? ['host', `<${side}>`] : [`<${side}Prefix>`];
const port = (side: string, form: Ports): string[] => form === 'none' ? [] : form === 'op' ? [`<${side}Op>`, `<${side}>`] : ['range', `<${side}>`, `<${side}High>`];
function entries(): CommandSpec[] {
  const out: CommandSpec[] = [];
  for (const lead of ['permit', 'deny', 'sequence'] as const) {
    for (const src of ['any', 'host', 'prefix'] as const) for (const dst of ['any', 'host', 'prefix'] as const) {
      for (const proto of ['generic', 'icmp', 'tcp', 'udp'] as const) {
        const forms: readonly Ports[] = proto === 'tcp' || proto === 'udp' ? ['none', 'op', 'range'] : ['none'];
        const tails = proto === 'icmp' ? [[], ['<icmp>'], ['<icmpType>', '<icmpCode>']] : proto === 'tcp' ? [[], ['established']] : [[]];
        for (const sport of forms) for (const dport of forms) for (const tail of tails) {
          const path = [...(lead === 'sequence' ? ['<seq>', '<action>'] : [lead]), proto === 'generic' ? '<protocol>' : proto, ...addr('src', src), ...port('sport', sport), ...addr('dst', dst), ...port('dport', dport), ...tail, '<log>'];
          const names = () => (proto === 'tcp' ? ACL_TCP_PORT_NAMES : ACL_UDP_PORT_NAMES).map(([n]) => n).sort();
          const pool: Record<string, ArgSpec> = {
            seq: SEQ, action: choiceArg('Entry action', ['permit', 'deny']),
            protocol: { type: 'int', help: 'IPv6 next header by name or number', min: 0, max: 255, choices: ['ipv6', 'hbh', 'esp', 'ahp', 'pcp', 'sctp'] },
            src: ipv6Arg('Source host'), dst: ipv6Arg('Destination host'), srcPrefix: prefix6Arg('Source prefix'), dstPrefix: prefix6Arg('Destination prefix'),
            sportOp: choiceArg('Source-port comparison', ['eq', 'neq', 'lt', 'gt']), dportOp: choiceArg('Destination-port comparison', ['eq', 'neq', 'lt', 'gt']),
            sport: named('Source port', 65535, names), sportHigh: named('Upper source port', 65535, names), dport: named('Destination port', 65535, names), dportHigh: named('Upper destination port', 65535, names),
            icmp: named('ICMPv6 message name or type', 255, () => ACL6_ICMP_NAMES.map(([n]) => n).sort()), icmpType: intArg('ICMPv6 type', 0, 255), icmpCode: intArg('ICMPv6 code', 0, 255), log: choiceArg('Log matching traffic', ['log'], true),
          };
          const args: Record<string, ArgSpec> = {};
          for (const part of path) if (part.startsWith('<')) args[part.slice(1, -1)] = pool[part.slice(1, -1)]!;
          out.push({ ...ENTRY, path, args, handler: H.acl6Entry, help: 'Match IPv6 traffic', fixedArgs: { ...(lead === 'sequence' ? {} : { action: lead }), ...(proto === 'generic' ? {} : { protocol: proto }), srcForm: src, dstForm: dst, sportForm: sport, dportForm: dport, ...(tail[0] === 'established' ? { established: 'established' } : {}) } });
        }
      }
    }
  }
  return out.flatMap((spec) => spec.path[0] === '<seq>' ? [spec, { ...spec, path: ['sequence', ...spec.path] }] : [spec]);
}
export const ACL6_GRAMMAR: readonly CommandSpec[] = Object.freeze<CommandSpec[]>([
  { ...BASE, mode: 'config', path: ['ipv6', 'access-list', '<name>'], args: { name: NAME }, help: 'Create or enter an IPv6 access list', handler: H.acl6Section, allowNo: true, entersMode: 'config-ipv6-acl', sessionEffect: 'enter-mode' },
  ...entries(),
  ...[false, true].map((seq): CommandSpec => ({ ...ENTRY, path: [...(seq ? ['<seq>'] : []), 'remark', '<text>'], args: { ...(seq ? { seq: SEQ } : {}), text: restArg('Comment text', 100) }, help: 'Describe the following entries', handler: H.acl6Remark })),
  { ...ENTRY, path: ['sequence', '<seq>', 'remark', '<text>'], args: { seq: SEQ, text: restArg('Comment text', 100) }, help: 'Describe the following entries', handler: H.acl6Remark },
  ...[false, true].map((keyword): CommandSpec => ({ ...ENTRY, path: [...(keyword ? ['sequence'] : []), '<seq>'], args: { seq: SEQ }, help: 'Remove an entry with no sequence <number>', handler: H.acl6Sequence })),
  { ...BASE, mode: ['config-if', 'config-subif'], path: ['ipv6', 'traffic-filter', '<name>', '<direction>'], args: { name: NAME, direction: choiceArg('Direction', ['in', 'out']) }, help: 'Apply an IPv6 list to routed traffic', handler: H.acl6Apply, allowNo: true, noArgsOptional: true, portRequires: { roles: ['routed', 'wan', 'subif', 'svi', 'virtual', 'tunnel'], mismatch: '% IPv6 traffic filters require a routed interface.' }, fixedArgs: { setting: 'traffic-filter' } },
  { ...BASE, mode: 'config-line', path: ['ipv6', 'access-class', '<name>', 'in'], args: { name: NAME }, help: 'Restrict inbound IPv6 management connections', handler: H.acl6Apply, allowNo: true, fixedArgs: { setting: 'access-class', direction: 'in' } },
  { ...BASE, mode: '@exec', privilege: 1, path: ['show', 'ipv6', 'access-list', '<name>'], args: { name: { ...NAME, optional: true } }, help: 'IPv6 lists, hit counters and implicit neighbor-discovery rules', handler: H.acl6Show, filterable: true },
  { ...BASE, mode: 'priv-exec', path: ['clear', 'ipv6', 'access-list', '<name>'], args: { name: { ...NAME, optional: true } }, help: 'Clear counters on one or all IPv6 access lists', handler: H.acl6Clear },
]);
export const ACL6_DEBUG_CATEGORIES: readonly GrammarDebugCategory[] = Object.freeze([]);
export const ACL6_LITERAL_HELP: Readonly<Record<string, string>> = Object.freeze({ 'traffic-filter': 'IPv6 traffic filtering', sequence: 'Entry sequence number' });
