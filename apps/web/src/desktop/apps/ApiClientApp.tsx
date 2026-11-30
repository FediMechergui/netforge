import { useEffect, useRef, useState } from 'react';
import type { DeviceSnapshot, HostAppRequest, HttpMethod } from '@netforge/engine';
import { engine } from '../../bridge/client';
import { useStore } from '../../store/store';
import { isReviewing } from '../../timeline/timeline-client';
import { DeviceGone, deviceBusyReason, processState, useDeviceById, type DesktopAppProps } from '../shared';
import './api-client.css';

export const API_METHODS: readonly HttpMethod[] = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'];
export interface ApiClientForm { method: HttpMethod; url: string; headers: string; body: string; auth: 'none' | 'basic'; user: string; password: string }
export const DEFAULT_API_FORM: ApiClientForm = { method: 'GET', url: '', headers: 'Accept: application/yang-data+json', body: '', auth: 'none', user: '', password: '' };

/** Form values are sent to the simulated host, never to the browser's network stack. */
export function apiRequestOf(form: ApiClientForm): Extract<HostAppRequest, { app: 'http.request' }> {
  if (!API_METHODS.includes(form.method)) throw new Error('Choose an HTTP method.');
  const url = form.url.trim();
  let parsed: URL;
  try { parsed = new URL(url); } catch { throw new Error('Enter a complete http:// or https:// address.'); }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || url.length > 4096) throw new Error('Use an HTTP or HTTPS address without embedded credentials, at most 4096 characters.');
  const headers: [string, string][] = [];
  for (const line of form.headers.split(/\r?\n/)) {
    if (line.trim() === '') continue;
    const colon = line.indexOf(':');
    const name = line.slice(0, colon).trim(), value = line.slice(colon + 1).trim();
    if (colon < 1 || !/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name) || name.length > 256 || value.length > 8192 || /[\r\n\0]/.test(value)) throw new Error('Write each header as Name: value on its own line.');
    headers.push([name, value]);
  }
  if (form.auth === 'basic') {
    if (form.user.trim() === '' || /[:\r\n]/.test(form.user) || form.user.length > 255 || form.password.length > 1024) throw new Error('Enter a username without a colon or line break (up to 255 characters) and a password up to 1024 characters.');
    if (headers.some(([name]) => name.toLowerCase() === 'authorization')) throw new Error('Remove the Authorization header before choosing Basic authentication.');
    const bytes = new TextEncoder().encode(`${form.user}:${form.password}`);
    headers.push(['Authorization', `Basic ${btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(''))}`]);
  }
  if (headers.length > 64 || headers.reduce((n, [name, value]) => n + name.length + value.length + 4, 0) > 65_536) throw new Error('Limit the headers to 64 entries and 64 KiB.');
  if (new TextEncoder().encode(form.body).length > 1_048_576) throw new Error('Limit the request body to 1 MiB of UTF-8 text.');
  return { app: 'http.request', method: form.method, url, ...(headers.length ? { headers } : {}), ...(form.body !== '' ? { body: form.body } : {}) };
}

export interface ApiResponse { method: string; url: string; phase: string; status?: number; reason?: string; headers?: readonly (readonly [string, string])[]; body?: string; error?: string }
export function apiResponseOf(device: Pick<DeviceSnapshot, 'processes'>, token: string): ApiResponse | undefined {
  const calls = processState(device, 'http-client')?.['requests'];
  if (calls === null || typeof calls !== 'object') return undefined;
  const value = (calls as Record<string, unknown>)[token];
  if (value === null || typeof value !== 'object') return undefined;
  const row = value as Record<string, unknown>;
  if (typeof row['method'] !== 'string' || typeof row['url'] !== 'string' || typeof row['phase'] !== 'string') return undefined;
  return {
    method: row['method'], url: row['url'], phase: row['phase'],
    ...(typeof row['status'] === 'number' ? { status: row['status'] } : {}),
    ...(typeof row['reason'] === 'string' ? { reason: row['reason'] } : {}),
    ...(typeof row['body'] === 'string' ? { body: row['body'] } : {}),
    ...(typeof row['error'] === 'string' ? { error: row['error'] } : {}),
    ...(Array.isArray(row['headers']) ? { headers: row['headers'].filter((h): h is [string, string] => Array.isArray(h) && h.length === 2 && h.every((v) => typeof v === 'string')).map(([name, value]) => [name, value] as const) } : {}),
  };
}

export function apiBodyText(body: string, pretty: boolean): string {
  if (!pretty || body === '') return body;
  try { return JSON.stringify(JSON.parse(body), null, 2); } catch { return body; }
}

export function ApiResponseView({ response, pretty = true }: { response: ApiResponse; pretty?: boolean }) {
  return <section className="api-response" aria-label="API response">
    <p className="desk-mono">{response.method} {response.url}</p>
    <p role="status">{response.phase === 'done' ? `${response.status ?? ''} ${response.reason ?? ''}` : response.phase === 'error' ? `Request failed: ${response.error ?? 'no response'}` : `Request ${response.phase}. Advance the simulation to receive the response.`}</p>
    {response.headers && <details><summary>Response headers ({response.headers.length})</summary><table className="desk-table"><thead><tr><th scope="col">Header</th><th scope="col">Value</th></tr></thead><tbody>{response.headers.map(([name, value], i) => <tr key={i}><td>{name}</td><td>{value}</td></tr>)}</tbody></table></details>}
    {response.body !== undefined && (response.body === '' ? <p className="desk-empty">The response has no body.</p> : <pre className="api-body desk-mono" tabIndex={0} aria-label="Response body">{apiBodyText(response.body, pretty)}</pre>)}
  </section>;
}

