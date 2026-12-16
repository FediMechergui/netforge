import type { CommandCtx, CommandHandler } from '../../contracts/cli.js';
import type { PacketTuple } from '../../contracts/process.js';
import { SEC } from '../../contracts/time.js';
import { MAX_OPERATIONS, parseDelay, parseSchedule, readMonitors } from '../../core/ip-sla.js';
import { evaluatePath, hopStatus, inRange, policyAddress, policyName, readPolicies, type PathDecision } from '../../core/path-policy.js';
import type { MonitorSnapshot } from '../../protocols/ip-sla.js';
import type { IngressPolicy } from '../../protocols/path-policy.js';
import { PATH_HANDLERS as H } from '../grammar/path-control.js';
import { enterMode, outcomeOf, selectedInterface } from './common.js';

const words = (raw?: string) => raw?.trim().split(/\s+/).filter(Boolean) ?? [];
const slaState = (ctx: CommandCtx) => ctx.processState('ipv4')?.state.ipSla as MonitorSnapshot | undefined;
const bindings = (ctx: CommandCtx) => (ctx.processState('ipv4')?.state.policies as ReturnType<IngressPolicy['snapshot']>) ?? [];

const operation: CommandHandler = (ctx, args, no) => {
  const id = Number(args.id);
  const line = ['ip', 'sla', String(id)];
  const { operations } = readMonitors(ctx.running.root);
  if (!no && !operations.has(id) && operations.size >= MAX_OPERATIONS) return { error: '% Maximum number of IP SLA operations reached.' };
  if (no && ctx.running.root.children.some(n => n.key === 'ip' && n.args[0] === 'sla' && n.args[1] === 'schedule' && n.args[2] === String(id))) {
    const error = ctx.config(['ip', 'sla', 'schedule', String(id)], true, []);
    if (error) return { error };
  }
  const error = ctx.config(line, no, []);
  if (!error && !no) enterMode(ctx, 'config-ip-sla', [line]);
  return outcomeOf(error);
};

const schedule: CommandHandler = (ctx, args, no) => {
  const id = Number(args.id);
  const head = ['ip', 'sla', 'schedule', String(id)];
  if (no) return outcomeOf(ctx.config(head, true, []));
  const op = readMonitors(ctx.running.root).operations.get(id);
  if (!op?.target) return { error: '% Configure an ICMP echo operation first.' };
  if (op.timeout > op.frequency * 1000) return { error: '% The timeout in milliseconds exceeds the interval between probes.' };
  const options = words(args.options).map(s => s.toLowerCase());
  if (!parseSchedule(options)) return { error: '% Use [life forever | seconds] start-time now or start-time after hh:mm:ss.' };
  return outcomeOf(ctx.config([...head, ...options], false, []));
};

const echo: CommandHandler = (ctx, args, no) => {
  if (no) return outcomeOf(ctx.config(['icmp-echo'], true));
  if (!policyAddress(args.target)) return { error: '% Give a unicast IPv4 destination.' };
  const line = ['icmp-echo', args.target];
  const [option, value, extra] = words(args.options);
  if (option) {
    if (!value || extra) return { error: '% Use source-interface name or source-ip address.' };
    if (option.toLowerCase() === 'source-interface') {
      const port = ctx.resolvePort(value);
      if (!port) return { error: '% Unknown source interface.' };
      line.push('source-interface', port);
    } else if (option.toLowerCase() === 'source-ip' && policyAddress(value)) line.push('source-ip', value);
    else return { error: '% Use source-interface name or source-ip address.' };
  }
  return outcomeOf(ctx.config(line, false));
};

const parameter: CommandHandler = (ctx, args, no) => {
  const key = args.kind!;
  const id = Number(ctx.context[0]?.[2]);
  const op = readMonitors(ctx.running.root).operations.get(id);
  if (op?.schedule) {
    const timeout = key === 'timeout' ? (no ? 5000 : +args.value!) : op.timeout;
    const frequency = key === 'frequency' ? (no ? 60 : +args.value!) : op.frequency;
    if (timeout > frequency * 1000) return { error: '% The timeout must fit within the probe interval.' };
  }
  return outcomeOf(ctx.config(no ? [key] : [key, String(Number(args.value))], no));
};

export function removeTrack(ctx: CommandCtx, id: number) {
  const node = ctx.running.root.children.find(n => n.key === 'track' && n.args[0] === String(id));
  return node ? outcomeOf(ctx.config(['track', ...node.args], true, [])) : {};
}
const track: CommandHandler = (ctx, args, no) => {
  const id = Number(args.object);
  const head = ['track', String(id)];
  if (no) return removeTrack(ctx, id);
  const line = [...head, 'ip', 'sla', String(Number(args.id)), args.aspect ?? 'state'];
  const old = ctx.running.root.children.find(n => n.key === 'track' && +n.args[0]! === id);
  if (old && old.args.join(' ') !== line.slice(1).join(' ')) {
    const err = ctx.config(['track', ...old.args], true, []);
    if (err) return { error: err };
  }
  const error = ctx.config(line, false, []);
  if (!error) enterMode(ctx, 'config-track', [line]);
  return outcomeOf(error);
};
const delay: CommandHandler = (ctx, args, no) => {
  if (no) return outcomeOf(ctx.config(['delay'], true));
  const options = words(args.options).map(s => s.toLowerCase());
  if (!parseDelay(options)) return { error: '% Use down seconds or up seconds, once each, from 0 to 180.' };
  return outcomeOf(ctx.config(['delay', ...options], false));
};

