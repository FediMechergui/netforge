import type { CommandHandler } from '../../contracts/cli.js';
import { FTP_HANDLERS as H } from '../grammar/ftp.js';
import { outcomeOf } from './common.js';

export const ftpHandlers: Readonly<Record<string, CommandHandler>> = {
  [H.ftpService]: (ctx, args) => outcomeOf(ctx.config(['service','ftp',args.state!], false, [])),
  [H.ftpAccount]: (ctx, args) => {
    const remove = args.revoke === 'yes';
    const tokens = ['ftp-user',args.user!];
    if (!remove) tokens.push(args.password!,args.access!);
    return outcomeOf(ctx.config(tokens, remove, []));
  },
  [H.ftpTransfer]: (ctx, args) => {
    const session = ctx.session.id;
    const op = args.op === 'list' ? 'list' : args.op === 'get' ? 'get' : 'put';
    ctx.block({process: 'ftp-client', abort: {kind: 'job.abort', session}, label: 'ftp'});
    ctx.request('ftp-client', {kind: 'ftp.transfer', session, token: 'ftp:' + session + '@' + ctx.now, op,
      server: args.server!, user: args.user!, password: args.password!, remote: args.remote ?? '', local: args.local ?? ''});
    return {};
  },
};
