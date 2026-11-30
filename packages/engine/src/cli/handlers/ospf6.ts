/** OSPFv3 configuration and live-state verification (P3c S6). */
import { ipv4ToU32 } from '../../contracts/addr.js';
import { CLI_MESSAGES, type CommandCtx, type CommandHandler } from '../../contracts/cli.js';
import type { Ospf6InterfaceRow, Ospf6LsaRow, Ospf6NeighborRow, Ospf6StateView } from '../../contracts/tables.js';
import { SEC } from '../../contracts/time.js';
import { parseOspfArea } from '../../protocols/ospf/config.js';
import { ipv6RoutingEnabled, ospf6Section, readOspf6Config } from '../../protocols/ospf/config-v6.js';
import { ospf6LsaText } from '../../pdu/codecs/ospf6.js';
import { configTextLinesOf } from '../config-text.js';
import { fmtDuration, fmtSince, table } from '../format.js';
import { OSPF6_HANDLERS as H } from '../grammar/ospf6.js';
import { enterMode, fillTemplate, globalContext, MSG_NO_INTERFACE_SELECTED, outcomeOf, selectedInterface } from './common.js';

export const MSG_NO_OSPF6 = 'No OSPFv3 process is configured.';
const SELECT = '% Select the OSPFv3 process first (ipv6 router ospf <process>).';
const selected = (ctx: CommandCtx): boolean => ctx.context.at(-1)?.slice(0, 3).join(' ') === 'ipv6 router ospf';
const state = (ctx: CommandCtx): Ospf6StateView | undefined => ctx.processState('ospfv3')?.state as unknown as Ospf6StateView | undefined;
const ifaces = (ctx: CommandCtx): Ospf6InterfaceRow[] => ctx.tables.get<Ospf6InterfaceRow>('ospf6-interfaces')?.rows() ?? [];
const neighbors = (ctx: CommandCtx): Ospf6NeighborRow[] => ctx.tables.get<Ospf6NeighborRow>('ospf6-neighbors')?.rows() ?? [];

const router: CommandHandler = (ctx, args, no) => {
  const pid = String(Number(args.pid)), existing = ospf6Section(ctx.running.root);
  const line = ['ipv6', 'router', 'ospf', pid];
  if (no) return existing?.args[2] === pid ? outcomeOf(ctx.config(line, true, globalContext())) : {};
  if (existing !== undefined && existing.args[2] !== pid) return { error: fillTemplate(CLI_MESSAGES.ospf6OneProcess, { pid: existing.args[2] ?? '' }) };
  if (!ipv6RoutingEnabled(ctx.running.root)) return { error: CLI_MESSAGES.ospf6NeedsUnicastRouting };
  const error = ctx.config(line, false, globalContext());
  if (error !== undefined) return { error };
  enterMode(ctx, 'config-rtr', [line]);
  return {};
};
const routerId: CommandHandler = (ctx, args, no) => {
  if (!selected(ctx)) return { error: SELECT };
  if (no) return outcomeOf(ctx.config(['router-id'], true));
  if (args.id === '0.0.0.0') return { error: '% 0.0.0.0 cannot be a router ID.' };
  const error = ctx.config(['router-id', args.id!], false);
  if (error !== undefined) return { error };
  const running = state(ctx)?.process;
  return running !== undefined && running.routerId !== args.id ? { output: 'The new router ID takes effect after "clear ipv6 ospf process" or a reload.' } : {};
};
const passive: CommandHandler = (ctx, args, no) => {
  if (!selected(ctx)) return { error: SELECT };
  const children = ospf6Section(ctx.running.root)?.children ?? [];
  if (args.default !== undefined) {
    const error = ctx.config(['passive-interface', 'default'], no);
    if (error !== undefined) return { error };
    if (no) for (const n of children.filter((n) => n.key === 'no' && n.args[0] === 'passive-interface')) {
      const e = ctx.config(['no', ...n.args], true); if (e !== undefined) return { error: e };
    }
    return {};
  }
  const port = args.iface!;
  if (!no || children.some((c) => c.key === 'passive-interface' && c.args[0] === 'default')) return outcomeOf(ctx.config(['passive-interface', port], no));
  if (!children.some((c) => c.key === 'passive-interface' && c.args[0] === port)) return {};
  const error = ctx.config(['passive-interface', port], true);
  return error === undefined ? outcomeOf(ctx.config(['no', 'passive-interface', port], true)) : { error };
};
const simpleRouter = (tokens: readonly string[], arg: string): CommandHandler => (ctx, args, no) => !selected(ctx) ? { error: SELECT }
  : outcomeOf(ctx.config(no ? [...tokens] : [...tokens, args[arg]!], no));
