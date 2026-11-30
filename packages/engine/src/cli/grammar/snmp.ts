/** SNMP agent, USM configuration and host manager commands (P3c S33/C23). */
import type { CommandSpec } from '../../contracts/cli.js';
import { choiceArg, debugSpecs, hostArg, ipv4Arg, restArg, secretArg, wordArg, NFOS_ONLY, HOST_ONLY, type GrammarDebugCategory } from './core-exec.js';
export const SNMP_HANDLERS = Object.freeze({ snmpConfig: 'snmp.config', snmpShow: 'snmp.show', snmpManager: 'snmp.manager' });
const H = SNMP_HANDLERS;
const BASE = { grammars: NFOS_ONLY, requiresAnyProcess: ['snmp-agent'], since: 'P3c', objectives: ['CCNA3.management.4'], privilege: 15 } as const;
const CONFIG = { ...BASE, mode: 'config', allowNo: true } as const;
const WORD = wordArg('Name', { maxLength: 64 });
const KEY = secretArg('Shared secret', 64);
function permutations(prefix: readonly string[] = [], remaining = ['linkdown', 'linkup', 'coldstart', 'authentication']): string[][] { return remaining.flatMap((w) => { const next = [...prefix, w]; return [next, ...permutations(next, remaining.filter((r) => r !== w))]; }); }
export const SNMP_DEBUG_CATEGORIES: readonly GrammarDebugCategory[] = Object.freeze([{ category: 'snmp', help: 'Trace SNMP requests, responses, errors and notifications', since: 'P3c' }]);
export const SNMP_GRAMMAR: readonly CommandSpec[] = Object.freeze<CommandSpec[]>([
  { ...CONFIG, path: ['snmp-server', 'community', '<community>', '<access>', '<acl>'], args: { community: KEY, access: choiceArg('Access', ['ro', 'rw'], true), acl: { ...WORD, help: 'Optional IPv4 access list restricting managers', optional: true } }, help: 'Configure a v2c community and optional manager access list', handler: H.snmpConfig, fixedArgs: { setting: 'community' } },
  ...['location', 'contact'].map((setting): CommandSpec => ({ ...CONFIG, path: ['snmp-server', setting, '<text>'], args: { text: restArg('Description', 255) }, noArgsOptional: true, help: `Set the SNMP ${setting}`, handler: H.snmpConfig, fixedArgs: { setting } })),
  { ...CONFIG, path: ['snmp-server', 'host', '<host>'], args: { host: ipv4Arg('Trap receiver IPv4 address') }, help: 'Remove this receiver with no; specify version and community to configure it', handler: H.snmpConfig, fixedArgs: { setting: 'host' } },
  ...[false, true].map((traps): CommandSpec => ({ ...CONFIG, path: ['snmp-server', 'host', '<host>', ...(traps ? ['traps'] : []), 'version', '2c', '<community>'], args: { host: ipv4Arg('Trap receiver IPv4 address'), community: KEY }, help: 'Send v2c notifications to this receiver', handler: H.snmpConfig, fixedArgs: { setting: 'host' } })),
  ...[[], ['snmp'], ...permutations().map((p) => ['snmp', ...p])].map((tail): CommandSpec => ({ ...CONFIG, path: ['snmp-server', 'enable', 'traps', ...tail], help: 'Enable selected SNMP notifications', handler: H.snmpConfig, fixedArgs: { setting: 'traps', traps: tail.slice(1).join(' ') } })),
  { ...CONFIG, path: ['snmp-server', 'group', '<name>', 'v3', '<level>'], args: { name: WORD, level: choiceArg('Minimum security level', ['noauth', 'auth', 'priv']) }, help: 'Configure an SNMPv3 security group', handler: H.snmpConfig, fixedArgs: { setting: 'group' } },
  { ...CONFIG, path: ['snmp-server', 'group', '<name>'], args: { name: WORD }, help: 'Remove the group with no', handler: H.snmpConfig, fixedArgs: { setting: 'group' } },
  { ...CONFIG, path: ['snmp-server', 'user', '<name>'], args: { name: WORD }, help: 'Remove the user with no', handler: H.snmpConfig, fixedArgs: { setting: 'user' } },
  ...[0, 1, 2].map((security): CommandSpec => ({ ...CONFIG, path: ['snmp-server', 'user', '<name>', '<group>', 'v3', ...(security > 0 ? ['auth', '<hash>', '<authKey>'] : []), ...(security > 1 ? ['priv', 'aes', '128', '<privKey>'] : [])], args: { name: WORD, group: WORD, ...(security > 0 ? { hash: choiceArg('Authentication digest', ['md5', 'sha']), authKey: KEY } : {}), ...(security > 1 ? { privKey: KEY } : {}) }, help: 'Configure a USM user and optional authentication/privacy keys', handler: H.snmpConfig, fixedArgs: { setting: 'user' } })),
  { ...BASE, mode: '@exec', privilege: 1, path: ['show', 'snmp'], help: 'Agent status, configured services and live counters', handler: H.snmpShow, filterable: true },
  ...['community', 'user', 'group'].map((view): CommandSpec => ({ ...BASE, mode: 'priv-exec', path: ['show', 'snmp', view], help: `Configured SNMP ${view} entries`, handler: H.snmpShow, fixedArgs: { view }, filterable: true })),
  ...(['get', 'walk', 'set'] as const).map((op): CommandSpec => ({ mode: 'user-exec', privilege: 15, grammars: HOST_ONLY, requiresAnyProcess: ['snmp-manager'], since: 'P3c', objectives: ['CCNA3.management.4'], path: [`snmp${op}`, '-v2c', '-c', '<community>', '<target>', '<oid>', ...(op === 'set' ? ['<type>', '<value>'] : [])], args: { community: KEY, target: hostArg('Target IPv4 address or host name'), oid: wordArg('Dotted object identifier', { maxLength: 1024 }), ...(op === 'set' ? { type: choiceArg('Value syntax', ['i', 's', 'o', 'a', 'u', 't', 'integer', 'octets', 'oid', 'ipaddress', 'gauge32', 'timeticks']), value: restArg('Value', 4096) } : {}) }, help: `Run an SNMP v2c ${op}`, handler: H.snmpManager, fixedArgs: { op }, job: true })),
  ...(['get', 'walk', 'set'] as const).flatMap((op) => (['noAuthNoPriv', 'authNoPriv', 'authPriv'] as const).map((level): CommandSpec => ({
    mode: 'user-exec', privilege: 15, grammars: HOST_ONLY, requiresAnyProcess: ['snmp-manager'], since: 'P3c', objectives: ['CCNA3.management.5'],
    path: [`snmp${op}`, '-v3', '-l', level, '-u', '<user>', ...(level === 'noAuthNoPriv' ? [] : ['-a', '<hash>', '-A', '<authKey>']), ...(level === 'authPriv' ? ['-x', 'aes', '-X', '<privKey>'] : []), '<target>', '<oid>', ...(op === 'set' ? ['<type>', '<value>'] : [])],
    args: { user: wordArg('USM user', { maxLength: 32 }), target: hostArg('Target IPv4 address or host name'), oid: wordArg('Dotted object identifier', { maxLength: 1024 }),
      ...(level === 'noAuthNoPriv' ? {} : { hash: choiceArg('Authentication (SHA is simulated)', ['md5', 'sha']), authKey: KEY }), ...(level === 'authPriv' ? { privKey: KEY } : {}),
      ...(op === 'set' ? { type: choiceArg('Value syntax', ['i', 's', 'o', 'a', 'u', 't', 'integer', 'octets', 'oid', 'ipaddress', 'gauge32', 'timeticks']), value: restArg('Value', 4096) } : {}) },
    help: `Run an SNMP v3 ${op} with ${level}${level === 'authPriv' ? ' (privacy is simulated)' : ''}`, handler: H.snmpManager, fixedArgs: { op, level }, job: true,
  }))),
  ...debugSpecs(SNMP_DEBUG_CATEGORIES, { snmp: ['CCNA3.management.4'] }).map((spec) => ({ ...spec, requiresAnyProcess: ['snmp-agent'] as const })),
]);
export const SNMP_LITERAL_HELP: Readonly<Record<string, string>> = Object.freeze({ 'snmp-server': 'SNMP agent configuration', '-v2c': 'SNMP version 2c' });
