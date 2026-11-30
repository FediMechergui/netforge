/** P3c source guard, storm control and ARP access-list commands. */
import type { ArgSpec, CommandSpec } from '../../contracts/cli.js';
import { choiceArg, debugSpecs, ifaceArg, ipv4Arg, wordArg, NFOS_ONLY, type GrammarDebugCategory } from './core-exec.js';
export const HARDENING_P3C_HANDLERS = Object.freeze({ hardeningSource: 'hardening.source', hardeningStorm: 'hardening.storm', hardeningArpSection: 'hardening.arp-section', hardeningArpEntry: 'hardening.arp-entry', hardeningArpFilter: 'hardening.arp-filter', hardeningArpValidate: 'hardening.arp-validate', hardeningShowSource: 'hardening.show-source', hardeningShowStorm: 'hardening.show-storm', hardeningShowArp: 'hardening.show-arp' });
const H = HARDENING_P3C_HANDLERS;
const BASE = { privilege: 15, grammars: NFOS_ONLY, requiresAny: ['managed-switch'], since: 'P3c', objectives: ['CCNA3.hardening.4'] } as const;
const GLOBAL = { ...BASE, mode: 'config', allowNo: true } as const;
const IF = { ...BASE, mode: 'config-if', allowNo: true, portRequires: { roles: ['switched', 'channel'], mismatch: '% This setting requires a switched interface.' } } as const;
const STORM_IF = { ...IF, portRequires: { roles: ['switched'], mismatch: '% Storm control requires a physical switched interface.' } } as const;
const SHOW = { ...BASE, mode: '@exec', privilege: 1, filterable: true } as const;
const NAME = wordArg('ARP list name', { maxLength: 64 });
const VLAN: ArgSpec = { type: 'vlan-list', help: 'VLAN list, such as 10,20-30' };
type Form = 'none' | 'any' | 'host' | 'net';
const address = (name: string, form: Form): string[] => form === 'none' ? [] : form === 'any' ? ['any'] : form === 'host' ? ['host', `<${name}>`] : [`<${name}>`, `<${name}Wild>`];
function arpEntries(): CommandSpec[] {
  const out: CommandSpec[] = [];
  for (const action of ['permit', 'deny']) for (const op of ['', 'request', 'response']) {
    const targets: readonly Form[] = op === 'response' ? ['none', 'any', 'host', 'net'] : ['none'];
    for (const si of ['any', 'host', 'net'] as const) for (const sm of ['any', 'host', 'net'] as const) for (const ti of targets) for (const tm of targets) {
      const path = [action, ...(op === '' ? [] : [op]), 'ip', ...address('senderIp', si), ...address('targetIp', ti), 'mac', ...address('senderMac', sm), ...address('targetMac', tm), '<log>'];
      const args: Record<string, ArgSpec> = {};
      for (const p of path) {
        if (!p.startsWith('<')) continue;
        const name = p.slice(1, -1);
        args[name] = name === 'log' ? choiceArg('Log matching ARP messages', ['log'], true) : name.includes('Mac') ? { type: 'mac-any', help: name.endsWith('Wild') ? 'MAC wildcard mask' : 'MAC address' } : ipv4Arg(name.endsWith('Wild') ? 'IPv4 wildcard mask' : 'IPv4 address');
      }
      out.push({ ...BASE, mode: 'config-arp-nacl', allowNo: true, path, args, handler: H.hardeningArpEntry, help: 'Match ARP sender and optional response target addresses', fixedArgs: { template: path.join(' ') } });
    }
  }
  return out;
}
function validationPaths(prefix: readonly string[] = [], remaining = ['src-mac', 'dst-mac', 'ip']): string[][] {
  return remaining.flatMap((value) => { const path = [...prefix, value]; return [path, ...validationPaths(path, remaining.filter((v) => v !== value))]; });
}
export const HARDENING_P3C_DEBUG_CATEGORIES: readonly GrammarDebugCategory[] = Object.freeze([
  { category: 'ip verify source', help: 'Trace source-guard decisions and missing snooping configuration', requiresAny: ['managed-switch'], since: 'P3c' },
  { category: 'storm-control', help: 'Trace storm thresholds, drops and shutdowns', requiresAny: ['managed-switch'], since: 'P3c' },
]);
export const HARDENING_P3C_GRAMMAR: readonly CommandSpec[] = Object.freeze<CommandSpec[]>([
  { ...IF, path: ['ip', 'verify', 'source', '<option>'], args: { option: choiceArg('Also verify the source MAC against port security', ['port-security'], true) }, help: 'Filter IPv4 sources using snooping bindings', handler: H.hardeningSource },
  ...(['percent', 'pps', 'bps'] as const).map((unit): CommandSpec => ({ ...STORM_IF, noArgsOptional: true, path: ['storm-control', '<kind>', 'level', ...(unit === 'percent' ? [] : [unit]), '<rise>', '<fall>'], args: { kind: choiceArg('Traffic class', ['broadcast', 'multicast', 'unicast']), rise: wordArg('Rising level (percent or rate with k/m/g suffix)', { maxLength: 24 }), fall: wordArg('Falling level; must not exceed rising level', { maxLength: 24, optional: true }) }, help: 'Set storm thresholds with optional hysteresis', handler: H.hardeningStorm, fixedArgs: { unit } })),
  { ...STORM_IF, path: ['storm-control', 'action', '<action>'], args: { action: choiceArg('Response when the threshold is crossed', ['shutdown', 'trap']) }, help: 'Enable shutdown or an SNMP trap for storms', handler: H.hardeningStorm },
  { ...GLOBAL, path: ['arp', 'access-list', '<name>'], args: { name: NAME }, help: 'Create or enter an ARP access list', handler: H.hardeningArpSection, entersMode: 'config-arp-nacl', sessionEffect: 'enter-mode' },
  ...arpEntries(),
  { ...GLOBAL, path: ['ip', 'arp', 'inspection', 'filter', '<name>', 'vlan', '<vlans>', '<static>'], args: { name: NAME, vlans: VLAN, static: choiceArg('Deny unmatched ARP instead of consulting snooping bindings', ['static'], true) }, help: 'Apply an ARP access list to inspected VLANs', handler: H.hardeningArpFilter },
  { ...GLOBAL, path: ['ip', 'arp', 'inspection', 'validate'], help: 'Remove extra validation checks with no', handler: H.hardeningArpValidate },
  ...validationPaths().map((checks): CommandSpec => ({ ...GLOBAL, path: ['ip', 'arp', 'inspection', 'validate', ...checks], help: 'Validate ARP MAC fields and protocol addresses', handler: H.hardeningArpValidate, fixedArgs: { checks: checks.join(' ') } })),
  { ...SHOW, path: ['show', 'ip', 'verify', 'source'], help: 'Source guard filters, snooping state and permitted bindings', handler: H.hardeningShowSource },
  { ...SHOW, path: ['show', 'ip', 'verify', 'source', 'interface', '<iface>'], args: { iface: ifaceArg('Interface') }, help: 'Source guard on one interface', handler: H.hardeningShowSource },
  { ...SHOW, path: ['show', 'storm-control', '<iface>', '<kind>'], args: { iface: ifaceArg('Interface', { optional: true }), kind: choiceArg('Traffic class', ['broadcast', 'multicast', 'unicast'], true) }, help: 'Storm thresholds and the last evaluated traffic window', handler: H.hardeningShowStorm },
  { ...SHOW, path: ['show', 'arp', 'access-list', '<name>'], args: { name: { ...NAME, optional: true } }, help: 'Configured ARP access lists in matching order', handler: H.hardeningShowArp },
  ...debugSpecs(HARDENING_P3C_DEBUG_CATEGORIES, { 'ip verify source': ['CCNA3.hardening.3'], 'storm-control': ['CCNA3.hardening.4'] }),
]);
export const HARDENING_P3C_LITERAL_HELP: Readonly<Record<string, string>> = Object.freeze({ 'storm-control': 'Limit broadcast, multicast and unicast storms' });