const routeMap: CommandHandler = (ctx, args, no) => {
  const name = args.name;
  if (!policyName(name)) return { error: '% Use a map name with letters, digits, underscores, periods or hyphens.' };
  const sequence = String(Number(args.sequence ?? '10'));
  const action = args.action ?? 'permit';
  const line = ['route-map', name, action, sequence];
  for (const n of [...ctx.running.root.children]) {
    if (n.key !== 'route-map' || n.args[0] !== name) continue;
    if (!no && n.args[2] === sequence && n.args[1] !== action) return { error: '% Remove the existing clause before changing its action.' };
    if (!no || (args.action && (n.args[1] !== action || n.args[2] !== sequence))) continue;
    const err = ctx.config(['route-map', ...n.args], true, []);
    if (err) return { error: err };
  }
  if (no) return {};
  const error = ctx.config(line, false, []);
  if (!error) enterMode(ctx, 'config-route-map', [line]);
  return outcomeOf(error);
};

const match: CommandHandler = (ctx, args, no) => {
  const lists = words(args.lists);
  if (!no && lists[0]?.toLowerCase() === 'prefix-list') return { error: '% Packet selection requires an access list.' };
  if (!no && (!lists.length || !lists.every(policyName))) return { error: '% Specify IPv4 access list names or numbers.' };
  return outcomeOf(ctx.config(['match', 'ip', 'address', ...(no ? [] : [...new Set(lists)])], no));
};
const nextHop: CommandHandler = (ctx, args, no) => {
  const head = ['set', 'ip', 'next-hop'];
  const options = words(args.options);
  const [keyword, hop, order, tracking, id] = options;
  const verified = keyword?.toLowerCase() === 'verify-availability';
  const clause = ctx.running.root.children.find(n => n.key === 'route-map' && n.args.join(' ') === ctx.context[0]?.slice(1).join(' '));
  if (!clause) return { error: '% Select a route map sequence first.' };
  const sets = clause.children.filter(n => n.key === 'set' && n.args[0] === 'ip' && n.args[1] === 'next-hop');
  if (no && !options.length) {
    for (const n of sets) {
      const err = ctx.config(['set', ...n.args], true);
      if (err) return { error: err };
    }
    return {};
  }
  if (!no && sets.some(n => (n.args[2] === 'verify-availability') !== verified)) return { error: '% Remove the existing next-hop setting first.' };
  if (verified) {
    if (options.length !== 5 || !policyAddress(hop) || !inRange(order, 1, 65535) || tracking?.toLowerCase() !== 'track' || !inRange(id, 1, 500)) {
      return { error: '% Use verify-availability address order track object.' };
    }
    if (!no && sets.some(n => n.args[3] !== hop && n.args[4] === String(+order))) return { error: '% That next-hop order is already in use.' };
    return outcomeOf(ctx.config([...head, 'verify-availability', hop, String(+order), 'track', String(+id)], no));
  }
  if (!options.length || !options.every(policyAddress)) return { error: '% Specify unicast IPv4 next hops.' };
  return outcomeOf(ctx.config([...head, ...options], no));
};

const attach: CommandHandler = (ctx, args, no) => {
  if (!selectedInterface(ctx)) return { error: '% Select an input interface.' };
  const head = ['ip', 'policy', 'route-map'];
  if (no) return outcomeOf(ctx.config(head, true));
  if (!policyName(args.name)) return { error: '% Invalid route map name.' };
  return outcomeOf(ctx.config([...head, args.name], false));
};

const showSla: CommandHandler = (ctx, args) => {
  const lines: string[] = [];
  for (const op of Object.values(slaState(ctx)?.operations ?? {})) {
    if (args.id && op.id !== +args.id) continue;
    lines.push('IP SLA ' + op.id + '  ' + op.status + '  ICMP echo ' + (op.target ?? 'not configured'));
    if (args.view === 'configuration') {
      lines.push('  Source ' + (op.sourcePort ?? op.source ?? 'automatic') + ', data ' + op.size + ' bytes',
        '  Frequency ' + op.frequency + ' s, timeout ' + op.timeout + ' ms, threshold ' + op.threshold + ' ms',
        op.schedule ? '  Life ' + (op.schedule.life === 'forever' ? 'forever' : op.schedule.life + ' s') + ', start delay ' + op.schedule.startIn + ' s' : '  No schedule');
    } else {
      lines.push('  Latest result ' + op.result + (op.rttMs !== undefined ? ', RTT ' + op.rttMs + ' ms' : ''),
        '  Sent ' + op.sent + ', replies ' + op.successes + ', failures ' + op.failures,
        '  Source ' + (op.lastSource ?? 'none') + (op.pending ? ', awaiting reply' : ''));
    }
  }
  return { output: lines.join('\n') || 'No matching IP SLA operations.' };
};

