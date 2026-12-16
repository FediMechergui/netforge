/** OSPFv2 external origination and RFC 3101 translator selection. All times are simulation times. */
import { ipv4ToU32, maskToPrefixLen, networkOf, prefixLenToMask, u32ToIpv4, type Ipv4Address } from '../../contracts/addr.js';
import { routeKey, type OspfAreaId, type OspfLsaRow, type RouteRow, type SpfTree } from '../../contracts/tables.js';
import { SEC, type SimTime } from '../../contracts/time.js';
import { OSPF_NP_BIT } from '../../core/ospf-lsa.js';
import { OSPF_BACKBONE_AREA } from '../../core/ospf-spf.js';
import { stubOf, type AreaPolicy } from './area-policy.js';
import { lsaKeyOf, OSPF_OPTIONS, type OspfLsaBody } from './lsdb.js';
import { allocateLinkStateIds, type OriginIface } from './originate.js';

export type TranslatorRole = 'forced' | 'elected' | 'standby' | 'retiring';
interface Translator {
  readonly role: TranslatorRole;
  readonly until?: SimTime;
}
export interface TranslationPlan {
  readonly roles: ReadonlyMap<OspfAreaId, Translator>;
  readonly selected: readonly OspfLsaRow[];
  readonly expires?: SimTime;
}

/** A retiring translator continues serving reachable routes for 40 s while the new one takes over. */
export function translationPlan(
  rid: Ipv4Address, trees: readonly { area: OspfAreaId; tree: SpfTree }[], rows: readonly OspfLsaRow[],
  winners: ReadonlyMap<string, OspfLsaRow>, policy: AreaPolicy, now: SimTime, previous?: TranslationPlan,
): TranslationPlan {
  const roles = new Map<OspfAreaId, Translator>();
  const reachable = new Map(trees.map(({ area, tree }) =>
    [area, new Set(tree.vertices.filter(v => v.kind === 'router').map(v => v.id))]));
  const backbone = reachable.get(OSPF_BACKBONE_AREA);
  let expires: SimTime | undefined;
  if (backbone) for (const { area, nssa } of policy.stubs ?? []) {
    const local = reachable.get(area);
    if (!nssa || !local) continue;
    const displaced = rows.some(r => r.type === 1 && !r.maxAge && r.scope === area && r.flags?.b && r.advRouter !== rid
      && local.has(r.advRouter) && backbone.has(r.advRouter) && (r.flags.nt || ipv4ToU32(r.advRouter) > ipv4ToU32(rid)));
    const old = previous?.roles.get(area);
    if (nssa.always) roles.set(area, { role: 'forced' });
    else if (!displaced) roles.set(area, { role: 'elected' });
    else {
      const until = old?.role === 'elected' ? now + 40 * SEC : old?.until;
      if (until !== undefined && until > now) {
        roles.set(area, { role: 'retiring', until });
        if (expires === undefined || until < expires) expires = until;
      } else roles.set(area, { role: 'standby' });
    }
  }
  const selected = [...winners.values()].filter(r => {
    const role = roles.get(r.scope)?.role;
    return role && role !== 'standby' && (r.options & OSPF_NP_BIT) && r.external && r.external.forward !== '0.0.0.0';
  });
  return { roles, selected, ...(expires === undefined ? {} : { expires }) };
}

interface Advertisement {
  network: Ipv4Address;
  prefixLen: number;
  forward: Ipv4Address;
  metric: number;
  tag: number;
  e2: boolean;
  propagate: boolean;
}

/** Prefer a loopback, then the highest active address in the NSSA. Never borrow an address from another area. */
function forwardingAddress(ifaces: readonly OriginIface[], area: OspfAreaId): Ipv4Address | undefined {
  return ifaces.filter(i => i.area === area && i.address && i.state !== 'down')
    .sort((a, b) => Number(b.networkType === 'loopback') - Number(a.networkType === 'loopback')
      || ipv4ToU32(b.address!) - ipv4ToU32(a.address!))[0]?.address;
}

