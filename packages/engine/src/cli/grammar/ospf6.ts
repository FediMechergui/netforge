/** OSPFv3 configuration, live verification and debugging (P3c S6, W3a1). */
import type { ArgSpec, CommandSpec, PortRequirement } from '../../contracts/cli.js';
import { choiceArg, debugSpecs, ifaceArg, intArg, ipv4Arg, NFOS_ONLY, type GrammarDebugCategory } from './core-exec.js';

export const OSPF6_HANDLERS = Object.freeze({
  ospf6Router: 'ospf6.router', ospf6RouterId: 'ospf6.router-id', ospf6Passive: 'ospf6.passive', ospf6AutoCost: 'ospf6.auto-cost', ospf6Paths: 'ospf6.paths',
  ospf6Iface: 'ospf6.iface', ospf6Show: 'show.ipv6-ospf', ospf6Neighbors: 'show.ipv6-ospf-neighbor', ospf6Interfaces: 'show.ipv6-ospf-interface',
  ospf6Database: 'show.ipv6-ospf-database', ospf6Protocols: 'show.ipv6-protocols', ospf6Clear: 'exec.clear-ipv6-ospf-process',
});
const H = OSPF6_HANDLERS;
const BASE = { privilege: 15, grammars: NFOS_ONLY, requiresAny: ['routing'], requiresAnyProcess: ['ospfv3'], since: 'P3c', objectives: ['CCNA3.ospf.10'] } as const;
const ROUTER = { ...BASE, mode: 'config-rtr' as const, allowNo: true, noArgsOptional: true };
const SHOW = { ...BASE, mode: '@exec', privilege: 1, filterable: true } as const;
const PORT: PortRequirement = { roles: ['routed', 'wan', 'subif', 'svi', 'virtual', 'tunnel'], mismatch: '% OSPFv3 requires a routed interface; use "no switchport" or a VLAN interface.' };
const IF = { ...BASE, mode: ['config-if', 'config-subif'] as const, allowNo: true, noArgsOptional: true, portRequires: PORT };
const PID = intArg('OSPFv3 process number, local to this device', 1, 65535);
const AREA: ArgSpec = { type: 'ipv4', min: 0, max: 4_294_967_295, help: 'Area number or dotted area ID (0 is the backbone)' };

export const OSPF6_DEBUG_CATEGORIES: readonly GrammarDebugCategory[] = Object.freeze([
  { category: 'ipv6 ospf adj', help: 'Trace OSPFv3 adjacencies and DR elections', requiresAny: ['routing'], since: 'P3c' },
  { category: 'ipv6 ospf hello', help: 'Trace OSPFv3 hellos and rejection reasons', requiresAny: ['routing'], since: 'P3c' },
  { category: 'ipv6 ospf flood', help: 'Trace OSPFv3 LSAs, flooding and acknowledgements', requiresAny: ['routing'], since: 'P3c' },
  { category: 'ipv6 ospf spf', help: 'Trace OSPFv3 shortest paths and route changes', requiresAny: ['routing'], since: 'P3c' },
  { category: 'ipv6 ospf packet', help: 'Trace each OSPFv3 packet', requiresAny: ['routing'], since: 'P3c' },
]);

