/** Local SPAN commands use the packet path's session reader. */
import type { CommandCtx, CommandHandler } from '../../contracts/cli.js';
import { parseVlanRanges } from '../../core/vlan-list.js';
import { readSpanSessions, spanInterfaceList, spanSessionActive, SPAN_MAX_SESSIONS, type SpanSession, type SpanDirection } from '../../protocols/l2/span.js';
import { MONITOR_HANDLERS as H } from '../grammar/monitor.js';
import { configTextLinesOf } from '../config-text.js';
import { outcomeOf } from './common.js';
function store(ctx: CommandCtx, s: SpanSession): string | undefined {
  const head = ['monitor', 'session', String(s.id)];
  const lines = s.sources.map((p) => [...head, 'source', 'interface', p.port, p.direction]);
  if (s.vlans.length > 0) lines.push([...head, 'source', 'vlan', s.vlans.join(','), 'rx']);
  if (s.destination !== undefined) lines.push([...head, 'destination', 'interface', s.destination, ...(s.replicate ? ['encapsulation', 'replicate'] : [])]);
  const old = configTextLinesOf(ctx.running.root)
    .filter((line) => line.context.length === 0 && !line.negate && line.tokens[0] === 'monitor' && line.tokens[1] === 'session' && Number(line.tokens[2]) === s.id)
    .map((line) => [...line.tokens]);
  const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((word, index) => word === b[index]);
  // Keep an unchanged destination installed throughout source changes: removing it even briefly rejoins STP.
  for (const line of old.filter((line) => !lines.some((next) => same(line, next)))) {
    const error = ctx.config(line, true, []); if (error !== undefined) return error;
  }
  for (const line of lines.filter((line) => !old.some((previous) => same(line, previous)))) {
    const error = ctx.config(line, false, []); if (error !== undefined) return error;
  }
  return undefined;
}
const configure: CommandHandler = (ctx, args, negate) => {
  const id = Number(args['id']), sessions = readSpanSessions(ctx.running), prior = sessions.find((s) => s.id === id);
  if (args['kind'] === undefined) return negate ? outcomeOf(ctx.config(['monitor', 'session', String(id)], true, [])) : { error: '% Add a source or destination, or use no monitor session to remove it.' };
  if (negate && prior === undefined) return {};
  if (!negate && prior === undefined && sessions.length >= SPAN_MAX_SESSIONS) return { error: `% At most ${SPAN_MAX_SESSIONS} monitor sessions can be configured.` };
  let next: SpanSession = prior ?? { id, sources: [], vlans: [], replicate: false };
  if (args['kind'] === 'interface') {
    const words = args['sources']!.trim().split(/\s+/), last = words.at(-1);
    const direction: SpanDirection = last === 'rx' || last === 'tx' || last === 'both' ? words.pop() as SpanDirection : 'both';
    const names = spanInterfaceList(words); if (names === undefined) return { error: '% Supply an interface list followed by rx, tx or both.' };
    const ports: string[] = [];
    for (const name of names) {
      const port = ctx.resolvePort(name), view = port === undefined ? undefined : ctx.ports.get(port);
      if (port === undefined || view?.role !== 'switched' || view.spec.kind !== 'ethernet') return { error: `% ${name} is not a physical switched interface.` };
      if (!ports.includes(port)) ports.push(port);
    }
    if (!negate && ports.some((p) => sessions.some((s) => s.destination === p))) return { error: '% A monitor destination cannot also be a source.' };
    next = { ...next, sources: [...next.sources.filter((p) => !ports.includes(p.port)), ...(negate ? [] : ports.map((port) => ({ port, direction })))] };
  } else if (args['kind'] === 'vlan') {
    const ranges = parseVlanRanges(args['vlans']!);
    if (ranges === undefined) return { error: '% Invalid source VLAN list.' };
    const wanted = new Set<number>(); for (const range of ranges) for (let v = range[0]; v <= range[1]; v++) wanted.add(v);
    next = { ...next, vlans: (negate ? next.vlans.filter((v) => !wanted.has(v)) : [...new Set([...next.vlans, ...wanted])]).sort((a, b) => a - b) };
  } else {
    const port = args['iface']!;
    if (!negate && sessions.some((s) => s.sources.some((p) => p.port === port) || s.id !== id && s.destination === port)) return { error: '% This interface is already a monitor source or another session destination.' };
    if (negate) {
      if (next.destination !== port) return {};
      const { destination: _destination, ...rest } = next; next = { ...rest, replicate: false };
    } else next = { ...next, destination: port, replicate: args['replicate'] === 'true' };
  }
  return outcomeOf(store(ctx, next));
};
const show: CommandHandler = (ctx, args) => {
  const sessions = readSpanSessions(ctx.running).filter((s) => args['id'] === undefined || s.id === Number(args['id']));
  return { output: sessions.length === 0 ? 'No matching monitor session is configured.' : sessions.map((s) => [`Session ${s.id}: ${spanSessionActive(s) ? 'active' : 'incomplete'}`, ...s.sources.map((p) => `  Source ${p.port}: ${p.direction}`), ...(s.vlans.length > 0 ? [`  Source VLANs: ${s.vlans.join(',')} (rx)`] : []), `  Destination: ${s.destination ?? 'not selected'}${s.replicate ? ' (encapsulation replicate)' : ''}`].join('\n')).join('\n\n') };
};
export const monitorHandlers: Readonly<Record<string, CommandHandler>> = { [H.monitorConfigure]: configure, [H.monitorShow]: show };
