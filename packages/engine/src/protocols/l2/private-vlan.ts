/** Private-VLAN configuration and directional forwarding. No packet metadata crosses a link: trunk tags carry origin. */
import type { ConfigAst, ConfigNode } from '../../contracts/config.js';
import type { PrivateVlanPort, SwitchportConfig } from '../../contracts/port.js';
import { configTextLinesOf } from '../../cli/config-text.js';
import { parseVlanList } from '../../core/vlan-list.js';

export type PrivateVlanRole = 'primary' | 'isolated' | 'community';
export interface PrivateVlanPlan {
  readonly roles: ReadonlyMap<number, PrivateVlanRole>;
  readonly associations: ReadonlyMap<number, readonly number[]>;
  readonly parents: ReadonlyMap<number, number>;
  readonly invalid: ReadonlyMap<number, string>;
  readonly protectedVlans: ReadonlySet<number>;
  readonly sviMappings: ReadonlyMap<number, readonly number[]>;
}
export interface PrivateVlanFlow {
  readonly primary: number;
  readonly kind: 'promiscuous' | 'isolated' | 'community';
  readonly secondary?: number;
  /** A local promiscuous attachment may expose only selected secondary VLANs. */
  readonly mapped?: readonly number[];
}
export const privateVlanId = (v: number): boolean => Number.isInteger(v) && v >= 2 && v <= 4094 && (v < 1002 || v > 1005);
function lines(node: ConfigNode): string[][] {
  return node.children.flatMap(c => c.children.length && c.key === 'switchport'
    ? c.children.map(l => [c.key, l.key, ...l.args]) : [[c.key, ...c.args]]);
}
function ids(text: string | undefined): number[] { return text ? [...(parseVlanList(text) ?? [])] : []; }

/** Read only an explicit mode. Incomplete and unknown private modes stay private and fail closed. */
export function readPrivateVlanPort(node: ConfigNode): PrivateVlanPort | undefined {
  const rows = lines(node), modeLine = rows.find(t => t[0] === 'switchport' && t[1] === 'mode');
  if (modeLine?.[2] !== 'private-vlan') return undefined;
  const name = modeLine.slice(3).join(' ');
  const mode: PrivateVlanPort['mode'] = name === 'host' || name === 'promiscuous' ? name
    : name === 'trunk' || name === 'trunk secondary' ? 'isolated-trunk'
    : name === 'trunk promiscuous' ? 'promiscuous-trunk' : 'invalid';
  const mappings: {primary: number; secondaries: number[]}[] = [];
  for (const t of rows) {
    if (t[0] !== 'switchport' || t[1] !== 'private-vlan') continue;
    if (mode === 'host' && t[2] === 'host-association') mappings.push({primary: Number(t[3]), secondaries: ids(t[4])});
    if (mode === 'promiscuous' && t[2] === 'mapping' && t[3] !== 'trunk') mappings.push({primary: Number(t[3]), secondaries: ids(t[4])});
    if (mode === 'isolated-trunk' && t[2] === 'association' && t[3] === 'trunk') mappings.push({primary: Number(t[4]), secondaries: ids(t[5])});
    if (mode === 'promiscuous-trunk' && t[2] === 'mapping' && t[3] === 'trunk') mappings.push({primary: Number(t[4]), secondaries: ids(t[5])});
  }
  return {mode, mappings};
}

