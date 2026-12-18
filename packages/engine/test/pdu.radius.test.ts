import { describe, expect, it } from 'vitest';
import { createHash, createHmac } from 'node:crypto';
import { radiusRequest, radiusResponse, radiusSummary, readRadiusRequest, readRadiusResponse } from '../src/pdu/codecs/radius.js';

const key = 'lab-fixture-11';
const req = {type: 'Login', nas: 'edge', user: 'tutor', password: 'Lab access only! short'} as const;
const login = radiusRequest(req, 31, 'edge/1', key);

describe('Simulated RADIUS datagrams', () => {
  it('encodes an Access-Request with a verified Message-Authenticator and hides all password blocks', () => {
    expect(login.slice(0, 2)).toEqual(Uint8Array.of(1, 31));
    expect(Buffer.from(login).includes(Buffer.from('Lab access'))).toBe(false);
    const check = login.slice();
    check.fill(0, 22, 38);
    expect(Buffer.from(login.slice(22, 38))).toEqual(createHmac('md5', key).update(check).digest());
    expect(readRadiusRequest(login, key)).toEqual(req);
    expect(radiusSummary(login)).toEqual(expect.objectContaining({name: 'Access-Request', user: 'tutor', nas: 'edge', signed: true}));
    expect(JSON.stringify(radiusSummary(login))).not.toContain('password');
  });
  it.each(['admin', 'operator', 'reject'] as const)('binds %s to the exact request, key and identifier', result => {
    const response = radiusResponse(login, result, key);
    expect(readRadiusResponse(response, login, key)).toBe(result);
    const verification = response.slice();
    verification.set(login.slice(4, 20), 4);
    expect(Buffer.from(response.slice(4, 20))).toEqual(createHash('md5').update(verification).update(key).digest());
    expect(readRadiusResponse(response, radiusRequest(req, 31, 'edge/2', key), key)).toBeUndefined();
    expect(readRadiusResponse(response, radiusRequest(req, 30, 'edge/1', key), key)).toBeUndefined();
    expect(readRadiusResponse(response, login, 'different')).toBeUndefined();
    for (const i of [0, 2, 5, 23, response.length - 1]) {
      const damaged = response.slice();
      damaged[i] = damaged[i]! ^ 1;
      expect(readRadiusResponse(damaged, login, key)).toBeUndefined();
    }
  });
  it.each(['Start', 'Stop'] as const)('checks the %s accounting request and response independently', type => {
    const event = {type, user: 'tutor', nas: 'edge', session: 'edge/43', seconds: type === 'Start' ? 0 : 125};
    const bytes = radiusRequest(event, 32, '', key);
    const copy = bytes.slice();
    copy.fill(0, 4, 20);
    expect(Buffer.from(bytes.slice(4, 20))).toEqual(createHash('md5').update(copy).update(key).digest());
    expect(readRadiusRequest(bytes, key)).toEqual(event);
    expect(readRadiusRequest(bytes, 'wrong-key')).toBeUndefined();
    expect(radiusSummary(bytes)?.event).toBe(type);
    expect(readRadiusResponse(radiusResponse(bytes, 'ack', key), bytes, key)).toBe('ack');
    expect(readRadiusResponse(radiusResponse(bytes, 'admin', key), bytes, key)).toBeUndefined();
  });
  it('drops truncated, ambiguous, oversized and unauthenticated messages', () => {
    for (let i = 0; i < login.length; i++) expect(readRadiusRequest(login.slice(0, i), key)).toBeUndefined();
    for (const [i, n] of [[21, 0], [21, 255], [20, 1], [40, 0]] as const) {
      const broken = login.slice();
      broken[i] = n;
      expect(readRadiusRequest(broken, key)).toBeUndefined();
    }
    expect(readRadiusRequest(login, 'wrong')).toBeUndefined();
    expect(readRadiusRequest(new Uint8Array(4097), key)).toBeUndefined();
    expect(() => radiusRequest({...req, password: 'x'.repeat(129)}, 0, '', key)).toThrow();
    expect(() => radiusRequest(req, 256, '', key)).toThrow();
  });
});