export function ApiClientApp({ deviceId }: DesktopAppProps) {
  const device = useDeviceById(deviceId), epoch = useStore((s) => s.epoch);
  const reviewing = useStore((s) => isReviewing(s.timeline?.review));
  const [form, setForm] = useState<ApiClientForm>({ ...DEFAULT_API_FORM });
  const [recent, setRecent] = useState<readonly { token: string; method: string; url: string }[]>([]);
  const [token, setToken] = useState<string | null>(null), [error, setError] = useState(''), [sending, setSending] = useState(false), [pretty, setPretty] = useState(true);
  const generation = useRef(0);
  useEffect(() => { generation.current++; setRecent([]); setToken(null); setForm({ ...DEFAULT_API_FORM }); setSending(false); setError(''); return () => { generation.current++; }; }, [deviceId, epoch]);
  if (device === undefined) return <DeviceGone />;
  if (processState(device, 'http-client') === undefined) return <p className="desk-note">This device does not have an HTTP client.</p>;
  const blocked = reviewing ? 'Return to now to send an API request.' : deviceBusyReason(device);
  const response = token === null ? undefined : apiResponseOf(device, token);
  const pending = response !== undefined && !['done', 'error'].includes(response.phase);
  const edit = (patch: Partial<ApiClientForm>) => setForm((current) => ({ ...current, ...patch }));
  return <div className="desk-app api-app">
    <p>Send HTTP requests from {device.name} to devices in this network.</p>
    <form className="desk-form" onSubmit={(event) => {
      event.preventDefault(); if (blocked !== undefined || sending || pending) return;
      let request: Extract<HostAppRequest, { app: 'http.request' }>;
      try { request = apiRequestOf(form); } catch (err) { setError(err instanceof Error ? err.message : String(err)); return; }
      const id = ++generation.current; setSending(true); setError('');
      void engine.hostRequest(deviceId, request).then((ticket) => {
        if (generation.current !== id) return;
        setToken(ticket.requestId); setRecent((items) => [...items, { token: ticket.requestId, method: request.method, url: request.url }].slice(-8));
      }, (err: unknown) => { if (generation.current === id) setError(err instanceof Error ? err.message : String(err)); }).finally(() => { if (generation.current === id) setSending(false); });
    }}>
      <div className="api-target"><label className="desk-field">Method<select className="select" value={form.method} onChange={(e) => edit({ method: e.target.value as HttpMethod })}>{API_METHODS.map((method) => <option key={method} value={method}>{method}</option>)}</select></label><label className="desk-field">URL<input className="input desk-mono" required value={form.url} onChange={(e) => edit({ url: e.target.value })} placeholder="https://10.0.99.11/restconf/data/nf-native:native" /></label></div>
      <label className="desk-field">Authentication<select className="select" value={form.auth} onChange={(e) => edit({ auth: e.target.value as ApiClientForm['auth'] })}><option value="none">None</option><option value="basic">Basic</option></select></label>
      {form.auth === 'basic' && <div className="api-credentials"><label className="desk-field">Username<input className="input" autoComplete="off" value={form.user} onChange={(e) => edit({ user: e.target.value })} /></label><label className="desk-field">Password<input className="input" type="password" autoComplete="off" value={form.password} onChange={(e) => edit({ password: e.target.value })} /></label></div>}
      <label className="desk-field">Headers<textarea className="input desk-mono" rows={3} spellCheck={false} value={form.headers} onChange={(e) => edit({ headers: e.target.value })} /></label>
      <label className="desk-field">Request body<textarea className="input desk-mono" rows={5} spellCheck={false} value={form.body} onChange={(e) => edit({ body: e.target.value })} /></label>
      <p className="desk-hint">For RESTCONF JSON writes, add Content-Type: application/yang-data+json. A write changes the target device.</p>
      {blocked && <p className="desk-note">{blocked}</p>}
      <button className="btn btn-primary" type="submit" disabled={blocked !== undefined || sending || pending}>{sending ? 'Sending…' : pending ? 'Waiting for response…' : 'Send request'}</button>
    </form>
    {error && <p role="alert" className="desk-error">{error}</p>}
    {recent.length > 0 && <label className="desk-field">Requests in this window<select className="select" value={token ?? ''} onChange={(e) => setToken(e.target.value || null)}>{[...recent].reverse().map((item) => <option key={item.token} value={item.token}>{item.method} {item.url} ({item.token})</option>)}</select></label>}
    <label><input type="checkbox" checked={pretty} onChange={(e) => setPretty(e.target.checked)} /> Format JSON responses</label>
    {response && <ApiResponseView response={response} pretty={pretty} />}
    {token && !response && <p role="status">Waiting for request {token} to appear. Older results may have left the host’s retained history.</p>}
  </div>;
}
