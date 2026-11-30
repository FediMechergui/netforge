import { describe, expect, it } from 'vitest';
import type { FieldValue } from '../src/contracts/pdu.js';
import { ospf6LsaCodec } from '../src/pdu/codecs/ospf6.js';
import { ospf6WireOf, OSPF_V6_LSA } from '../src/protocols/ospf/lsdb-v6.js';

const header = { lsId: '0.0.0.7', advRouter: '9.9.9.9', seq: 0x80000005, age: 10 };
const encode = (fields: Readonly<Record<string, FieldValue | undefined>>) => {
  const clean: Record<string, FieldValue> = { ...header };
  for (const [key, value] of Object.entries(fields)) if (value !== undefined) clean[key] = value;
  return ospf6LsaCodec.encode(clean, new Uint8Array());
};
const decode = (bytes: Uint8Array) => ospf6LsaCodec.decode(bytes, 0, bytes.length);

describe('OSPFv3 lossless LSA flooding', () => {
  it.each([
    { lsType: 0x2002, attached: '9.9.9.9' },
    { lsType: 0x2003, metric: 1, prefixes: '2001:db8::/64' },
    { lsType: 0x2004, metric: 1, destRouterId: '9.9.9.9' },
    { lsType: 0x4005, metric: 1, prefixes: '2001:db8::/64', refType: 0x2001, refLsId: '0.0.0.0' },
    { lsType: 8, linkLocal: 'fe80::9', prefixes: '2001:db8::/64' },
    { lsType: 0x2009, refType: 0x2001, refLsId: '0.0.0.0', refAdvRouter: '9.9.9.9', prefixes: '2001:db8::/64,1' },
  ])('rejects length/count mismatch in a valid-checksum type $lsType body', (fields) => {
    const valid = encode(fields), body = new Uint8Array(valid.length - 19);
    body.set(valid.slice(20));
    const malformed = encode({ lsType: fields.lsType, bodyBytes: body });
    const decoded = decode(malformed);
    expect(decoded.fields.checksumValid).toBe(true); expect(decoded.error).toBeDefined();
  });
  it.each([
    { lsType: 8, linkLocal: 'fe80::9', prefixes: '2001:db8:9::/64,1' },
    { lsType: 0x2009, refType: 0x2001, refLsId: '0.0.0.0', refAdvRouter: '9.9.9.9', prefixes: '2001:db8:9::/64,12,1' },
    { lsType: 0x2003, metric: 12, prefixes: '2001:db8:9::/64,1' },
    { lsType: 0x4005, metric: 12, e2: true, forward: '2001:db8::9', tag: 42, refType: 0x2001, refLsId: '0.0.0.33', prefixes: '2001:db8:9::/64,1' },
  ])('preserves prefix options and every received byte for type $lsType', (fields) => {
    const original = encode(fields);
    const decoded = decode(original);
    expect(decoded.error).toBeUndefined();
    expect(decoded.fields.checksumValid).toBe(true);
    expect(decoded.fields.prefixes).toBe(fields.prefixes);
    const wire = ospf6WireOf(decoded.fields, original)!;
    expect(wire.prefixes![0]!.options).toBe(1);
    if (fields.lsType === 0x4005) expect(wire.external!.ref).toEqual({ lsType: 0x2001, lsId: '0.0.0.33' });
    const row = OSPF_V6_LSA.rowOf(wire, fields.lsType === 8 ? 'link:a' : fields.lsType === 0x4005 ? 'as' : '0.0.0.0', 0, false);
    const forwarded = encode(OSPF_V6_LSA.layerOf(row, 0).fields);
    expect(forwarded.slice(2)).toEqual(original.slice(2));
    expect(decode(forwarded).fields).toMatchObject({ age: 11, checksum: row.checksum, length: row.length, checksumValid: true });
  });

  it('retains unknown router-link kinds and reserved bits when forwarding a valid received body', () => {
    const source = encode({ lsType: 0x2001, links: 'p2p,1,7,8,8.8.8.8' });
    const body = source.slice(20);
    body[0] = 0x81; body[4] = 99; body[5] = 0x55;
    const original = encode({ lsType: 0x2001, bodyBytes: body });
    const decoded = decode(original);
    expect(decoded.error).toBeUndefined();
    const wire = ospf6WireOf(decoded.fields, original)!;
    expect(wire.links![0]!.type).toBe(99);
    const row = OSPF_V6_LSA.rowOf(wire, '0.0.0.0', 0, false);
    expect(encode(OSPF_V6_LSA.layerOf(row, 0).fields).slice(2)).toEqual(original.slice(2));
  });

  it('refuses incomplete type-4 bodies and prefix option values outside an octet', () => {
    const bytes = encode({ lsType: 0x2004, bodyBytes: new Uint8Array() });
    const decoded = decode(bytes);
    expect(decoded.fields.checksumValid).toBe(true);
    expect(decoded.error).toContain('body truncated');
    expect(ospf6WireOf(decoded.fields, bytes)).toBeUndefined();
    for (const value of [-1, 256, 1.5]) expect(() => encode({ lsType: 0x2003, prefixes: `2001:db8::/64,${value}` })).toThrow();
  });
});
