import type { CommandHandler } from '../../contracts/cli.js';
import type { AaaView } from '../../protocols/aaa.js';
import { AAA_HANDLERS as H } from '../grammar/aaa.js';
import { encodeReversibleSecret, isTaggedSecret, readRecoverableSecret, secretTokens } from '../secrets.js';
import { outcomeOf } from './common.js';
import { table } from '../format.js';

const peer: CommandHandler = (ctx, args, no) => {
  const address = args['address'], raw = args['key'] ?? '';
  if (!address) return {error: '% Specify the peer to remove.'};
  const first = Number(address.split('.')[0]);
  if (first === 0 || first === 127 || first >= 224) return {error: '% Use a unicast RADIUS peer address.'};
  const prefix = ['radius-server', args['kind']!, address];
  if (no) return outcomeOf(ctx.config(prefix, true, []));
  const value = ctx.headless && isTaggedSecret(raw) ? raw : encodeReversibleSecret(raw);
  const decoded = readRecoverableSecret(value);
  if (!decoded || new TextEncoder().encode(decoded).length > 48) return {error: '% Use a training key of 1 to 48 bytes.'};
  const peers = ctx.running.root.children.filter(n => n.key === 'radius-server' && n.args[0] === args['kind']);
  if (peers.length >= 16 && !peers.some(n => n.args[1] === address)) return {error: '% The device supports 16 RADIUS peers per role.'};
  return outcomeOf(ctx.config([...prefix, 'key', ...secretTokens(value)], false, []));
};

const show: CommandHandler = (ctx, args) => {
  const state = ctx.processState('vty')?.state['aaa'] as AaaView | undefined;
  if (!state) return {output: 'Remote AAA is inactive.'};
  const view = args['view'];
  if (view === 'servers') return {output: [
    'Remote AAA ' + (state.enabled ? 'on' : 'off'),
    'Login methods  ' + state.methods.join(' then '),
    'Servers        ' + (state.servers.join(', ') || 'none'),
    'Allowed clients  ' + (state.clients.join(', ') || 'none'),
    'Reply deadline  ' + state.timeout + ' s',
    'Session accounting  ' + (state.accounting ? 'start-stop' : 'off'),
    'Pending  ' + state.pending + '    Discarded  ' + state.discarded,
  ].join('\n')};
  const rows = state.history.filter(row => view === 'history' || (view === 'accounting'
    ? row.operation === 'Start' || row.operation === 'Stop' : row.operation === 'Login' || row.operation === 'Logout'));
  if (!rows.length) return {output: 'No matching AAA records.'};
  return {output: table([['Time (s)', 'User', 'Operation', 'Peer', 'Result', 'Session'],
    ...rows.map(r => [(r.at / 1e9).toFixed(3), r.user, r.operation, r.peer, r.result, r.session ?? '-'])])};
};

export const aaaHandlers: Readonly<Record<string, CommandHandler>> = {
  [H.aaaEnable]: (ctx, _args, no) => outcomeOf(ctx.config(['aaa', 'new-model'], no, [])),
  [H.aaaRemote]: peer,
  [H.aaaTimeout]: (ctx, args, no) => outcomeOf(ctx.config(['radius-server', 'timeout', ...(no ? [] : [args['seconds']!])], no, [])),
  [H.aaaMethods]: (ctx, args, no) => {
    const method = args['method'] === 'local' ? ['local'] : ['group', 'radius', ...(args['fallback'] ? ['local'] : [])];
    return outcomeOf(ctx.config(['aaa', 'authentication', 'login', 'default', ...method], no, []));
  },
  [H.aaaAccounting]: (ctx, _args, no) => outcomeOf(ctx.config(['aaa', 'accounting', 'exec', 'default', 'start-stop', 'group', 'radius'], no, [])),
  [H.aaaShow]: show,
};
