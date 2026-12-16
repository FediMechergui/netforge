import type { CommandCtx, CommandHandler, CommandOutcome } from '../../contracts/cli.js';
import type { PacketPath, ShowSample } from '../../contracts/diagnostics.js';
import { lpmRows, routeEgress } from '../../core/lpm.js';
import { DIAGNOSTIC_HANDLERS } from '../grammar/diagnostics.js';
import { showIpIntBrief, showIpRoute, sortedRouteRows } from './show.js';

const error = (message: string) => ({ error: '% ' + message });
const reply = (failure: string | undefined, output: string) => failure ? error(failure) : { output };
const title = (path: PacketPath) => '#' + path.number + ' PDU ' + path.pdu + ' ' + path.source + ' > ' + path.destination;
function sample(ctx: CommandCtx, args: Record<string, string>): CommandOutcome {
  const destination = args.destination;
  const output = (destination ? showIpRoute : showIpIntBrief)(ctx, args, false).output;
  if (!output || output.length > 16384) return error('Unable to keep this output within the comparison limit.');
  const lines = output.split('\n');
  const command = destination ? 'show ip route ' + destination : 'show ip interface brief';
  const data: ShowSample = { command, at: ctx.now, lines };
  if (destination) {
    const rows = sortedRouteRows(ctx);
    const winner = lpmRows(rows, destination).winner;
    if (winner) data.winner = { prefix: winner.key, nextHop: winner.nextHop,
      iface: routeEgress(rows, destination), discard: !!winner.discard };
  }
  const comparison = ctx.diagnostics!.sample(data, args.op === 'compare');
  if (typeof comparison === 'string') return error(comparison);
  if (!comparison.after) return { output: 'Baseline saved for ' + command + '\n' + output };
  const delta = [...comparison.removed.map(line => '- ' + line), ...comparison.added.map(line => '+ ' + line)];
  return { output: 'Compared ' + command + '\n' + (delta.join('\n') || 'No changes.') };
}

const packetTrace: CommandHandler = (ctx, args) => {
  const store = ctx.diagnostics;
  if (!store) return error('This device does not support packet tracing.');
  switch (args.op) {
    case 'pair': return reply(store.filter({ source: args.source!, destination: args.destination! }), 'IPv4 pair set.');
    case 'port': {
      if (!ctx.ports.has(args.iface!)) return error('Choose an existing interface.');
      return reply(store.filter({ ingress: args.iface! }), 'Ingress interface set.');
    }
    case 'size': return reply(store.resize(Number(args.count)), 'Circular buffer set to ' + args.count + ' packets.');
    case 'start': return reply(store.start(), 'Packet trace started.');
    case 'stop': store.stop(); return { output: 'Packet trace stopped.' };
    case 'clear': store.clear(); return { output: 'Packet trace buffer cleared.' };
    case 'reset': return reply(store.filter(), 'Packet trace conditions cleared.');
    case 'baseline':
    case 'compare': return sample(ctx, args);
  }
  const view = store.view();
  const paths = view?.paths ?? [];
  if (args.op === 'conditions') {
    const condition = view?.condition;
    return { output: [
      'Packet trace ' + (view?.active ? 'running' : 'stopped'),
      'Ingress ' + (condition?.ingress ?? 'any'),
      'IPv4 ' + (condition?.source ? condition.source + ' > ' + condition.destination : 'any'),
      paths.length + '/' + (view?.limit ?? 16) + ' retained, ' + (view?.evicted ?? 0) + ' evicted',
    ].join('\n') };
  }
  if (args.op === 'summary') {
    return { output: paths.map(path => {
      const last = path.steps.at(-1)!;
      return title(path) + ' ' + last.stage + ' ' + (last.reason ?? last.port ?? '');
    }).join('\n') || 'No matching packets captured.' };
  }
  const path = paths.find(p => p.number === Number(args.number));
  if (!path) return error('No retained path has this number.');
  const first = path.steps[0]!.at;
  const lines = path.steps.map(step => '+' + (step.at - first) + ' ns ' + step.stage + ' ' +
    (step.reason ? step.reason + ' ' : '') + step.detail);
  return { output: [title(path), ...lines, ...(path.truncated ? ['Intermediate steps omitted.'] : [])].join('\n') };
};

export const diagnosticHandlers = { [DIAGNOSTIC_HANDLERS.packetTrace]: packetTrace };
