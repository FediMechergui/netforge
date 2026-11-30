/** IPv6 ACL commands, backed by the same parsed lists and counters used by packet filtering. */
import type { CommandCtx, CommandHandler } from '../../contracts/cli.js';
import type { ConfigNode } from '../../contracts/config.js';
import type { AclRow } from '../../contracts/tables.js';
import { acl6EntryText, parseAcl6Entry, readAcls6, ACL6_IMPLICIT_TAIL } from '../../core/acl6.js';
import { configTextLinesOf } from '../config-text.js';
import { ACL6_HANDLERS as H } from '../grammar/acl6.js';
import { enterMode, outcomeOf, selectedInterface } from './common.js';

function section(ctx: CommandCtx): { name: string; node?: ConfigNode } | undefined {
  const c = ctx.context.at(-1);
  if (c?.[0] !== 'ipv6' || c[1] !== 'access-list' || c[2] === undefined) return undefined;
  return { name: c[2], node: ctx.running.root.children.find((n) => n.key === 'ipv6' && n.args[0] === 'access-list' && n.args[1] === c[2]) };
}
const enter: CommandHandler = (ctx, args, negate) => {
  const line = ['ipv6', 'access-list', args['name']!];
  const error = ctx.config(line, negate, []);
  if (error !== undefined) return { error };
  if (!negate) enterMode(ctx, 'config-ipv6-acl', [line]);
  return {};
};
function remove(ctx: CommandCtx, seq: string) {
  const selected = section(ctx);
  if (selected === undefined) return { error: '% Select an IPv6 access list first.' };
  if (!readAcls6(ctx.running).get(selected.name)?.entries.some((e) => e.seq === Number(seq)) && !selected.node?.children.some((n) => n.seq === Number(seq))) return { error: `% No entry has sequence ${seq}.` };
  return outcomeOf(ctx.config([seq], true));
}
const sequence: CommandHandler = (ctx, args, negate) => negate ? remove(ctx, args['seq']!) : { error: '% Supply an entry, or use no sequence <number> to remove it.' };
const address = (args: Record<string, string>, side: string): string[] => args[`${side}Form`] === 'any' ? ['any'] : args[`${side}Form`] === 'host' ? ['host', args[side]!] : [args[`${side}Prefix`]!];
const ports = (args: Record<string, string>, side: string): string[] => args[`${side}Form`] === 'op' ? [args[`${side}Op`]!, args[side]!] : args[`${side}Form`] === 'range' ? ['range', args[side]!, args[`${side}High`]!] : [];
const entry: CommandHandler = (ctx, args, negate) => {
  const selected = section(ctx);
  if (selected === undefined) return { error: '% Select an IPv6 access list first.' };
  const seq = args['seq'];
  if (negate && seq !== undefined) return remove(ctx, seq);
  const tokens = [args['action']!, args['protocol']!, ...address(args, 'src'), ...ports(args, 'sport'), ...address(args, 'dst'), ...ports(args, 'dport')];
  if (args['established'] !== undefined) tokens.push('established');
  if (args['icmp'] !== undefined) tokens.push(args['icmp']);
  if (args['icmpType'] !== undefined) tokens.push(args['icmpType'], args['icmpCode']!);
  if (args['log'] !== undefined) tokens.push('log');
  if (args.dynamicTerm !== undefined) tokens.push(args.dynamicTerm, ...(args.dynamicTail ?? '').trim().split(/\s+/));
  const parsed = parseAcl6Entry(tokens);
  if (parsed === undefined) return { error: '% Invalid IPv6 access-list entry or port range.' };
  const text = acl6EntryText(parsed), list = readAcls6(ctx.running).get(selected.name);
  if (!negate && seq !== undefined) {
    if (list?.entries.some((e) => e.seq === Number(seq)) || selected.node?.children.some((n) => n.seq === Number(seq))) return { error: `% Sequence ${seq} is already occupied.` };
    if (list?.entries.some((e) => e.text === text)) return { error: '% This entry already exists.' };
  }
  return outcomeOf(ctx.config([...(seq === undefined || negate ? [] : [seq]), ...text.split(' ')], negate));
};
const remark: CommandHandler = (ctx, args, negate) => {
  const selected = section(ctx);
  if (selected === undefined) return { error: '% Select an IPv6 access list first.' };
  const seq = args['seq'];
  if (negate && seq !== undefined) return remove(ctx, seq);
  if (!negate && seq !== undefined && (selected.node?.children.some((n) => n.seq === Number(seq)) || readAcls6(ctx.running).get(selected.name)?.entries.some((e) => e.seq === Number(seq)))) return { error: `% Sequence ${seq} is already occupied.` };
  return outcomeOf(ctx.config([...(seq === undefined ? [] : [seq]), 'remark', args['text']!], negate));
};
const apply: CommandHandler = (ctx, args, negate) => {
  const setting = args['setting']!, name = args['name'], dir = args['direction'];
  if (setting === 'access-class' && !ctx.context.some((c) => c[0] === 'line' && c[1] === 'vty')) return { error: '% IPv6 access-class applies to VTY lines only.' };
  if (setting === 'traffic-filter' && selectedInterface(ctx) === undefined) return { error: '% Select a routed interface first.' };
  const existing = configTextLinesOf(ctx.running.root).filter((l) => !l.negate && JSON.stringify(l.context) === JSON.stringify(ctx.context) && l.tokens[0] === 'ipv6' && l.tokens[1] === setting);
  for (const l of existing) {
    if (dir !== undefined && l.tokens[3] !== dir || negate && name !== undefined && l.tokens[2] !== name) continue;
    const error = ctx.config(l.tokens.slice(), true); if (error !== undefined) return { error };
  }
  if (negate) return {};
  if (name === undefined || dir === undefined) return { error: '% Supply a list name and direction.' };
  const error = ctx.config(['ipv6', setting, name, dir], false);
  if (error !== undefined) return { error };
  return readAcls6(ctx.running).has(name) ? {} : { output: `IPv6 list ${name} is not defined; traffic is permitted until entries are configured.` };
};
const show: CommandHandler = (ctx, args) => {
  const lists = [...readAcls6(ctx.running).values()].filter((l) => args['name'] === undefined || l.name === args['name']);
  if (lists.length === 0) return { output: args['name'] === undefined ? 'No IPv6 access list is configured.' : `No IPv6 access list named ${args['name']} is configured.` };
  const counters = ctx.tables.get<AclRow>('acl')?.rows().filter((r) => r.family === 6) ?? [];
  return { output: lists.map((list) => {
    const lines = [`IPv6 access list ${list.name}`];
    for (const [index, e] of list.entries.entries()) {
      for (const r of list.remarks.filter((r) => r.before === index)) lines.push(`    remark ${r.text}`);
      const hits = counters.find((r) => r.list === list.name && r.seq === e.seq)?.matches ?? 0;
      lines.push(`    ${e.seq} ${e.text}${hits === 0 ? '' : ` (${hits} matches)`}`);
    }
    for (const r of list.remarks.filter((r) => r.before === list.entries.length)) lines.push(`    remark ${r.text}`);
    for (const tail of ACL6_IMPLICIT_TAIL) lines.push(`    ${tail.text} (implicit)`);
    return lines.join('\n');
  }).join('\n\n') };
};
const clear: CommandHandler = (ctx, args) => {
  if (args['name'] !== undefined && !readAcls6(ctx.running).has(args['name'])) return { error: `% No IPv6 access list named ${args['name']}.` };
  ctx.request('acl', { kind: 'acl.clear', family: 6, ...(args['name'] === undefined ? {} : { list: args['name'] }) });
  return {};
};
export const acl6Handlers: Readonly<Record<string, CommandHandler>> = { [H.acl6Section]: enter, [H.acl6Entry]: entry, [H.acl6Remark]: remark, [H.acl6Sequence]: sequence, [H.acl6Apply]: apply, [H.acl6Show]: show, [H.acl6Clear]: clear };
