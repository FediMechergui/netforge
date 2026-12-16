import type { CommandHandler } from '../../contracts/cli.js';
import { readKeyChains } from '../key-chain-config.js';
import { parseKeyLifetime, selectKeys, usableKey, validChainName } from '../../core/key-chain.js';
import { enterMode, outcomeOf } from './common.js';
import { recoverablePasswordTokens } from './wan.js';

export const keyChain: CommandHandler = (ctx, args, negate) => {
  const name = args['name'] ?? '';
  if (!validChainName(name)) return { error: '% Invalid key chain name.' };
  const line = ['key', 'chain', name];
  const error = ctx.config(line, negate, []);
  if (error) return { error };
  if (!negate) enterMode(ctx, 'config-keychain', [line]);
  return {};
};

export const chainKey: CommandHandler = (ctx, args, negate) => {
  const chain = ctx.context[0];
  if (chain?.[0] !== 'key' || chain[1] !== 'chain') return { error: '% Select a key chain first.' };
  const line = ['key', String(Number(args['id']))];
  const error = ctx.config(line, negate);
  if (error) return { error };
  if (!negate) enterMode(ctx, 'config-keychain-key', [chain, line]);
  return {};
};

export const chainValue: CommandHandler = (ctx, args, negate) => {
  if (ctx.context.length !== 2 || ctx.context[1]?.[0] !== 'key') return { error: '% Select a key first.' };
  const kind = args['kind']!;
  if (negate) return outcomeOf(ctx.config([kind], true));
  const value = args['value'];
  if (!value) return { error: '% Supply a value.' };
  if (kind === 'key-string') return outcomeOf(ctx.config([kind, ...recoverablePasswordTokens(ctx, value)], false));
  if (kind === 'cryptographic-algorithm') return outcomeOf(ctx.config([kind, value], false));
  const lifetime = parseKeyLifetime(value);
  if (!lifetime) return { error: '% Use [local] hh:mm:ss day month year followed by infinite, duration seconds, or a later date and time.' };
  return outcomeOf(ctx.config([kind, ...lifetime.text.split(' ')], false));
};

export const showKeyChain: CommandHandler = (ctx, args) => {
  const out: string[] = [];
  const clock = ctx.clock();
  for (const [name, entries] of readKeyChains(ctx.running.root)) {
    if (args['name'] && args['name'] !== name) continue;
    const { send, receive } = selectKeys(entries, clock);
    out.push('Key chain ' + name);
    for (const key of entries) {
      out.push('  Key ' + key.id + '  ' + (key.algorithm ?? 'no algorithm') + (usableKey(key) ? '' : ' (incomplete or invalid)'));
      out.push('    Send    ' + (key.send?.text ?? 'always'));
      out.push('    Accept  ' + (key.accept?.text ?? 'always'));
    }
    out.push('  Sending key ' + (send?.id ?? 'none') + ', accepting ' + ([...receive.keys()].join(', ') || 'none'));
  }
  return { output: out.length ? out.join('\n') : 'No matching key chain.' };
};
