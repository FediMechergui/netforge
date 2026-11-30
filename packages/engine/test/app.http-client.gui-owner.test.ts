import { describe, expect, it } from 'vitest';
import { SEC } from '../src/contracts/time.js';
import { HTTP_CLIENT_RETAINED_TABS } from '../src/protocols/http-client.js';
import { API_AUTH, API_URL, automationHttpWorld, httpCalls, saveFile } from './automation-http.fixtures.js';

describe('HTTP API GUI owner', () => {
  it('retains status, ordered response headers and text while script calls retain no response bodies', () => {
    const sim = automationHttpWorld();
    const token = sim.hostRequest('dev', { app: 'http.request', method: 'GET', url: API_URL, headers: [API_AUTH] }).requestId;
    sim.runFor(3 * SEC);
    expect(httpCalls(sim)[token]).toMatchObject({ phase: 'done', status: 200, reason: 'OK' });
    expect(httpCalls(sim)[token]?.['body']).toContain('SW1');
    const headers = httpCalls(sim)[token]?.['headers'] as string[][];
    expect(headers.some(([name, value]) => name?.toLowerCase() === 'content-type' && value?.includes('yang-data'))).toBe(true);
    headers[0]![1] = 'mutated';
    expect(httpCalls(sim)[token]?.['headers']).not.toEqual(headers);

    saveFile(sim, 'read.py', `import requests\nprint(requests.get("${API_URL}", auth=("admin", "Lab-Pass1")).status_code)\n`);
    sim.hostRequest('dev', { app: 'script.run', file: 'read.py' });
    sim.runFor(3 * SEC);
    const scriptCalls = Object.entries(httpCalls(sim)).filter(([key]) => key.startsWith('script:'));
    expect(scriptCalls).toHaveLength(1);
    expect(scriptCalls[0]![1]).toMatchObject({ phase: 'done', status: 200 });
    expect(scriptCalls[0]![1]).not.toHaveProperty('body');
    expect(scriptCalls[0]![1]).not.toHaveProperty('headers');
  });

  it('shows authentication and transport failures, handles HEAD, and bounds retained history', () => {
    const sim = automationHttpWorld();
    const auth = sim.hostRequest('dev', { app: 'http.request', method: 'GET', url: API_URL }).requestId;
    const head = sim.hostRequest('dev', { app: 'http.request', method: 'HEAD', url: API_URL, headers: [API_AUTH] }).requestId;
    const invalid = sim.hostRequest('dev', { app: 'http.request', method: 'GET', url: 'invalid address' }).requestId;
    sim.runFor(3 * SEC);
    expect(httpCalls(sim)[auth]).toMatchObject({ phase: 'done', status: 401 });
    expect(httpCalls(sim)[auth]?.['body']).toBeTypeOf('string');
    expect(httpCalls(sim)[head]).toMatchObject({ phase: 'done', body: '' });
    expect(httpCalls(sim)[invalid]).toMatchObject({ phase: 'error' });
    expect(httpCalls(sim)[invalid]).not.toHaveProperty('body');
    for (let n = 0; n < HTTP_CLIENT_RETAINED_TABS + 2; n++) sim.hostRequest('dev', { app: 'http.request', method: 'GET', url: 'invalid address' });
    expect(Object.keys(httpCalls(sim))).toHaveLength(HTTP_CLIENT_RETAINED_TABS);
    expect(httpCalls(sim)[auth]).toBeUndefined();
  });
});