const iface: CommandHandler = (ctx, args, no) => {
  const port = selectedInterface(ctx);
  if (port === undefined) return { error: MSG_NO_INTERFACE_SELECTED };
  if (args.setting === 'area') {
    if (no) {
      const line = configTextLinesOf(ctx.running.root).find((l) => !l.negate && l.context.at(-1)?.[1] === port && l.tokens[0] === 'ipv6' && l.tokens[1] === 'ospf' && l.tokens[3] === 'area');
      return line === undefined || args.pid !== undefined && line.tokens[2] !== String(Number(args.pid)) ? {} : outcomeOf(ctx.config(line.tokens, true));
    }
    if (parseOspfArea(args.area) === undefined) return { error: '% Expected an area number or dotted area ID.' };
    return outcomeOf(ctx.config(['ipv6', 'ospf', String(Number(args.pid)), 'area', args.area!], false));
  }
  return outcomeOf(ctx.config(no ? ['ipv6', 'ospf', args.setting!] : ['ipv6', 'ospf', args.setting!, args.value!], no));
};

const show: CommandHandler = (ctx) => {
  const cfg = readOspf6Config(ctx.running).process;
  if (cfg === undefined) return { output: MSG_NO_OSPF6 };
  const s = state(ctx), p = s?.process;
  const lines = [`OSPFv3 process ${cfg.pid}, router ID ${p?.routerId ?? cfg.routerId ?? 'not chosen yet'}`];
  if (p === undefined) lines.push(`  The process is down.${ipv6RoutingEnabled(ctx.running.root) ? '' : ' IPv6 unicast routing is disabled.'}`);
  if (p?.configuredRouterId !== undefined) lines.push(`  Router ID ${p.configuredRouterId} is configured for the next restart`);
  lines.push(`  Reference bandwidth ${cfg.referenceBandwidthMbps} Mb/s; up to ${cfg.maximumPaths} equal-cost paths`);
  if (s !== undefined) lines.push(`  Shortest-path calculation: ${s.spf.runs} runs; ${s.spf.lastAt === undefined ? 'never run' : `last run ${fmtSince(s.spf.lastAt, ctx.now)} ago`}${s.spf.nextAt === undefined ? '' : `; next in ${fmtDuration(Math.max(0, s.spf.nextAt - ctx.now))}`}`);
  for (const area of [...new Set(ifaces(ctx).map((i) => i.area))].sort((a, b) => ipv4ToU32(a) - ipv4ToU32(b))) {
    const ports = new Set(ifaces(ctx).filter((i) => i.area === area).map((i) => i.port));
    lines.push(`  Area ${area}${area === '0.0.0.0' ? ' (backbone)' : ''}: ${ports.size} interfaces, ${neighbors(ctx).filter((n) => ports.has(n.port) && n.state === 'full').length} fully adjacent neighbors`);
  }
  return { output: lines.join('\n') };
};
const showNeighbors: CommandHandler = (ctx, args) => {
  const rows = neighbors(ctx), s = state(ctx);
  if (rows.length === 0) return { output: 'No OSPFv3 neighbor has been heard yet.' };
  const dead = (r: Ospf6NeighborRow): string => fmtDuration(Math.max(0, (s?.neighbors.find((n) => n.port === r.port && n.routerId === r.routerId)?.deadAt ?? r.deadAt) - ctx.now));
  if (args.detail !== undefined) return { output: rows.map((r) => [
    `Neighbor ${r.routerId}, link-local address ${r.linkLocal}`, `  On ${r.port}, interface ID ${r.ifaceId}, priority ${r.priority}`,
    `  State ${r.state.toUpperCase()}, role ${r.role}; dead in ${dead(r)}`,
    `  Retransmission queue: ${s?.neighbors.find((n) => n.port === r.port && n.routerId === r.routerId)?.retransmitQueue ?? 0}`,
  ].join('\n')).join('\n\n') };
  return { output: table([['Neighbor ID', 'Pri', 'State', 'Dead in', 'Interface ID', 'Interface', 'Link-local address'], ...rows.map((r) => [r.routerId, String(r.priority), `${r.state.toUpperCase()}/${r.role}`, dead(r), String(r.ifaceId), r.port, r.linkLocal])]) };
};
const showInterfaces: CommandHandler = (ctx, args) => {
  const rows = ifaces(ctx).filter((i) => args.iface === undefined || i.port === args.iface);
  if (rows.length === 0) return { output: args.iface === undefined ? 'No interface runs OSPFv3 yet.' : `${args.iface} does not run OSPFv3.` };
  if (args.brief !== undefined) return { output: table([['Interface', 'Area', 'ID', 'Cost', 'State', 'Neighbors'], ...rows.map((r) => [r.port, r.area, String(r.ifaceId), String(r.cost), r.state.toUpperCase(), String(neighbors(ctx).filter((n) => n.port === r.port).length)])]) };
  return { output: rows.map((r) => [
    `${r.port}: ${r.state.toUpperCase()}, area ${r.area}`, `  Interface ID ${r.ifaceId}, link-local address ${r.linkLocal}`,
    `  Network type ${r.type.toUpperCase()}, cost ${r.cost}, priority ${r.priority}`,
    `  Hello ${r.hello} s, dead ${r.dead} s${r.passive ? '; passive (no hellos)' : ''}`, `  Designated router ${r.dr}, backup ${r.bdr}`,
    ...(r.rejected === undefined ? [] : [`  Last refused hello: ${r.rejected}`]),
  ].join('\n')).join('\n\n') };
};
const showDatabase: CommandHandler = (ctx, args) => {
  const kinds: Readonly<Record<string, number>> = { router: 0x2001, network: 0x2002, link: 8, prefix: 0x2009, 'inter-area prefix': 0x2003, 'inter-area router': 0x2004, external: 0x4005 };
  const rows = (ctx.tables.get<Ospf6LsaRow>('ospf6-lsdb')?.rows() ?? []).filter((r) => args.kind === undefined || r.lsType === kinds[args.kind]).sort((a, b) => (a.scope < b.scope ? -1 : a.scope > b.scope ? 1 : 0) || a.lsType - b.lsType || a.lsId - b.lsId || ipv4ToU32(a.advRouter) - ipv4ToU32(b.advRouter));
  if (rows.length === 0) return { output: 'The OSPFv3 database holds no LSA of this kind yet.' };
  const age = (r: Ospf6LsaRow): number => Math.min(3600, r.age + Math.max(0, Math.floor((ctx.now - r.updatedAt) / SEC)));
  if (args.kind === undefined) return { output: table([['Scope', 'Type', 'Link-state ID', 'Advertising router', 'Age', 'Sequence'], ...rows.map((r) => [r.scope, ospf6LsaText(r.lsType), String(r.lsId), r.advRouter, String(age(r)), `0x${r.seq.toString(16)}`])]) };
  return { output: rows.map((r) => [
    `${ospf6LsaText(r.lsType)} LSA ${r.lsId}, advertising router ${r.advRouter}, scope ${r.scope}`,
    `  Age ${age(r)} s, sequence 0x${r.seq.toString(16)}, checksum 0x${r.checksum.toString(16).padStart(4, '0')}`,
    ...(r.ref === undefined ? [] : [`  References ${ospf6LsaText(r.ref.lsType)} ${r.ref.lsId} from ${r.ref.advRouter}`]),
    ...(r.linkLocal === undefined ? [] : [`  Link-local address ${r.linkLocal}`]),
    ...(r.flags === undefined ? [] : [`  Router flags: ${[r.flags.b ? 'ABR' : '', r.flags.e ? 'ASBR' : '', r.flags.v ? 'virtual-link' : ''].filter(Boolean).join(', ') || 'none'}`]),
    ...(r.destRouterId === undefined ? [] : [`  Destination router ${r.destRouterId}, metric ${r.metric}`]),
    ...(r.external === undefined ? [] : [`  External type ${r.external.e2 ? 2 : 1}, metric ${r.metric}${r.external.forward === undefined ? '' : `, forwarding address ${r.external.forward}`}${r.external.tag === undefined ? '' : `, tag ${r.external.tag}`}`]),
    ...(r.attached === undefined ? [] : [`  Attached routers: ${r.attached.join(', ')}`]),
    ...(r.links ?? []).map((l) => `  Link ${l.type}: interface ${l.ifaceId}, neighbor ${l.nbrRouterId} interface ${l.nbrIfaceId}, metric ${l.metric}`),
    ...(r.prefixes ?? []).map((p) => `  Prefix ${p.prefix}/${p.prefixLen}, metric ${p.metric}`),
  ].join('\n')).join('\n\n') };
};
const clear: CommandHandler = (ctx) => ospf6Section(ctx.running.root) === undefined ? { output: MSG_NO_OSPF6 } : {
  ask: { request: { kind: 'confirm', prompt: 'Restart OSPFv3 and drop its neighbors? [no]: ' }, resume(rctx, answer) {
    if (!/^y(?:es)?$/i.test(answer.trim())) return { output: 'Nothing was restarted.' };
    rctx.request('ospfv3', { kind: 'ospfv3.clear', session: rctx.session.id });
    return {};
  } },
};

export const ospf6Handlers: Record<string, CommandHandler> = {
  [H.ospf6Router]: router, [H.ospf6RouterId]: routerId, [H.ospf6Passive]: passive,
  [H.ospf6AutoCost]: simpleRouter(['auto-cost', 'reference-bandwidth'], 'mbps'), [H.ospf6Paths]: simpleRouter(['maximum-paths'], 'paths'),
  [H.ospf6Iface]: iface, [H.ospf6Show]: show, [H.ospf6Protocols]: show,
  [H.ospf6Neighbors]: showNeighbors, [H.ospf6Interfaces]: showInterfaces, [H.ospf6Database]: showDatabase, [H.ospf6Clear]: clear,
};
