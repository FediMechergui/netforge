/** OSPFv3 LSA wire conversion and flooding scopes (RFC 5340 Appendix A). */
import { ipv4ToU32, isIpv4, u32ToIpv4 } from '../../contracts/addr.js';
import type { FieldValue, LayerSpec } from '../../contracts/pdu.js';
import type { Ospf6LsaRow } from '../../contracts/tables.js';
import type { SimTime } from '../../contracts/time.js';
import { normalizeIpv6, parseCidr6 } from '../../core/addr6.js';
import { lsaAgeAt, LSA_MAX_AGE_S } from '../../core/ospf-lsa.js';
import type { Ospf6DbRow, Ospf6LsaBody, Ospf6LsaWire } from '../../core/ospf6-lsa.js';
import { ospf6LsaCodec, ospf6LsaText, OSPF6_LSA_KIND as K } from '../../pdu/codecs/ospf6.js';
import type { OspfLsaOps } from './engine.js';

const num = (v: FieldValue | undefined): number => typeof v === 'number' && Number.isFinite(v) ? v : 0;
const str = (v: FieldValue | undefined): string => typeof v === 'string' ? v : '';
const kinds = Object.freeze(Object.values(K));
export const ospf6LsaKey = (scope: string, type: number, id: string, adv: string): string => `${scope}|${type}|${ipv4ToU32(id)}|${adv}`;

function prefixesOf(text: string, metric: number, withMetric = false): NonNullable<Ospf6LsaBody['prefixes']> {
  const out: NonNullable<Ospf6LsaBody['prefixes']>[number][] = [];
  for (const entry of text.split(';')) {
    if (entry === '') continue;
    const [cidr, second, third] = entry.split(',');
    const p = parseCidr6(cidr!);
    if (p === null) continue;
    const options = Number((withMetric ? third : second) ?? 0);
    out.push({ prefix: p.network, prefixLen: p.prefixLen, metric: withMetric ? Number(second) : metric, ...(options === 0 ? {} : { options }) });
  }
  return out;
}

export function ospf6WireOf(f: Readonly<Record<string, FieldValue>>, wire?: Uint8Array): Ospf6LsaWire | undefined {
  const lsid = str(f.lsId), advRouter = str(f.advRouter);
  if (!isIpv4(lsid) || !isIpv4(advRouter) || typeof f.lsType !== 'number') return undefined;
  const type = f.lsType;
  const head = {
    type, lsid, advRouter, seq: num(f.seq) >>> 0, age: Math.min(LSA_MAX_AGE_S, num(f.age)),
    checksum: num(f.checksum), length: num(f.length), options: num(f.options),
  };
  if (f.headerOnly === true) return head;
  if (f.checksumValid !== true) return undefined;
  const body: { -readonly [P in keyof Ospf6LsaBody]: Ospf6LsaBody[P] } = { type, lsid, advRouter, options: num(f.options) };
  if (wire !== undefined) {
    if (wire.length !== head.length || wire.length < 20) return undefined;
    body.wireBody = wire.slice(20);
  }
  if (type === K.router) {
    const flags = num(f.flags);
    body.flags = { b: (flags & 1) !== 0, e: (flags & 2) !== 0, v: (flags & 4) !== 0 };
    body.links = str(f.links).split(';').filter(Boolean).map((s) => {
      const [kind, metric, iface, nbrIface, rid] = s.split(',');
      return { type: kind === 'p2p' ? 1 : kind === 'transit' ? 2 : kind === 'virtual' ? 4 : Number(kind), metric: Number(metric), ifaceId: Number(iface), nbrIfaceId: Number(nbrIface), nbrRouterId: rid! };
    });
  } else if (type === K.network) body.attached = str(f.attached).split(',').filter(isIpv4);
  else if (type === K.link) {
    const ll = normalizeIpv6(str(f.linkLocal));
    if (ll === null) return undefined;
    body.linkLocal = ll;
    body.priority = num(f.priority);
    body.prefixes = prefixesOf(str(f.prefixes), 0);
  } else if (type === K.intraAreaPrefix) {
    if (!isIpv4(str(f.refLsId)) || !isIpv4(str(f.refAdvRouter))) return undefined;
    body.ref = { lsType: num(f.refType), lsId: ipv4ToU32(str(f.refLsId)), advRouter: str(f.refAdvRouter) };
    body.prefixes = prefixesOf(str(f.prefixes), 0, true);
  } else if (type === K.interAreaPrefix || type === K.external) {
    body.metric = num(f.metric);
    body.prefixes = prefixesOf(str(f.prefixes), body.metric);
    if (type === K.external) {
      if (num(f.refType) !== 0 && !isIpv4(str(f.refLsId))) return undefined;
      body.external = { e2: f.e2 !== false, ...(typeof f.forward === 'string' ? { forward: f.forward } : {}), ...(typeof f.tag === 'number' ? { tag: f.tag } : {}), ...(num(f.refType) === 0 ? {} : { ref: { lsType: num(f.refType), lsId: str(f.refLsId) } }) };
    }
  } else if (type === K.interAreaRouter) {
    body.metric = num(f.metric);
    body.destRouterId = str(f.destRouterId);
    if (!isIpv4(body.destRouterId)) return undefined;
  }
  return { ...head, ...body, ...(typeof f.checksumValid === 'boolean' ? { checksumValid: f.checksumValid } : {}) };
}

