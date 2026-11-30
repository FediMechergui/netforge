import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { SnmpV3User } from '../src/contracts/process.js';
import { md5HexOf } from '../src/core/md5.js';
import { snmpCodec, snmpVarbindsText } from '../src/pdu/codecs/snmp.js';
import { createSnmpUsm, localizeSnmpMd5, snmpEngineId, snmpHmacMd5 } from '../src/protocols/snmp-usm.js';

const clock = { id: snmpEngineId('r1'), boots: 1, time: 100 };
const user: SnmpV3User = { name: 'monitor', level: 'authNoPriv', authProto: 'md5', authKey: 'maplesyrup', privKey: 'private-value' };
const pdu = { pdu: 'response', msgId: 17, requestId: 19, varbinds: snmpVarbindsText([{ oid: '1.3.6.1.2.1.1.5.0', value: { type: 'octets', value: 'SECRET-HOSTNAME' } }]) };
describe('USM wire protection', () => {
  it('matches RFC 3414 A.3.1 key localization and independently computed HMAC', () => {
    const id = new Uint8Array(12); id[11] = 2;
    expect(md5HexOf(localizeSnmpMd5('maplesyrup', id))).toBe('526f5eed9fcce26f8964c2930787d82b');
    const key = new Uint8Array(80).fill(0xaa), message = new TextEncoder().encode('USM digest coverage');
    expect(md5HexOf(snmpHmacMd5(key, message))).toBe(createHmac('md5', key).update(message).digest('hex'));
    const usm = createSnmpUsm(), fields = usm.protect(pdu, user, clock, 1), bytes = snmpCodec.encode(fields, new Uint8Array());
    const range = snmpCodec.decode(bytes, 0, bytes.length).fieldRanges!.authParams!;
    const zeroed = bytes.slice(); zeroed.fill(0, range[0], range[0] + range[1]);
    expect(md5HexOf(fields.authParams as Uint8Array)).toBe(createHmac('md5', localizeSnmpMd5(user.authKey!, clock.id)).update(zeroed).digest('hex').slice(0, 24));
  });
  it.each(['md5', 'sha'] as const)('shows authNoPriv and hides authPriv plaintext with %s, rejects wrong keys and corruption', (authProto) => {
    const usm = createSnmpUsm();
    for (const level of ['authNoPriv', 'authPriv'] as const) {
      const u = { ...user, authProto, level }, fields = usm.protect(pdu, u, clock, 13), bytes = snmpCodec.encode(fields, new Uint8Array());
      expect(new TextDecoder().decode(bytes).includes('SECRET-HOSTNAME')).toBe(level === 'authNoPriv');
      expect(fields.varbinds === undefined).toBe(level === 'authPriv');
      expect(usm.open(bytes, fields, u)).toMatchObject({ ok: true, fields: { requestId: 19, varbinds: pdu.varbinds } });
      expect(usm.open(bytes, fields, { ...u, authKey: 'incorrect-key' })).toEqual({ ok: false, error: 'wrongDigest' });
      const corrupted = bytes.slice(); corrupted[corrupted.length - 1] = corrupted[corrupted.length - 1]! ^ 1;
      const decoded = snmpCodec.decode(corrupted, 0, corrupted.length);
      expect(usm.open(corrupted, decoded.fields, u)).toEqual({ ok: false, error: 'wrongDigest' });
      if (level === 'authPriv') {
        expect(usm.open(bytes, fields, { ...u, privKey: 'incorrect-key' })).toEqual({ ok: false, error: 'decryptionError' });
        expect(usm.protect(pdu, u, clock, 14).encrypted).not.toEqual(fields.encrypted);
      }
    }
  });
});
