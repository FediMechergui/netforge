import type { CommandHandler } from '../../contracts/cli.js';
import { evaluatePrefixList, prefixRuleTokens, readIpv4Prefix, readPrefixLists, readPrefixRule, validPrefixListName, validSequence } from '../../core/prefix-list.js';
import { globalContext, outcomeOf } from './common.js';

export const ipPrefixList: CommandHandler = (ctx, args, negate) => {
  const name = args['name'] ?? '';
  if (!validPrefixListName(name)) return { error: '% Invalid prefix list name.' };
  const head = ['ip', 'prefix-list', name];
  const rules = readPrefixLists(ctx.running.root).get(name) ?? [];
  const tail = (args['entry'] ?? '').trim().toLowerCase();
  const parts = tail ? tail.split(/\s+/) : [];
  if (negate && (parts.length === 0 || (parts.length === 2 && parts[0] === 'seq'))) {
    if (parts.length && !validSequence(parts[1]!)) return { error: '% Invalid sequence.' };
    for (const rule of rules) {
      if (parts.length && rule.sequence !== Number(parts[1])) continue;
      const error = ctx.config([...head, ...prefixRuleTokens(rule)], true, globalContext());
      if (error) return { error };
    }
    return {};
  }
  const automatic = (rules.at(-1)?.sequence ?? 0) + 5;
  const rule = readPrefixRule(parts, negate ? 1 : automatic);
  if (!rule) return { error: '% Use [seq N] permit|deny NETWORK/LENGTH [ge MIN] [le MAX] with a network address and valid lengths.' };
  const tokens = prefixRuleTokens(rule);
  const equivalent = rules.find(old => prefixRuleTokens(old).slice(2).join(' ') === tokens.slice(2).join(' '));
  if (negate) {
    if (!equivalent || (parts[0] === 'seq' && rule.sequence !== equivalent.sequence)) return {};
    return outcomeOf(ctx.config([...head, ...prefixRuleTokens(equivalent)], true, globalContext()));
  }
  if (equivalent && (parts[0] !== 'seq' || rule.sequence === equivalent.sequence)) return {};
  if (rules.some(old => old.sequence === rule.sequence)) return { error: '% Sequence already used. Remove it before replacing the entry.' };
  if (equivalent) return { error: '% That rule already has sequence ' + equivalent.sequence + '.' };
  return outcomeOf(ctx.config([...head, ...tokens], false, globalContext()));
};

export const showIpPrefixList: CommandHandler = (ctx, args) => {
  const lists = readPrefixLists(ctx.running.root);
  const name = args['name'];
  const lines: string[] = [];
  for (const [key, rules] of lists) {
    if (name && key !== name) continue;
    lines.push('ip prefix-list ' + key + ': ' + rules.length + (rules.length === 1 ? ' entry' : ' entries'));
    if (!args['prefix']) {
      for (const rule of rules) lines.push('  ' + prefixRuleTokens(rule).join(' '));
    } else {
      const route = readIpv4Prefix(args['prefix']);
      if (!route) return { error: '% Supply a network in A.B.C.D/L notation.' };
      const verdict = evaluatePrefixList(rules, route);
      lines.push('  Evaluated sequences: ' + verdict.examined.join(', '));
      lines.push('  ' + args['prefix'] + ': ' + (verdict.sequence === undefined ? 'implicit deny' : verdict.action + ' at sequence ' + verdict.sequence));
    }
  }
  return { output: lines.length ? lines.join('\n') : 'No matching IPv4 prefix list.' };
};