export function ospf6BodyFields(b: Ospf6LsaBody): Record<string, FieldValue> {
  const f: Record<string, FieldValue> = { lsType: b.type, lsId: b.lsid, advRouter: b.advRouter, options: b.options };
  if (b.flags !== undefined) f.flags = (b.flags.b ? 1 : 0) | (b.flags.e ? 2 : 0) | (b.flags.v ? 4 : 0);
  if (b.links !== undefined) f.links = b.links.map((l) => `${l.type === 1 ? 'p2p' : l.type === 2 ? 'transit' : l.type === 4 ? 'virtual' : l.type},${l.metric},${l.ifaceId},${l.nbrIfaceId},${l.nbrRouterId}`).join(';');
  if (b.attached !== undefined) f.attached = b.attached.join(',');
  if (b.priority !== undefined) f.priority = b.priority;
  if (b.linkLocal !== undefined) f.linkLocal = b.linkLocal;
  if (b.prefixes !== undefined) f.prefixes = b.prefixes.map((p) => `${p.prefix}/${p.prefixLen}${b.type === K.intraAreaPrefix ? `,${p.metric}` : ''}${p.options === undefined || p.options === 0 ? '' : `,${p.options}`}`).join(';');
  if (b.ref !== undefined) Object.assign(f, { refType: b.ref.lsType, refLsId: u32ToIpv4(b.ref.lsId), refAdvRouter: b.ref.advRouter });
  if (b.metric !== undefined) f.metric = b.metric;
  if (b.destRouterId !== undefined) f.destRouterId = b.destRouterId;
  if (b.external !== undefined) {
    f.e2 = b.external.e2;
    if (b.external.forward !== undefined) f.forward = b.external.forward;
    if (b.external.tag !== undefined) f.tag = b.external.tag;
    if (b.external.ref !== undefined) { f.refType = b.external.ref.lsType; f.refLsId = b.external.ref.lsId; }
  }
  return f;
}

const age = (row: Ospf6DbRow, now: SimTime, update: boolean): number => Math.min(LSA_MAX_AGE_S, lsaAgeAt(row, now) + (update ? 1 : 0));
const header = (w: Pick<Ospf6LsaWire, 'type' | 'lsid' | 'advRouter' | 'seq' | 'checksum' | 'length' | 'age'>): LayerSpec => ({
  proto: 'ospf6-lsa', fields: { age: w.age, lsType: w.type, lsId: w.lsid, advRouter: w.advRouter, seq: w.seq, checksum: w.checksum, length: w.length },
});

/** Numeric area order, then deterministic link-scope order, then AS scope. */
export function compareOspf6Lsas(a: Ospf6DbRow, b: Ospf6DbRow): number {
  const rank = (s: string): number => isIpv4(s) ? 0 : s === 'as' ? 2 : 1;
  const scopes = rank(a.scope) - rank(b.scope) || (isIpv4(a.scope) && isIpv4(b.scope) ? ipv4ToU32(a.scope) - ipv4ToU32(b.scope) : a.scope < b.scope ? -1 : a.scope > b.scope ? 1 : 0);
  return scopes || a.type - b.type || ipv4ToU32(a.lsid) - ipv4ToU32(b.lsid) || ipv4ToU32(a.advRouter) - ipv4ToU32(b.advRouter);
}

