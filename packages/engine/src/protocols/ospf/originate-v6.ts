/** OSPFv3 router/link/network/prefix LSAs. Flooding and sequence/age rules belong to the shared engine. */
import { ipv4ToU32, u32ToIpv4 } from '../../contracts/addr.js';
import type { Ospf6LsaBody } from '../../core/ospf6-lsa.js';
import { compareOspf6Addresses } from '../../core/ospf6-spf.js';
import { OSPF6_DEFAULT_OPTIONS as OPTIONS, OSPF6_LSA_KIND as K } from '../../pdu/codecs/ospf6.js';
import type { Iface, OspfOriginView } from './engine.js';
import { ospf6LsaKey } from './lsdb-v6.js';

export const ospf6Running = (i: Iface): boolean => i.state !== 'down' && i.address !== undefined && i.ifaceId !== undefined;
export const ospf6Abr = (ifaces: readonly Iface[]): boolean => {
  const areas = new Set(ifaces.filter(ospf6Running).map((i) => i.area));
  return areas.has('0.0.0.0') && areas.size > 1;
};
type Prefix = NonNullable<Ospf6LsaBody['prefixes']>[number];

function prefixes(values: readonly Prefix[]): Prefix[] {
  const best = new Map<string, Prefix>();
  for (const p of values) {
    const key = `${p.prefix}/${p.prefixLen}`, old = best.get(key);
    if (old === undefined || p.metric < old.metric) best.set(key, p);
  }
  return [...best.values()].sort((a, b) => compareOspf6Addresses(a.prefix, b.prefix) || a.prefixLen - b.prefixLen);
}

export function desiredOspf6Self(v: OspfOriginView<Ospf6LsaBody>): Map<string, Ospf6LsaBody> {
  const out = new Map<string, Ospf6LsaBody>();
  const rid = v.proc.routerId;
  const put = (scope: string, body: Ospf6LsaBody): void => { out.set(ospf6LsaKey(scope, body.type, body.lsid, rid), body); };
  const base = (type: number, id: number): Pick<Ospf6LsaBody, 'type' | 'lsid' | 'advRouter' | 'options'> => ({ type, lsid: u32ToIpv4(id), advRouter: rid, options: OPTIONS });
  for (const area of v.areas) {
    const inArea = v.ifaces.filter((i) => i.area === area && ospf6Running(i));
    const links: NonNullable<Ospf6LsaBody['links']>[number][] = [];
    const ownPrefixes: Prefix[] = [];
    for (const i of inArea) {
      const full = [...i.nbrs.values()].filter((n) => n.state === 'full' && n.ifaceId !== undefined).sort((a, b) => ipv4ToU32(a.routerId) - ipv4ToU32(b.routerId));
      const dr = i.dr === rid ? { routerId: rid, ifaceId: i.ifaceId! } : full.find((n) => n.routerId === i.dr);
      const transit = i.networkType === 'broadcast' && !i.silent && full.length > 0 && dr !== undefined;
      if (!i.silent && i.networkType === 'point-to-point') {
        for (const n of full) links.push({ type: 1, metric: i.cost, ifaceId: i.ifaceId!, nbrIfaceId: n.ifaceId!, nbrRouterId: n.routerId });
      } else if (transit) links.push({ type: 2, metric: i.cost, ifaceId: i.ifaceId!, nbrIfaceId: dr.ifaceId!, nbrRouterId: dr.routerId });
      if (!transit) ownPrefixes.push(...(i.prefixes ?? []));
      put(`link:${i.port}`, { ...base(K.link, i.ifaceId!), priority: i.priority, linkLocal: i.address!, prefixes: prefixes((i.prefixes ?? []).map((p) => ({ ...p, metric: 0 }))) });
      if (transit && i.dr === rid) {
        const attached = [rid, ...full.map((n) => n.routerId)].sort((a, b) => ipv4ToU32(a) - ipv4ToU32(b));
        put(area, { ...base(K.network, i.ifaceId!), attached });
        const lan: Prefix[] = [...(i.prefixes ?? []).map((p) => ({ ...p, metric: 0 }))];
        for (const n of full) {
          const link = v.lsdb.get(ospf6LsaKey(`link:${i.port}`, K.link, u32ToIpv4(n.ifaceId!), n.routerId));
          if (link?.maxAge !== true && link?.linkLocal === n.address) lan.push(...(link.prefixes ?? []).filter((p) => ((p.options ?? 0) & 3) === 0).map((p) => ({ ...p, metric: 0 })));
        }
        put(area, { ...base(K.intraAreaPrefix, i.ifaceId!), ref: { lsType: K.network, lsId: i.ifaceId!, advRouter: rid }, prefixes: prefixes(lan) });
      }
    }
    if (inArea.length > 0 || v.lsdb.has(ospf6LsaKey(area, K.router, '0.0.0.0', rid))) {
      put(area, { ...base(K.router, 0), flags: { b: ospf6Abr(v.ifaces), e: false, v: false }, links });
      if (ownPrefixes.length > 0) put(area, { ...base(K.intraAreaPrefix, 0), ref: { lsType: K.router, lsId: 0, advRouter: rid }, prefixes: prefixes(ownPrefixes) });
    }
  }
  return out;
}
