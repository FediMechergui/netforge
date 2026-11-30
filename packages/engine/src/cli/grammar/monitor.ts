/** Local SPAN console configuration (P3c S34). */
import type { CommandSpec } from '../../contracts/cli.js';
import { choiceArg, ifaceArg, intArg, restArg, NFOS_ONLY, type GrammarDebugCategory } from './core-exec.js';
export const MONITOR_HANDLERS = Object.freeze({ monitorConfigure: 'monitor.configure', monitorShow: 'monitor.show' });
const H = MONITOR_HANDLERS;
const BASE = { grammars: NFOS_ONLY, requiresAny: ['managed-switch'], since: 'P3c', objectives: ['CCNA3.management.7'], privilege: 15 } as const;
const CONFIG = { ...BASE, mode: 'config', allowNo: true } as const;
const ID = intArg('Monitor session number', 1, 66);
export const MONITOR_GRAMMAR: readonly CommandSpec[] = Object.freeze<CommandSpec[]>([
  { ...CONFIG, path: ['monitor', 'session', '<id>'], args: { id: ID }, help: 'Remove the complete session with no', handler: H.monitorConfigure },
  { ...CONFIG, path: ['monitor', 'session', '<id>', 'source', 'interface', '<sources>'], args: { id: ID, sources: restArg('Physical interfaces, comma-separated or ranged, followed by optional rx, tx or both', 2048) }, fixedArgs: { kind: 'interface' }, help: 'Mirror received or transmitted frames on the selected ports', handler: H.monitorConfigure },
  { ...CONFIG, path: ['monitor', 'session', '<id>', 'source', 'vlan', '<vlans>', '<direction>'], args: { id: ID, vlans: { type: 'vlan-list', help: 'Source VLAN list' }, direction: choiceArg('VLAN sources mirror received frames', ['rx'], true) }, fixedArgs: { kind: 'vlan' }, help: 'Mirror received frames in the selected VLANs', handler: H.monitorConfigure },
  ...[false, true].map((replicate): CommandSpec => ({ ...CONFIG, path: ['monitor', 'session', '<id>', 'destination', 'interface', '<iface>', ...(replicate ? ['encapsulation', 'replicate'] : [])], args: { id: ID, iface: ifaceArg('Physical switched destination', { portFilter: { roles: ['switched'], kinds: ['ethernet'] } }) }, fixedArgs: { kind: 'destination', ...(replicate ? { replicate: 'true' } : {}) }, help: 'Select a dedicated monitor destination', handler: H.monitorConfigure })),
  { ...BASE, mode: '@exec', privilege: 1, path: ['show', 'monitor', 'session', '<id>'], args: { id: { ...ID, optional: true } }, help: 'Monitor sessions, sources, directions and destination', handler: H.monitorShow, filterable: true },
]);

/** P4 Remote SPAN session endpoints, kept separate so pre-P4 command tables remain byte-for-byte stable. */
export const RSPAN_HANDLERS = Object.freeze({ vlanRemoteSpan: 'vlan.remote-span' });
export const RSPAN_GRAMMAR: readonly CommandSpec[] = Object.freeze<CommandSpec[]>([
  {
    ...CONFIG, since: 'P4', mode: 'config-vlan', path: ['remote-span'],
    help: 'Reserve this VLAN for Remote SPAN transport on tagged trunks',
    handler: RSPAN_HANDLERS.vlanRemoteSpan, objectives: ['P4.ND.rspan.transport'],
  },
  {
    ...CONFIG,
    since: 'P4',
    path: ['monitor', 'session', '<id>', 'source', 'remote', 'vlan', '<vlan>'],
    args: { id: ID, vlan: intArg('Configured remote-span VLAN', 2, 4094) },
    fixedArgs: { kind: 'remote-source' },
    help: 'Copy traffic received on a remote-span VLAN to a local analyzer',
    handler: H.monitorConfigure,
    objectives: ['P4.ND.rspan.analyzer'],
  },
  {
    ...CONFIG,
    since: 'P4',
    path: ['monitor', 'session', '<id>', 'destination', 'remote', 'vlan', '<vlan>'],
    args: { id: ID, vlan: intArg('Configured remote-span VLAN', 2, 4094) },
    fixedArgs: { kind: 'remote-destination' },
    help: 'Transport mirrored traffic across switches using a remote-span VLAN',
    handler: H.monitorConfigure,
    objectives: ['P4.ND.rspan.source'],
  },
]);
export const MONITOR_DEBUG_CATEGORIES: readonly GrammarDebugCategory[] = Object.freeze([]);
export const MONITOR_LITERAL_HELP: Readonly<Record<string, string>> = Object.freeze({ monitor: 'Copy selected traffic to an analysis port' });
