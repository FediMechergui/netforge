/** Pure SNMPv3 group and USM-user configuration shared by the CLI and agent. */
import type { ConfigNode } from '../contracts/config.js';
import type { SnmpV3User } from '../contracts/process.js';
import { configTextLinesOf } from '../cli/config-text.js';
import { readRecoverableSecret } from '../cli/secrets.js';
export type SnmpGroupLevel = 'noauth' | 'auth' | 'priv';
export interface SnmpGroup { name: string; level: SnmpGroupLevel }
export interface SnmpConfiguredUser extends SnmpV3User { readonly group: string }
export function readSnmpV3Config(root: ConfigNode): { groups: SnmpGroup[]; users: SnmpConfiguredUser[] } {
  const groups = new Map<string, SnmpGroup>(), users = new Map<string, SnmpConfiguredUser>();
  for (const line of configTextLinesOf(root)) {
    const t = line.tokens;
    if (line.negate || line.context.length !== 0 || t[0] !== 'snmp-server') continue;
    if (t[1] === 'group' && t[2] !== undefined && t[3] === 'v3' && ['noauth', 'auth', 'priv'].includes(t[4] ?? '')) groups.set(t[2], { name: t[2], level: t[4] as SnmpGroupLevel });
    if (t[1] !== 'user' || t[2] === undefined || t[3] === undefined || t[4] !== 'v3') continue;
    if (t.length === 5) { users.set(t[2], { name: t[2], group: t[3], level: 'noAuthNoPriv' }); continue; }
    if (t[5] !== 'auth' || (t[6] !== 'md5' && t[6] !== 'sha') || t[7] === undefined) continue;
    const authKey = readRecoverableSecret(t[7]); if (authKey === undefined) continue;
    if (t.length === 8) users.set(t[2], { name: t[2], group: t[3], level: 'authNoPriv', authProto: t[6], authKey });
    else if (t.length === 12 && t[8] === 'priv' && t[9] === 'aes' && t[10] === '128') {
      const privKey = readRecoverableSecret(t[11]!);
      if (privKey !== undefined) users.set(t[2], { name: t[2], group: t[3], level: 'authPriv', authProto: t[6], authKey, privKey });
    }
  }
  return { groups: [...groups.values()], users: [...users.values()] };
}