export const OSPF6_GRAMMAR: readonly CommandSpec[] = Object.freeze<CommandSpec[]>([
  { ...BASE, mode: 'config', path: ['ipv6', 'router', 'ospf', '<pid>'], args: { pid: PID }, help: 'Create or enter the OSPFv3 process', handler: H.ospf6Router, allowNo: true, entersMode: 'config-rtr', sessionEffect: 'enter-mode' },
  { ...ROUTER, path: ['router-id', '<id>'], args: { id: ipv4Arg('Nonzero 32-bit router ID in dotted form') }, help: 'Set the router ID used at the next process start', handler: H.ospf6RouterId },
  { ...ROUTER, noArgsOptional: false, path: ['passive-interface', '<iface>'], args: { iface: ifaceArg('Advertise this interface without sending hellos') }, help: 'Make an interface passive', handler: H.ospf6Passive },
  { ...ROUTER, path: ['passive-interface', 'default'], help: 'Make every interface passive unless explicitly enabled', handler: H.ospf6Passive, fixedArgs: { default: 'default' } },
  { ...ROUTER, path: ['auto-cost', 'reference-bandwidth', '<mbps>'], args: { mbps: intArg('Reference bandwidth in Mb/s', 1, 4_294_967) }, help: 'Set the reference bandwidth for interface costs', handler: H.ospf6AutoCost },
  { ...ROUTER, path: ['maximum-paths', '<paths>'], args: { paths: intArg('Maximum equal-cost paths', 1, 4) }, help: 'Limit equal-cost IPv6 paths', handler: H.ospf6Paths },
  { ...IF, path: ['ipv6', 'ospf', '<pid>', 'area', '<area>'], args: { pid: PID, area: AREA }, help: 'Enable OSPFv3 on this interface in an area', handler: H.ospf6Iface, fixedArgs: { setting: 'area' } },
  ...(['cost', 'priority', 'hello-interval', 'dead-interval'] as const).map((setting): CommandSpec => ({
    ...IF, path: ['ipv6', 'ospf', setting, '<value>'], args: { value: intArg(setting, setting === 'priority' ? 0 : 1, setting === 'priority' ? 255 : 65535) },
    help: `Set the OSPFv3 ${setting}`, handler: H.ospf6Iface, fixedArgs: { setting },
  })),
  { ...IF, path: ['ipv6', 'ospf', 'network', '<value>'], args: { value: choiceArg('OSPFv3 network type', ['point-to-point', 'broadcast']) }, help: 'Choose the OSPFv3 network type', handler: H.ospf6Iface, fixedArgs: { setting: 'network' } },
  { ...SHOW, path: ['show', 'ipv6', 'ospf'], help: 'OSPFv3 process, areas and shortest-path statistics', handler: H.ospf6Show },
  { ...SHOW, path: ['show', 'ipv6', 'protocols'], help: 'IPv6 routing process configuration and state', handler: H.ospf6Protocols },
  { ...SHOW, path: ['show', 'ipv6', 'ospf', 'neighbor'], help: 'OSPFv3 neighbors and their link-local addresses', handler: H.ospf6Neighbors },
  { ...SHOW, path: ['show', 'ipv6', 'ospf', 'neighbor', 'detail'], help: 'OSPFv3 neighbor timers, interface IDs and queues', handler: H.ospf6Neighbors, fixedArgs: { detail: 'detail' } },
  { ...SHOW, path: ['show', 'ipv6', 'ospf', 'interface', '<iface>'], args: { iface: ifaceArg('Limit the output to one interface', { optional: true }) }, help: 'OSPFv3 interface settings and state', handler: H.ospf6Interfaces },
  { ...SHOW, path: ['show', 'ipv6', 'ospf', 'interface', 'brief'], help: 'One line per OSPFv3 interface', handler: H.ospf6Interfaces, fixedArgs: { brief: 'brief' } },
  { ...SHOW, path: ['show', 'ipv6', 'ospf', 'database'], help: 'The OSPFv3 link-state database', handler: H.ospf6Database },
  ...([['router'], ['network'], ['link'], ['prefix'], ['inter-area', 'prefix'], ['inter-area', 'router'], ['external']] as const).map((kind): CommandSpec => ({
    ...SHOW, path: ['show', 'ipv6', 'ospf', 'database', ...kind], help: `Inspect OSPFv3 ${kind.join(' ')} LSAs`, handler: H.ospf6Database, fixedArgs: { kind: kind.join(' ') },
  })),
  { ...SHOW, path: ['show', 'ipv6', 'route', 'ospf'], help: 'Only routes learned by OSPFv3', handler: 'show.ipv6-route', fixedArgs: { source: 'O' } },
  { ...BASE, mode: 'priv-exec', path: ['clear', 'ipv6', 'ospf', 'process'], help: 'Restart OSPFv3 and rebuild its adjacencies', handler: H.ospf6Clear, interactive: true },
  ...debugSpecs(OSPF6_DEBUG_CATEGORIES, Object.fromEntries(OSPF6_DEBUG_CATEGORIES.map((c) => [c.category, ['CCNA3.ospf.10']]))).map((spec) => ({ ...spec, requiresAnyProcess: ['ospfv3'] as const })),
]);

export const OSPF6_LITERAL_HELP: Readonly<Record<string, string>> = Object.freeze({ 'inter-area': 'Advertisements for routes learned through other areas' });
