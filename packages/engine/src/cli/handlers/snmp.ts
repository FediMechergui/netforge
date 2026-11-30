/** Console access to live SNMP agent and manager behavior. */
import type { CommandCtx, CommandHandler } from '../../contracts/cli.js';
import type { SnmpValue, SnmpV3User } from '../../contracts/process.js';
import { isIpv4 } from '../../contracts/addr.js';
import { isOid, normalizeOid } from '../../automation/mib/model.js';
import { snmpAgentConfigOf } from '../../protocols/snmp-agent.js';
import { readSnmpV3Config } from '../../protocols/snmp-config.js';
import { snmpUserProblem } from '../../protocols/snmp-usm.js';
import { configTextLinesOf } from '../config-text.js';
import { encodeReversibleSecret, readRecoverableSecret } from '../secrets.js';
import { SNMP_HANDLERS as H } from '../grammar/snmp.js';
import { passwordEncryptionOn } from './line-auth.js';
import { outcomeOf } from './common.js';
const secret = (ctx: CommandCtx, text: string): string => passwordEncryptionOn(ctx.running) ? encodeReversibleSecret(readRecoverableSecret(text) ?? text) : text;
const TRAPS = { linkDown: 'linkdown', linkUp: 'linkup', coldStart: 'coldstart', authenticationFailure: 'authentication' } as const;
const configure: CommandHandler = (ctx, args, negate) => {
  const setting = args['setting']!, head = ['snmp-server', setting];
  if (setting === 'location' || setting === 'contact') return outcomeOf(ctx.config(negate ? head : [...head, args['text']!], negate, []));
  if (setting === 'community') {
    const name = readRecoverableSecret(args['community']!);
    if (name === undefined || /\s/.test(name)) return { error: '% A community is a single recoverable word.' };
    for (const l of configTextLinesOf(ctx.running.root)) {
      if (l.context.length === 0 && l.tokens[0] === 'snmp-server' && l.tokens[1] === 'community' && readRecoverableSecret(l.tokens[2] ?? '') === name) {
        const error = ctx.config([...l.tokens], true, []); if (error !== undefined) return { error };
      }
    }
    return negate ? {} : outcomeOf(ctx.config([...head, secret(ctx, args['community']!), args['access'] ?? 'ro', ...(args['acl'] === undefined ? [] : [args['acl']])], false, []));
  }
  if (setting === 'host') {
    if (negate) return outcomeOf(ctx.config([...head, args['host']!], true, []));
    if (args['community'] === undefined || /\s/.test(args['community'])) return { error: '% Supply version 2c and a community word.' };
    return outcomeOf(ctx.config([...head, args['host']!, 'traps', 'version', '2c', secret(ctx, args['community'])], false, []));
  }
  if (setting === 'traps') {
    const words = args['traps'] === '' ? Object.values(TRAPS) : args['traps']!.split(' ');
    const enabled = new Set(snmpAgentConfigOf(ctx.running.root).traps.map((k) => TRAPS[k]));
    for (const w of words) { if (negate) enabled.delete(w as typeof TRAPS[keyof typeof TRAPS]); else enabled.add(w as typeof TRAPS[keyof typeof TRAPS]); }
    for (const line of configTextLinesOf(ctx.running.root)) if (line.context.length === 0 && line.tokens.slice(0, 3).join(' ') === 'snmp-server enable traps') {
      const error = ctx.config([...line.tokens], true, []); if (error !== undefined) return { error };
    }
    return enabled.size === 0 ? {} : outcomeOf(ctx.config(['snmp-server', 'enable', 'traps', 'snmp', ...Object.values(TRAPS).filter((w) => enabled.has(w))], false, []));
  }
  if (negate) return outcomeOf(ctx.config([...head, args['name']!], true, []));
  if (setting === 'group') return args['level'] === undefined ? { error: '% Supply v3 and a security level.' } : outcomeOf(ctx.config([...head, args['name']!, 'v3', args['level']], false, []));
  const group = readSnmpV3Config(ctx.running.root).groups.find((g) => g.name === args['group']);
  if (args['name']!.length > 32 || /[^\x20-\xff]/.test(args['name']!)) return { error: '% SNMPv3 user names contain at most 32 Latin-1 characters.' };
  if (group === undefined) return { error: '% Configure the SNMPv3 group before adding its user.' };
  if (group.level !== 'noauth' && args['authKey'] === undefined || group.level === 'priv' && args['privKey'] === undefined) return { error: '% The user needs the authentication and privacy keys required by its group.' };
  for (const field of ['authKey', 'privKey']) if (args[field] !== undefined) {
    const key = readRecoverableSecret(args[field]!);
    if (key === undefined || /\s/.test(key) || new TextEncoder().encode(key).length < 8 || new TextEncoder().encode(key).length > 64) return { error: '% SNMPv3 keys must be recoverable words of 8 to 64 bytes.' };
  }
  return outcomeOf(ctx.config([...head, args['name']!, args['group']!, 'v3', ...(args['authKey'] === undefined ? [] : ['auth', args['hash']!, secret(ctx, args['authKey'])]), ...(args['privKey'] === undefined ? [] : ['priv', 'aes', '128', secret(ctx, args['privKey'])])], false, []));
};
const show: CommandHandler = (ctx, args) => {
  const config = snmpAgentConfigOf(ctx.running.root), v3 = readSnmpV3Config(ctx.running.root);
  if (args['view'] === 'community') return { output: config.communities.length === 0 ? 'No SNMP community is configured.' : config.communities.map((c) => `${c.name}: ${c.access}${c.acl === undefined ? '' : `, managers filtered by ${c.acl}`}`).join('\n') };
  if (args['view'] === 'user') return { output: v3.users.length === 0 ? 'No SNMPv3 user is configured.' : v3.users.map((u) => `${u.name}: group ${u.group}, ${u.level}${u.authProto === undefined ? '' : `, ${u.authProto}`}`).join('\n') };
  if (args['view'] === 'group') return { output: v3.groups.length === 0 ? 'No SNMPv3 group is configured.' : v3.groups.map((g) => `${g.name}: ${g.level}`).join('\n') };
  const live = ctx.processState('snmp-agent')?.state, counters = live?.['counters'];
  return { output: [`SNMP agent: ${live?.['listening'] === true ? 'listening' : 'inactive'}`, `Location: ${config.location || 'unset'}`, `Contact: ${config.contact || 'unset'}`, `Communities: ${config.communities.length}; v3 users: ${v3.users.length}`, `Trap receivers: ${config.hosts.map((h) => h.address).join(', ') || 'none'}`, `Enabled notifications: ${config.traps.join(', ') || 'none'}`, ...(counters === undefined || typeof counters !== 'object' || counters === null ? [] : Object.entries(counters).filter(([, v]) => typeof v === 'number').map(([k, v]) => `${k}: ${v}`))].join('\n') };
};
function typedValue(type: string, value: string): SnmpValue | undefined {
  if (type === 's' || type === 'octets') return { type: 'octets', value };
  if (type === 'o' || type === 'oid') return isOid(value) ? { type: 'oid', value: normalizeOid(value) } : undefined;
  if (type === 'a' || type === 'ipaddress') return isIpv4(value) ? { type: 'ipaddress', value } : undefined;
  if (!/^-?\d+$/.test(value)) return undefined;
  const n = Number(value), integer = type === 'i' || type === 'integer';
  if (!Number.isSafeInteger(n) || n < (integer ? -2147483648 : 0) || n > (integer ? 2147483647 : 4294967295)) return undefined;
  return integer ? { type: 'integer', value: n } : type === 't' || type === 'timeticks' ? { type: 'timeticks', value: n } : { type: 'gauge32', value: n };
}
const manager: CommandHandler = (ctx, args) => {
  if (!isOid(args['oid']!)) return { error: '% Supply a dotted object identifier.' };
  const op = args['op'] as 'get' | 'walk' | 'set', value = op === 'set' ? typedValue(args['type']!, args['value']!) : undefined;
  if (op === 'set' && value === undefined) return { error: '% The value does not match the selected SNMP type.' };
  const user: SnmpV3User | undefined = args['level'] === undefined ? undefined : { name: args['user']!, level: args['level'] as SnmpV3User['level'], ...(args['hash'] === undefined ? {} : { authProto: args['hash'] as 'md5' | 'sha', authKey: args['authKey']! }), ...(args['privKey'] === undefined ? {} : { privKey: args['privKey'] }) };
  if (user !== undefined) { const problem = snmpUserProblem(user); if (problem !== undefined) return { error: `% ${problem}.` }; }
  ctx.block({ process: 'snmp-manager', abort: { kind: 'job.abort', session: ctx.session.id }, label: `snmp${op}` });
  ctx.request('snmp-manager', { kind: 'snmp.op', owner: 'cli', session: ctx.session.id, token: `snmp:${ctx.session.id}@${ctx.now}`, op, target: args['target']!, ...(user === undefined ? { version: '2c', community: args['community']! } : { version: '3', user }), oid: normalizeOid(args['oid']!), ...(value === undefined ? {} : { value }) });
  return {};
};
export const snmpHandlers: Readonly<Record<string, CommandHandler>> = { [H.snmpConfig]: configure, [H.snmpShow]: show, [H.snmpManager]: manager };
