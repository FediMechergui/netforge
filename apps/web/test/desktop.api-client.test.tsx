import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
const state = vi.hoisted(() => ({} as Record<string, unknown>));
vi.mock('../src/bridge/client', () => ({ engine: { hostRequest: vi.fn() } }));
vi.mock('../src/store/store', () => ({ useStore: (select: (s: Record<string, unknown>) => unknown) => select(state) }));
import { ApiClientApp, ApiResponseView, DEFAULT_API_FORM, apiBodyText, apiRequestOf } from '../src/desktop/apps/ApiClientApp';
import { device, snapshot } from './canvas-fixtures';

beforeEach(() => { state['epoch'] = 1; state['timeline'] = { review: null }; });
describe('API client desktop', () => {
  it('builds typed requests, encodes Basic credentials and rejects ambiguous or malformed inputs', () => {
    const form = { ...DEFAULT_API_FORM, url: ' https://10.0.0.1/restconf/data ', auth: 'basic' as const, user: 'admin', password: 'Lab-pass', method: 'PUT' as const, body: '{"name":"lab"}' };
    expect(apiRequestOf(form)).toEqual({ app: 'http.request', method: 'PUT', url: form.url.trim(), body: form.body, headers: [['Accept', 'application/yang-data+json'], ['Authorization', `Basic ${btoa('admin:Lab-pass')}`]] });
    for (const patch of [{ url: 'ftp://10.0.0.1' }, { url: 'https://admin:pass@10.0.0.1' }, { headers: 'bad' }, { headers: 'Authorization: custom' }, { user: 'a:b' }, { body: 'x'.repeat(1_048_577) }]) expect(() => apiRequestOf({ ...form, ...patch })).toThrow();
    expect(apiRequestOf({ ...DEFAULT_API_FORM, url: 'http://10.0.0.1', headers: '' })).not.toHaveProperty('body');
  });
  it('renders status, headers and escaped response data, with a raw text fallback', () => {
    const html = renderToStaticMarkup(createElement(ApiResponseView, { response: { method: 'GET', url: 'https://10.0.0.1', phase: 'done', status: 401, reason: 'Unauthorized', headers: [['WWW-Authenticate', 'Basic']], body: '{"message":"<script>alert(1)</script>"}' } }));
    expect(html).toContain('401 Unauthorized'); expect(html).toContain('WWW-Authenticate'); expect(html).not.toContain('<script>');
    expect(apiBodyText('{"a":1}', true)).toBe('{\n  "a": 1\n}');
    expect(apiBodyText('<html>test</html>', true)).toBe('<html>test</html>');
    expect(renderToStaticMarkup(createElement(ApiResponseView, { response: { method: 'GET', url: 'bad', phase: 'error', error: 'No route' } }))).toContain('No route');
  });
  it('offers all methods and disables sending in review', () => {
    const dev = device('pc', 0, 0, [], { processes: [{ process: 'http-client', state: {} }] }); state['snapshot'] = snapshot([dev]);
    const render = () => renderToStaticMarkup(createElement(ApiClientApp, { deviceId: 'pc', windowId: 1 }));
    for (const method of ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']) expect(render()).toMatch(new RegExp(`<option value="${method}"[^>]*>${method}</option>`));
    state['timeline'] = { review: { atLive: false, t: 1 } };
    expect(render()).toContain('Return to now'); expect(render()).toMatch(/type="submit" disabled=""/);
  });
});
