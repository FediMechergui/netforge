import type { CommandHandler } from '../../contracts/cli.js';
import type { ControlPlaneView } from '../../contracts/process.js';
import type { LoginGuardView } from '../../protocols/login-guard.js';
import { compileQosPolicy } from '../../qos/config.js';
import { CONTROL_HANDLERS as H } from '../grammar/control-plane.js';
import { enterMode, outcomeOf } from './common.js';
import { table } from '../format.js';

const showPolicy: CommandHandler = ctx => {
  const v = ctx.processState('ipv4')?.state.controlPlane as ControlPlaneView | undefined;
  if (!v) return {output: 'No input policy on the control plane.'};
  const title = 'Control plane input policy ' + v.policy;
  if (v.error) return {output: title + ' inactive. ' + v.error};
  return {output: title + '\n' + table([
    ['Class', 'Rate (b/s)', 'Burst (B)', 'Matched', 'Bytes', 'Conform', 'Exceed', 'Dropped', 'Marked'],
    ...v.classes.map(c => [c.name + (c.missing ? ' (missing)' : ''), String(c.rateBps ?? '-'), String(c.burstBytes ?? '-'),
      ...[c.matched, c.bytes, c.conform, c.exceed, c.dropped, c.marked].map(String)]),
  ])};
};
const showLogin: CommandHandler = ctx => {
  const v = ctx.processState('vty')?.state.loginGuard as LoginGuardView | undefined;
  if (!v) return {output: 'Remote login blocking is disabled.'};
  return {output: [
    v.quiet ? 'Quiet mode for ' + v.remaining + ' more seconds' : 'Watching remote logins',
    'Block for ' + v.block + ' seconds after ' + v.attempts + ' failures within ' + v.window + ' seconds',
    'Current failures  ' + v.failures + '    Quiet periods  ' + v.blocks + '    Refused  ' + v.refused,
    'Quiet mode access list  ' + (v.except ?? 'none'),
  ].join('\n')};
};

export const controlHandlers: Readonly<Record<string, CommandHandler>> = {
  [H.controlPlane]: (ctx, _args, no) => {
    const section = ['control-plane'];
    const error = ctx.config(section, no, []);
    if (error) return {error};
    if (!no) enterMode(ctx, 'config-cp', [section]);
    return {};
  },
  [H.controlInput]: (ctx, args, no) => {
    const name = args.name;
    if (no) {
      const current = ctx.running.root.children.find(n => n.key === 'control-plane')?.children.find(n => n.key === 'service-policy');
      if (name && name !== current?.args[1]) return {error: '% That policy is not attached to the control plane.'};
      return outcomeOf(ctx.config(['service-policy', 'input'], true));
    }
    const policy = name && compileQosPolicy(ctx.running, name);
    if (!name || !policy) return {error: '% Create this policy map before attaching it.'};
    if (policy.queueing) return {error: '% Queueing requires an output interface.'};
    return outcomeOf(ctx.config(['service-policy', 'input', name], false));
  },
  [H.showControl]: showPolicy,
  [H.loginBlock]: (ctx, a, no) => outcomeOf(ctx.config(['login', 'block-for', ...(no ? [] :
    [a.block!, 'attempts', a.tries!, 'within', a.window!])], no, [])),
  [H.loginException]: (ctx, a, no) => outcomeOf(ctx.config(['login', 'quiet-mode', 'access-class', ...(no ? [] : [a.list!])], no, [])),
  [H.showLogin]: showLogin,
};