export function ospf6TableRow(r: Ospf6DbRow): Ospf6LsaRow {
  return {
    key: r.key, scope: r.scope, lsType: r.type, lsId: ipv4ToU32(r.lsid), advRouter: r.advRouter,
    seq: r.seq, age: r.maxAge === true ? LSA_MAX_AGE_S : r.ageAtInstall, checksum: r.checksum, updatedAt: r.installedAt,
    ...(r.links === undefined ? {} : { links: r.links }), ...(r.attached === undefined ? {} : { attached: r.attached }),
    ...(r.linkLocal === undefined ? {} : { linkLocal: r.linkLocal }), ...(r.prefixes === undefined ? {} : { prefixes: r.prefixes }),
    ...(r.ref === undefined ? {} : { ref: r.ref }),
    ...(r.type === K.router || r.type === K.network || r.type === K.link || r.type === K.interAreaRouter ? { options: r.options } : {}),
    ...(r.flags === undefined ? {} : { flags: r.flags }), ...(r.metric === undefined ? {} : { metric: r.metric }),
    ...(r.destRouterId === undefined ? {} : { destRouterId: r.destRouterId }), ...(r.external === undefined ? {} : { external: r.external }),
  };
}

export const OSPF_V6_LSA: OspfLsaOps<Ospf6LsaBody, Ospf6LsaWire> = {
  proto: 'ospf6-lsa', keyOf: ospf6LsaKey, wireOf: ospf6WireOf,
  isKnownType: (type) => (kinds as readonly number[]).includes(type),
  scopeOf: (type, scope, port) => (type & 0x6000) === 0x4000 ? 'as' : (type & 0x6000) === 0 ? scope.startsWith('link:') ? scope : `link:${port}` : scope,
  forIface: (rows, i) => [...rows].filter((r) => r.scope === 'as' || r.scope === i.area || r.scope === `link:${i.port}`),
  floodsOn: (scope, i) => scope === 'as' || scope === i.area || scope === `link:${i.port}`,
  sorted: (rows) => [...rows].sort(compareOspf6Lsas),
  layerOf: (row, now) => ({ proto: 'ospf6-lsa', fields: { ...ospf6BodyFields(row), seq: row.seq, age: age(row, now, true), ...(row.wireBody === undefined ? {} : { bodyBytes: row.wireBody }) } }),
  headerLayerOf: (row, now) => header({ ...row, age: age(row, now, false) }),
  wireHeaderLayerOf: header,
  rowOf(w, scope, now, self) {
    const { age: initialAge, checksumValid: _valid, ...body } = w;
    return { ...body, key: ospf6LsaKey(scope, w.type, w.lsid, w.advRouter), scope, ageAtInstall: initialAge, installedAt: now, self, updatedAt: now, ...(initialAge >= LSA_MAX_AGE_S ? { maxAge: true } : {}) };
  },
  selfRowOf(key, scope, body, seq, now) {
    const bytes = ospf6LsaCodec.encode({ ...ospf6BodyFields(body), seq, age: 0 }, new Uint8Array());
    const checksum = (bytes[16]! << 8) | bytes[17]!;
    return { ...body, key, scope, seq, ageAtInstall: 0, installedAt: now, checksum, length: bytes.length, self: true, updatedAt: now };
  },
  bodyEqual(a, b) {
    const keys: readonly (keyof Ospf6LsaBody)[] = ['type', 'lsid', 'advRouter', 'options', 'flags', 'links', 'attached', 'priority', 'linkLocal', 'prefixes', 'ref', 'metric', 'destRouterId', 'external'];
    return keys.every((key) => JSON.stringify(a[key]) === JSON.stringify(b[key]));
  },
  text: (r) => `${ospf6LsaText(r.type)} ${ipv4ToU32(r.lsid)} adv ${r.advRouter} seq 0x${r.seq.toString(16)}`,
  requestEntryOf: (type, id, adv) => `${type}:${id}:${adv}`,
  parseRequests: (text) => text.split(';').filter(Boolean).flatMap((e) => {
    const [type, lsid, advRouter] = e.split(':');
    return lsid !== undefined && advRouter !== undefined && isIpv4(lsid) && isIpv4(advRouter) && /^\d+$/.test(type!) ? [{ type: Number(type), lsid, advRouter }] : [];
  }),
  routerType: K.router,
};
