import { describe, expect, it } from 'vitest';
import type { HostAppRequest } from '../src/contracts/simulation.js';
import { SEC } from '../src/contracts/time.js';
import { API_AUTH, API_URL, automationHttpWorld, httpCalls } from './automation-http.fixtures.js';

describe('hostRequest API boundary', () => {
  it('refuses malformed input before consuming a ticket or changing the world, recording the refusal', () => {
    const sim = automationHttpWorld();
    const before = JSON.stringify({ snapshot: sim.snapshot(), trace: sim.trace(0), position: sim.position() });
    for (const bad of [
      { method: 'OPTIONS' }, { url: '' }, { url: 'x'.repeat(4097) },
      { headers: [['X', 'bad\r\nheader']] }, { headers: [['invalid name', 'value']] },
      { headers: ['X:value'] }, { headers: Array.from({ length: 65 }, () => ['X', 'value']) },
      { body: 42 }, { body: 'x'.repeat(1_048_577) }, { body: '\u00e9'.repeat(600_000) },
    ]) {
      expect(() => sim.hostRequest('dev', { app: 'http.request', method: 'GET', url: API_URL, ...bad } as HostAppRequest)).toThrow();
      expect(JSON.stringify({ snapshot: sim.snapshot(), trace: sim.trace(0), position: sim.position() })).toBe(before);
      expect(sim.journal().entries.at(-1)).toMatchObject({ threw: true, op: { op: 'hostRequest' } });
    }
    expect(sim.hostRequest('dev', { app: 'http.request', method: 'GET', url: API_URL }).requestId).toBe('r_1');
  });

  it('passes a UTF-8 JSON body through the real API and leaves the caller headers intact', () => {
    const sim = automationHttpWorld();
    const headers: [string, string][] = [[...API_AUTH], ['Content-Type', 'application/yang-data+json']];
    const sent = structuredClone(headers);
    const token = sim.hostRequest('dev', { app: 'http.request', method: 'PUT', url: API_URL, headers, body: '{"nf-native:hostname":"API-SW"}' }).requestId;
    sim.runFor(3 * SEC);
    expect(httpCalls(sim)[token]?.['status']).toBe(204);
    expect(headers).toEqual(sent);
    const read = sim.hostRequest('dev', { app: 'http.request', method: 'GET', url: API_URL, headers: [API_AUTH] }).requestId;
    sim.runFor(3 * SEC);
    expect(httpCalls(sim)[read]?.['body']).toContain('API-SW');
  });
});
