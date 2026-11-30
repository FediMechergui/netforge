/** P3c access-layer configuration uses the same readers as the packet-processing decisions. */
import type { CommandHandler } from '../../contracts/cli.js';
import type { DhcpSnoopingRow, StormControlRow } from '../../contracts/tables.js';
import { formatVlanRanges, parseVlanRanges } from '../../core/vlan-list.js';
import { parseArpAclEntry, readArpAcls, readArpInspectionFilters } from '../../protocols/l2/arp-acl.js';
import { readDhcpSnooping, vlanLineFor } from '../../protocols/l2/dhcp-snooping.js';
import { readPortSecurity } from '../../protocols/l2/port-security.js';
import { readSourceGuard, sourceGuardFilters } from '../../protocols/l2/source-guard.js';
import { parseStormLevelLine, readStormControl } from '../../protocols/l2/storm-control.js';
import { readSwitchport } from '../../protocols/l2/switchport-config.js';
import { table } from '../format.js';
import { HARDENING_P3C_HANDLERS as H } from '../grammar/hardening-p3c.js';
import { enterMode, outcomeOf, selectedInterface } from './common.js';

const source: CommandHandler = (ctx, args, negate) => {
  const port = selectedInterface(ctx);
  if (port === undefined) return { error: '% Select a switched interface first.' };
  if (!negate && args['option'] === 'port-security' && readPortSecurity(ctx.running, port) === undefined) return { error: '% Enable switchport port-security before selecting IP and MAC source verification.' };
  return outcomeOf(ctx.config(['ip', 'verify', 'source', ...(negate || args['option'] === undefined ? [] : [args['option']])], negate));
};
const storm: CommandHandler = (ctx, args, negate) => {
  if (args['action'] !== undefined) return outcomeOf(ctx.config(['storm-control', 'action', args['action']], negate));
  if (args['kind'] === undefined) return { error: '% Supply the storm traffic class.' };
  const head = ['storm-control', args['kind'], 'level'];
  if (negate) return outcomeOf(ctx.config(head, true));
  const tokens = [...head, ...(args['unit'] === 'percent' ? [] : [args['unit']!]), args['rise']!, ...(args['fall'] === undefined ? [] : [args['fall']])];
  if (parseStormLevelLine(tokens) === undefined) return { error: '% Invalid storm level: use 0-100 percent (up to two decimals), or a whole pps/bps rate; falling level must not exceed rising level.' };
  return outcomeOf(ctx.config(tokens, false));
};
const arpSection: CommandHandler = (ctx, args, negate) => {
  const line = ['arp', 'access-list', args['name']!];
  const error = ctx.config(line, negate, []);
  if (error !== undefined) return { error };
  if (!negate) enterMode(ctx, 'config-arp-nacl', [line]);
  return {};
};
const arpEntry: CommandHandler = (ctx, args, negate) => {
  const tokens = args['template']!.split(' ').flatMap((word) => word.startsWith('<') ? args[word.slice(1, -1)] === undefined ? [] : [args[word.slice(1, -1)]!] : [word]);
  if (parseArpAclEntry(tokens) === undefined) return { error: '% Invalid ARP access-list entry.' };
  return outcomeOf(ctx.config(tokens, negate));
};
const arpFilter: CommandHandler = (ctx, args, negate) => {
  const head = ['ip', 'arp', 'inspection', 'filter', args['name']!, 'vlan', args['vlans']!];
  const wanted = formatVlanRanges(parseVlanRanges(args['vlans']!) ?? []);
  for (const stored of readArpInspectionFilters(ctx.running)) {
    if (stored.acl !== args['name'] || formatVlanRanges(stored.ranges) !== wanted) continue;
    const error = ctx.config([...stored.line], true, []); if (error !== undefined) return { error };
  }
  return negate ? {} : outcomeOf(ctx.config([...head, ...(args['static'] === undefined ? [] : ['static'])], false, []));
};
const arpValidate: CommandHandler = (ctx, args, negate) => {
  const head = ['ip', 'arp', 'inspection', 'validate'];
  if (!negate && args['checks'] === undefined) return { error: '% Choose src-mac, dst-mac, ip, or a combination.' };
  return outcomeOf(ctx.config(negate ? head : [...head, ...args['checks']!.split(' ')], negate, []));
};
const showSource: CommandHandler = (ctx, args) => {
  const snooping = readDhcpSnooping(ctx.running);
  const rows = sourceGuardFilters(readSourceGuard(ctx.running), ctx.tables.get<DhcpSnoopingRow>('dhcp-snooping')?.rows() ?? [], (vlan) => snooping.enabled && vlanLineFor(snooping.vlanLines, vlan) !== undefined, (port) => readSwitchport(ctx.running, port).accessVlan, ctx.now, args['iface']);
  return { output: rows.length === 0 ? 'No source guard filter is configured.' : table([['Interface', 'Filter', 'State', 'IP address', 'MAC', 'VLAN'], ...rows.map((r) => [r.port, r.filter, r.state, r.ip ?? 'deny all unbound sources', r.mac ?? '-', r.vlan === undefined ? '-' : String(r.vlan)])], { gap: 2 }) };
};
const showStorm: CommandHandler = (ctx, args) => {
  const counters = ctx.tables.get<StormControlRow>('storm-control')?.rows() ?? [];
  const rows: string[][] = [['Interface', 'Class', 'Unit', 'Rise', 'Fall', 'State', 'Last level', 'Dropped', 'Action']];
  for (const port of readStormControl(ctx.running).values()) {
    if (args['iface'] !== undefined && port.port !== args['iface']) continue;
    for (const level of port.levels) {
      if (args['kind'] !== undefined && level.kind !== args['kind']) continue;
      const state = counters.find((r) => r.port === port.port && r.kind === level.kind);
      const text = (n: number) => level.unit === 'percent' ? (n / 100).toFixed(2) : String(n);
      rows.push([port.port, level.kind, level.unit, text(level.rise), text(level.fall), state?.state ?? 'forwarding', state === undefined ? '-' : text(state.current), String(state?.dropped ?? 0), [port.shutdown ? 'shutdown' : '', port.trap ? 'trap' : ''].filter(Boolean).join(', ') || 'drop']);
    }
  }
  return { output: rows.length === 1 ? 'No storm-control threshold is configured.' : `${table(rows, { gap: 2 })}\nLast level describes the last evaluated window, not a live traffic rate.` };
};
const showArp: CommandHandler = (ctx, args) => {
  const lists = [...readArpAcls(ctx.running).values()].filter((l) => args['name'] === undefined || l.name === args['name']);
  return { output: lists.length === 0 ? 'No matching ARP access list is configured.' : lists.map((l) => [`ARP access list ${l.name}`, ...l.entries.map((e) => `    ${e.line.join(' ')}`)].join('\n')).join('\n\n') };
};
export const hardeningP3cHandlers: Readonly<Record<string, CommandHandler>> = { [H.hardeningSource]: source, [H.hardeningStorm]: storm, [H.hardeningArpSection]: arpSection, [H.hardeningArpEntry]: arpEntry, [H.hardeningArpFilter]: arpFilter, [H.hardeningArpValidate]: arpValidate, [H.hardeningShowSource]: showSource, [H.hardeningShowStorm]: showStorm, [H.hardeningShowArp]: showArp };