export function readPrivateVlans(config: ConfigAst): PrivateVlanPlan {
  const roles = new Map<number, PrivateVlanRole>(), associations = new Map<number, readonly number[]>(), parents = new Map<number, number>();
  const invalid = new Map<number, string>(), protectedVlans = new Set<number>(), sviMappings = new Map<number, readonly number[]>();
  for (const row of configTextLinesOf(config.root)) {
    if (row.negate) continue;
    const [head] = row.context, t = row.tokens;
    if (head?.[0] === 'vlan' && t[0] === 'private-vlan') {
      const v = Number(head[1]); protectedVlans.add(v);
      if (!privateVlanId(v)) invalid.set(v, 'Reserved or invalid private VLAN number.');
      if (['primary','isolated','community'].includes(t[1]!)) roles.set(v, t[1] as PrivateVlanRole);
      if (t[1] === 'association') { const list = ids(t[2]); associations.set(v, list); for (const s of list) protectedVlans.add(s); }
    }
    if (head?.[0] === 'interface' && /^Vlan\d+$/.test(head[1]!) && t[0] === 'private-vlan' && t[1] === 'mapping') sviMappings.set(Number(head[1]!.slice(4)), ids(t[2]));
  }
  for (const [p, list] of associations) {
    if (roles.get(p) !== 'primary') invalid.set(p, 'Associations require a primary VLAN.');
    if (list.filter(v => roles.get(v) === 'isolated').length > 1) invalid.set(p, 'A primary VLAN can have only one isolated secondary.');
    for (const s of list) {
      if (!privateVlanId(s) || !['isolated','community'].includes(roles.get(s) ?? '')) { invalid.set(s, `Secondary VLAN ${s} is missing or has the wrong role.`); continue; }
      const prior = parents.get(s);
      if (prior !== undefined && prior !== p) { invalid.set(prior, `Secondary VLAN ${s} has multiple primaries.`); invalid.set(p, `Secondary VLAN ${s} has multiple primaries.`); }
      parents.set(s, p);
    }
  }
  for (const [v, role] of roles) if (role !== 'primary' && !parents.has(v)) invalid.set(v, 'Secondary VLAN has no primary association.');
  return {roles, associations, parents, invalid, protectedVlans, sviMappings};
}
export function validPrivatePair(plan: PrivateVlanPlan, p: number, s: number): boolean {
  return !plan.invalid.has(p) && !plan.invalid.has(s) && plan.roles.get(p) === 'primary' && plan.parents.get(s) === p;
}
export function privatePortValid(plan: PrivateVlanPlan, port: PrivateVlanPort, primary: number): boolean {
  const m = port.mappings.find(m => m.primary === primary);
  if (!m || !m.secondaries.length || port.mode === 'invalid') return false;
  if ((port.mode === 'host' || port.mode === 'promiscuous') && port.mappings.length !== 1) return false;
  if ((port.mode === 'host' || port.mode === 'isolated-trunk') && m.secondaries.length !== 1) return false;
  if (port.mode === 'isolated-trunk' && plan.roles.get(m.secondaries[0]!) !== 'isolated') return false;
  return port.mode==='promiscuous'||port.mode==='promiscuous-trunk'
    ? m.secondaries.some(s=>validPrivatePair(plan,primary,s))
    : m.secondaries.every(s => validPrivatePair(plan, primary, s));
}
export function privatePrimary(plan: PrivateVlanPlan, vlan: number): number { return plan.parents.get(vlan) ?? vlan; }
export type PrivateIngress = {readonly flow?: PrivateVlanFlow; readonly vlan: number} | {readonly error: string};
export function privateIngress(plan: PrivateVlanPlan, config: SwitchportConfig, oper: 'access'|'trunk', vlan: number): PrivateIngress {
  const pv = config.privateVlan;
  if (!pv && !plan.protectedVlans.has(vlan)) return {vlan};
  const p = privatePrimary(plan, vlan);
  if (plan.invalid.has(p) || plan.invalid.has(vlan)) return {error: plan.invalid.get(p) ?? plan.invalid.get(vlan)!};
  if (pv) {
    if (pv.mode === 'invalid') return {error: 'Unknown private-VLAN port mode.'};
    if (oper === 'trunk' && !plan.protectedVlans.has(vlan)) return {vlan};
    if (!privatePortValid(plan, pv, p)) return {error: `Private-VLAN attachment for primary ${p} is incomplete or invalid.`};
    const mapping = pv.mappings.find(m => m.primary === p)!;
    if (pv.mode === 'host' || pv.mode === 'isolated-trunk') {
      const secondary = mapping.secondaries[0]!;
      if (pv.mode === 'isolated-trunk' && vlan !== secondary) return {error: 'An isolated trunk accepts private traffic only in its secondary VLAN.'};
      return {vlan:p, flow:{primary:p, secondary, kind:plan.roles.get(secondary) as 'isolated'|'community'}};
    }
    if (pv.mode === 'promiscuous-trunk' && vlan !== p) return {error: 'A promiscuous trunk accepts private traffic only in its primary VLAN.'};
    return {vlan:p, flow:{primary:p, kind:'promiscuous', mapped:mapping.secondaries.filter(s=>validPrivatePair(plan,p,s))}};
  }
  if (oper !== 'trunk') return {error: 'An ordinary access port cannot carry a private VLAN; configure an explicit private-VLAN role.'};
  if (plan.roles.get(vlan) === 'primary') return {vlan:p, flow:{primary:p, kind:'promiscuous'}};
  if (!validPrivatePair(plan, p, vlan)) return {error:'The secondary VLAN has no valid primary association.'};
  return {vlan:p, flow:{primary:p, secondary:vlan, kind:plan.roles.get(vlan) as 'isolated'|'community'}};
}

/** Wire VLAN permitted toward an egress port; undefined means isolation, including known unicast. */
export function privateEgress(plan: PrivateVlanPlan, config: SwitchportConfig, oper:'access'|'trunk', flow:PrivateVlanFlow): number|undefined {
  const pv=config.privateVlan, p=flow.primary;
  if (!pv) return oper === 'trunk' ? flow.secondary ?? p : undefined;
  if (!privatePortValid(plan,pv,p)) return undefined;
  const mapping=pv.mappings.find(m=>m.primary===p)!;
  if (pv.mode==='promiscuous'||pv.mode==='promiscuous-trunk') {
    if (flow.secondary!==undefined&&!mapping.secondaries.includes(flow.secondary)) return undefined;
    return p;
  }
  const secondary=mapping.secondaries[0]!;
  if (flow.kind==='promiscuous' ? flow.mapped!==undefined&&!flow.mapped.includes(secondary) : flow.kind!=='community'||flow.secondary!==secondary) return undefined;
  return pv.mode==='isolated-trunk'?secondary:p;
}
export function privateSviFlow(plan:PrivateVlanPlan,vlan:number):PrivateIngress {
  if (!plan.protectedVlans.has(vlan)) return {vlan};
  if (plan.roles.get(vlan)!=='primary'||plan.invalid.has(vlan)) return {error:'Only a valid primary private VLAN can route through an SVI.'};
  const mapped=(plan.sviMappings.get(vlan)??[]).filter(s=>validPrivatePair(plan,vlan,s));
  if (!mapped.length) return {error:`Vlan${vlan} has no active private-VLAN secondary mapping.`};
  return {vlan,flow:{primary:vlan,kind:'promiscuous',mapped}};
}
export function privateSviAccepts(plan:PrivateVlanPlan,flow:PrivateVlanFlow):boolean {
  const source=privateSviFlow(plan,flow.primary);
  return !('error' in source)&&(flow.secondary===undefined||source.flow!.mapped!.includes(flow.secondary));
}