function externalBodies(out: Map<string, OspfLsaBody>, rid: Ipv4Address, scope: OspfAreaId | 'as', entries: Advertisement[]): void {
  const type = scope === 'as' ? 5 : 7;
  entries.sort((a, b) => ipv4ToU32(a.network) - ipv4ToU32(b.network) || a.prefixLen - b.prefixLen);
  for (const [ad, id] of allocateLinkStateIds(entries)) {
    const lsid = u32ToIpv4(id);
    out.set(lsaKeyOf(scope, type, lsid, rid), { type, lsid, advRouter: rid, mask: prefixLenToMask(ad.prefixLen),
      options: type === 5 ? OSPF_OPTIONS : ad.propagate ? OSPF_NP_BIT : 0,
      metric: ad.metric, external: { forward: ad.forward, e2: ad.e2, tag: ad.tag } });
  }
}

/** Redistribute installed non-default statics. The RIB remains the only authority on which owner won. */
export function originateExternals(
  rid: Ipv4Address, ifaces: readonly OriginIface[], abr: boolean, policy: AreaPolicy,
  rib: readonly RouteRow[], haveDefault: boolean, advertiseDefault: boolean, plan?: TranslationPlan,
): { bodies: Map<string, OspfLsaBody>; scopes: Set<OspfAreaId | 'as'> } {
  const out = new Map<string, OspfLsaBody>();
  const scopes = new Set<OspfAreaId | 'as'>();
  const wide = new Map<string, Advertisement>();
  const areas = [...new Set(ifaces.filter(i => i.state !== 'down').map(i => i.area))];
  const normal = areas.some(area => !stubOf(policy, area));
  const zero = '0.0.0.0';
  if (abr && normal) for (const source of plan?.selected ?? []) {
    const opts = stubOf(policy, source.scope)?.nssa;
    const length = source.mask && maskToPrefixLen(source.mask);
    if (!opts || !areas.includes(source.scope) || typeof length !== 'number' || !source.external) continue;
    const network = networkOf(source.lsid, length);
    wide.set(routeKey(network, length), { network, prefixLen: length, ...source.external,
      forward: opts.suppressFa ? zero : source.external.forward, metric: source.metric ?? 0, propagate: false });
  }
  const statics = new Map<string, Advertisement>();
  const s = policy.redistributeStatic;
  if (s) for (const route of rib) {
    if (route.source !== 'S' || !route.prefixLen) continue;
    const first = ipv4ToU32(route.network) >>> 24;
    if (!s.subnets && route.prefixLen !== (first < 128 ? 8 : first < 192 ? 16 : 24)) continue;
    const ad = { network: route.network, prefixLen: route.prefixLen, metric: s.metric ?? 20,
      e2: s.metricType !== 1, tag: s.tag ?? 0, forward: zero, propagate: false };
    statics.set(route.key, ad);
    if (normal && !s.nssaOnly) wide.set(route.key, ad);
  }
  const defaultRoute = { network: zero, prefixLen: 0, forward: zero, metric: 1, e2: true, tag: 0, propagate: false };
  if (normal && advertiseDefault) wide.set('0.0.0.0/0', defaultRoute);
  if (wide.size) {
    scopes.add('as');
    externalBodies(out, rid, 'as', [...wide.values()]);
  }
  for (const { area, nssa } of policy.stubs ?? []) {
    if (!nssa || !areas.includes(area)) continue;
    const forward = forwardingAddress(ifaces, area);
    const entries: Advertisement[] = [];
    if (!abr || !nssa.noRedistribution) for (const ad of statics.values()) {
      const propagate = !normal && !s?.nssaOnly;
      if (propagate && !forward) continue;
      entries.push({ ...ad, propagate, forward: forward ?? zero });
    }
    if (nssa.originate && (abr || haveDefault)) {
      const propagate = !abr && !nssa.nssaOnly;
      if (!propagate || forward) entries.push({ ...defaultRoute, propagate, forward: propagate ? forward! : zero,
        metric: nssa.metric ?? 1, e2: nssa.metricType !== 1 });
    }
    if (entries.length) {
      scopes.add(area);
      externalBodies(out, rid, area, entries);
    }
  }
  return { bodies: out, scopes };
}