export function slaTrackLines(ctx: CommandCtx, requested?: number): string[] {
  return Object.values(slaState(ctx)?.tracks ?? {}).filter(t => requested === undefined || requested === t.id).map(t =>
    'Track ' + t.id + '  IP SLA ' + t.operation + ' ' + t.mode + '  ' + t.status +
    '\n  Delay down ' + t.down + ' s, up ' + t.up + ' s, changes ' + t.changes +
    (t.pending && t.due !== undefined ? '\n  Pending ' + t.pending + ' in ' + Math.ceil((t.due - ctx.now) / SEC) + ' s' : ''));
}

function currentTrack(ctx: CommandCtx) {
  const config = readMonitors(ctx.running.root);
  const state = slaState(ctx);
  return (id: number) => {
    const port = config.interfaces.get(id);
    return port ? ctx.ports.get(port)?.operUp === true : state?.tracks[id]?.status === 'Up';
  };
}
const showMap: CommandHandler = (ctx, args) => {
  const lines: string[] = [];
  const up = currentTrack(ctx);
  for (const [name, clauses] of readPolicies(ctx.running).maps) {
    if (args.name && args.name !== name) continue;
    for (const c of clauses) {
      lines.push('route-map ' + name + ' ' + c.action + ' ' + c.sequence,
        c.lists.length ? '  Match IPv4 access lists ' + c.lists.join(' ') : '  Match all packets');
      for (const hop of c.choices) {
        const s = hopStatus(ctx.ports, hop, up);
        lines.push('  Next hop ' + hop.address + ' order ' + hop.order +
          (hop.track ? ' track ' + hop.track + (s.up ? ' Up' : ' Down') : '') + ' via ' + (s.iface ?? 'no adjacent interface'));
      }
    }
  }
  return { output: lines.join('\n') || 'No matching route maps.' };
};

function describe(d: PathDecision) {
  const lines: string[] = [];
  for (const s of d.trail) {
    lines.push('  Sequence ' + s.sequence + ' ' + s.action + (s.matched ? ' matched' : ' skipped'));
    for (const list of s.lists) lines.push('    ACL ' + list.name + ' ' + list.result + (list.entry ? ' at ' + list.entry : ''));
    for (const h of s.choices) lines.push('    ' + h.address + (h.track ? ' track ' + h.track : '') + ' ' + h.status);
  }
  lines.push(d.nextHop ? '  Policy next hop ' + d.nextHop + ' via ' + d.iface : '  Normal routing (' + d.reason + ')');
  return lines;
}

const showPolicy: CommandHandler = ctx => {
  const lines: string[] = [];
  for (const b of bindings(ctx)) {
    lines.push(b.port + ' route-map ' + b.name + '  policy ' + b.steered + ', normal ' + b.fallback);
    if (b.last && b.packet) lines.push('  Last packet ' + b.packet.src + ' to ' + b.packet.dst, ...describe(b.last));
  }
  return { output: lines.join('\n') || 'No ingress policies are applied.' };
};
const testPolicy: CommandHandler = (ctx, args) => {
  const port = ctx.resolvePort(args.iface!);
  const binding = bindings(ctx).find(b => b.port === port);
  if (!binding) return { error: '% No route map on this input interface.' };
  const [proto = 'icmp', src, dst, extra] = words(args.options);
  const common = { family: 4 as const, src: args.src!, dst: args.dst! };
  let tuple: PacketTuple;
  if (proto === 'icmp' && !src) tuple = { ...common, proto: 1, icmpType: 8, icmpCode: 0 };
  else if ((proto === 'tcp' || proto === 'udp') && inRange(src, 0, 65535) && inRange(dst, 0, 65535) && !extra)
    tuple = { ...common, proto: proto === 'tcp' ? 6 : 17, srcPort: +src, dstPort: +dst };
  else return { error: '% Use icmp or tcp/udp with both port numbers.' };
  const up = currentTrack(ctx);
  const d = evaluatePath(readPolicies(ctx.running), binding.name, tuple, ctx.clock(), hop => hopStatus(ctx.ports, hop, up));
  return { output: ['Input ' + port + ' route-map ' + d.name, ...describe(d)].join('\n') };
};

export const pathHandlers: Readonly<Record<string, CommandHandler>> = {
  [H.slaOperation]: operation, [H.slaSchedule]: schedule, [H.slaEcho]: echo, [H.slaNumber]: parameter,
  [H.slaTrack]: track, [H.trackDelay]: delay, [H.routeMap]: routeMap, [H.policyMatch]: match,
  [H.policySet]: nextHop, [H.ipPolicy]: attach, [H.showSla]: showSla, [H.showRouteMap]: showMap,
  [H.showPolicy]: showPolicy, [H.testPolicy]: testPolicy,
};
