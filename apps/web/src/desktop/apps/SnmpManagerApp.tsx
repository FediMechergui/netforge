import { useEffect, useRef, useState } from 'react';
import type { DeviceSnapshot, HostAppRequest, SnmpResultEvent, SnmpTrapRow, SnmpValue } from '@netforge/engine';
import { MIB_OBJECTS, isIpv4, isOid, normalizeOid } from '@netforge/engine/pure';
import { SEC } from '@netforge/engine/contracts';
import { engine } from '../../bridge/client';
import { useStore } from '../../store/store';
import { isReviewing } from '../../timeline/timeline-client';
import { DeviceGone, deviceBusyReason, processState, useDeviceById, type DesktopAppProps } from '../shared';

type Request = Extract<HostAppRequest, { app: 'snmp' }>;
type User = NonNullable<Request['user']>;
export interface SnmpForm {
  target: string; community: string; oid: string; op: Request['op']; valueType: SnmpValue['type']; value: string; maxRepetitions: string;
  version: '2c' | '3'; userName: string; level: User['level']; authProto: 'md5' | 'sha'; authKey: string; privKey: string;
}
export const DEFAULT_SNMP_FORM: SnmpForm = { target: '', community: 'public', oid: '1.3.6.1.2.1.1.5.0', op: 'get', valueType: 'octets', value: '', maxRepetitions: '10', version: '2c', userName: '', level: 'authPriv', authProto: 'md5', authKey: '', privKey: '' };

export function snmpRequestOf(form: SnmpForm): Request {
  const target = form.target.trim();
  if (target === '' || target.length > 253 || /\s/.test(target)) throw new Error('Enter an IPv4 address or host name.');
  if (form.version === '2c' && (form.community.length === 0 || form.community.length > 255)) throw new Error('The community must contain 1 to 255 characters.');
  if (!isOid(form.oid.trim())) throw new Error('Enter a numeric OID such as 1.3.6.1.2.1.1.5.0.');
  const request: Request = { app: 'snmp', target, version: form.version, oid: normalizeOid(form.oid.trim()), op: form.op };
  if (form.version === '2c') request.community = form.community;
  else {
    if (form.userName.length < 1 || form.userName.length > 32 || /[^\x20-\xff]/.test(form.userName)) throw new Error('The user name must contain 1 to 32 Latin-1 characters.');
    const validKey = (key: string) => { const size = new TextEncoder().encode(key).length; return size >= 8 && size <= 64; };
    if (form.level !== 'noAuthNoPriv' && !validKey(form.authKey)) throw new Error('The authentication key must contain 8 to 64 bytes.');
    if (form.level === 'authPriv' && !validKey(form.privKey)) throw new Error('The privacy key must contain 8 to 64 bytes.');
    request.user = { name: form.userName, level: form.level, ...(form.level === 'noAuthNoPriv' ? {} : { authProto: form.authProto, authKey: form.authKey }), ...(form.level === 'authPriv' ? { privKey: form.privKey } : {}) };
  }
  if (form.op === 'getbulk') {
    const count = Number(form.maxRepetitions);
    if (!Number.isInteger(count) || count < 1 || count > 32) throw new Error('GETBULK requests between 1 and 32 repetitions.');
    request.maxRepetitions = count;
  }
  if (form.op === 'set') {
    const value = form.value.trim();
    switch (form.valueType) {
      case 'octets':
        if (form.value.length > 4096) throw new Error('Limit the text value to 4096 characters.');
        request.value = { type: 'octets', value: form.value }; break;
      case 'oid':
        if (!isOid(value)) throw new Error('The value must be a numeric OID.');
        request.value = { type: 'oid', value: normalizeOid(value) }; break;
      case 'ipaddress':
        if (!isIpv4(value)) throw new Error('The value must be an IPv4 address.');
        request.value = { type: 'ipaddress', value }; break;
      case 'integer': case 'counter32': case 'gauge32': case 'timeticks': {
        const number = Number(value), signed = form.valueType === 'integer';
        if (value === '' || !Number.isInteger(number) || number < (signed ? -2147483648 : 0) || number > (signed ? 2147483647 : 4294967295)) throw new Error(`The value must be a ${signed ? 'signed' : 'nonnegative'} 32-bit integer.`);
        request.value = { type: form.valueType, value: number }; break;
      }
      case 'counter64':
        if (value.length > 20 || !/^\d+$/.test(value) || BigInt(value) > 18446744073709551615n) throw new Error('The value must be an unsigned 64-bit integer.');
        request.value = { type: 'counter64', value: BigInt(value).toString() }; break;
      default: throw new Error('Choose a writable value type for SET.');
    }
  }
  return request;
}

export function snmpValueLabel(oid: string, value: SnmpValue): string {
  if (!('value' in value)) return value.type;
  if (value.type === 'octets' && oid.startsWith('1.3.6.1.2.1.2.2.1.6.')) return [...value.value].map((c) => c.charCodeAt(0).toString(16).padStart(2, '0')).join(':');
  const object = MIB_OBJECTS.find((item) => oid.startsWith(`${item.oid}.`));
  const meaning = typeof value.value === 'number' ? object?.enums?.[value.value] : undefined;
  return `${String(value.value)}${meaning === undefined ? '' : ` (${meaning})`}`;
}

export function snmpResults(device: Pick<DeviceSnapshot, 'processes'>): readonly SnmpResultEvent[] {
  const rows = processState(device, 'snmp-manager')?.['results'];
  return Array.isArray(rows) ? rows as SnmpResultEvent[] : [];
}

export function SnmpResultTable({ result }: { result: SnmpResultEvent }) {
  return <section aria-label={`SNMP result ${result.token}`}>
    <p role="status">{result.ok ? 'Operation completed.' : `Operation failed: ${result.error ?? 'no response'}`}{result.errorIndex ? ` Varbind ${result.errorIndex}.` : ''}</p>
    {result.varbinds.length > 0 && <table className="desk-table"><thead><tr><th scope="col">OID</th><th scope="col">Type</th><th scope="col">Value</th></tr></thead><tbody>
      {result.varbinds.map((row, index) => <tr key={`${row.oid}:${index}`}><td className="desk-mono">{row.oid}</td><td>{row.value.type}</td><td>{snmpValueLabel(row.oid, row.value)}</td></tr>)}
    </tbody></table>}
  </section>;
}

export function SnmpManagerApp({ deviceId }: DesktopAppProps) {
  const device = useDeviceById(deviceId);
  const epoch = useStore((s) => s.epoch);
  const reviewing = useStore((s) => isReviewing(s.timeline?.review));
  const [form, setForm] = useState<SnmpForm>({ ...DEFAULT_SNMP_FORM });
  const [token, setToken] = useState<string | null>(null), [error, setError] = useState(''), [sending, setSending] = useState(false);
  const generation = useRef(0);
  useEffect(() => { generation.current++; setToken(null); setError(''); setSending(false); setForm({ ...DEFAULT_SNMP_FORM }); return () => { generation.current++; }; }, [epoch, deviceId]);
  if (device === undefined) return <DeviceGone />;
  const state = processState(device, 'snmp-manager');
  if (state === undefined) return <p className="desk-note">This device does not have an SNMP manager.</p>;
  const blocked = reviewing ? 'Return to now to send a request.' : deviceBusyReason(device);
  const result = snmpResults(device).find((row) => row.token === token);
  const pending = Array.isArray(state['pending']) ? state['pending'] as { token: string; retries: number; op: string; oid: string }[] : [];
  const job = pending.find((row) => row.token === token);
  const traps = (device.tables.extra?.find((table) => table.name === 'snmp-traps')?.rows ?? []) as unknown as SnmpTrapRow[];
  const edit = (patch: Partial<SnmpForm>) => setForm((current) => ({ ...current, ...patch }));
  return <div className="desk-app snmp-app">
    <p>Send SNMP requests from {device.name}. {form.version === '2c' ? 'Community text is visible in packet captures.' : 'MD5 authentication is implemented; SHA and privacy are simulated for learning.'}</p>
    <form className="desk-form" onSubmit={(event) => {
      event.preventDefault(); if (blocked !== undefined || sending) return;
      let request: Request;
      try { request = snmpRequestOf(form); } catch (err) { setError(err instanceof Error ? err.message : String(err)); return; }
      const id = ++generation.current; setSending(true); setError(''); setToken(null);
      void engine.hostRequest(deviceId, request).then((ticket) => { if (generation.current === id) setToken(ticket.requestId); }, (err: unknown) => { if (generation.current === id) setError(err instanceof Error ? err.message : String(err)); }).finally(() => { if (generation.current === id) setSending(false); });
    }}>
      <label className="desk-field">Target<input className="input" value={form.target} onChange={(e) => edit({ target: e.target.value })} placeholder="10.0.0.1" required /></label>
      <label className="desk-field">Version<select value={form.version} onChange={(e) => edit({ version: e.target.value as SnmpForm['version'] })}><option value="2c">SNMPv2c</option><option value="3">SNMPv3</option></select></label>
      {form.version === '2c' ? <label className="desk-field">Community<input className="input" type="password" autoComplete="off" value={form.community} onChange={(e) => edit({ community: e.target.value })} required maxLength={255} /></label> : <>
        <label className="desk-field">User<input className="input" value={form.userName} onChange={(e) => edit({ userName: e.target.value })} required maxLength={32} autoComplete="off" /></label>
        <label className="desk-field">Security level<select value={form.level} onChange={(e) => edit({ level: e.target.value as User['level'] })}><option value="noAuthNoPriv">No authentication or privacy</option><option value="authNoPriv">Authentication</option><option value="authPriv">Authentication and privacy</option></select></label>
        {form.level !== 'noAuthNoPriv' && <>
          <label className="desk-field">Authentication<select value={form.authProto} onChange={(e) => edit({ authProto: e.target.value as SnmpForm['authProto'] })}><option value="md5">MD5</option><option value="sha">SHA (simulated)</option></select></label>
          <label className="desk-field">Authentication key<input className="input" type="password" autoComplete="off" value={form.authKey} onChange={(e) => edit({ authKey: e.target.value })} required maxLength={64} /></label>
        </>}
        {form.level === 'authPriv' && <label className="desk-field">Privacy key<input className="input" type="password" autoComplete="off" value={form.privKey} onChange={(e) => edit({ privKey: e.target.value })} required maxLength={64} /></label>}
      </>}
      <label className="desk-field">Operation<select className="select" value={form.op} onChange={(e) => edit({ op: e.target.value as Request['op'] })}>{(['get', 'getnext', 'getbulk', 'walk', 'set'] as const).map((op) => <option key={op} value={op}>{op.toUpperCase()}</option>)}</select></label>
      <label className="desk-field">MIB object<select className="select" value="" onChange={(e) => { const item = MIB_OBJECTS.find((mib) => mib.oid === e.target.value); if (item) edit({ oid: `${item.oid}.${item.instance === 'scalar' ? 0 : 1}`, valueType: item.syntax }); }}><option value="">Choose an object…</option>{MIB_OBJECTS.filter((item) => item.access !== 'notify').map((item) => <option key={item.oid} value={item.oid}>{item.name} ({item.access})</option>)}</select></label>
      <label className="desk-field">OID<input className="input desk-mono" value={form.oid} onChange={(e) => edit({ oid: e.target.value })} required /></label>
      {form.op === 'getbulk' && <label className="desk-field">Repetitions<input type="number" min="1" max="32" value={form.maxRepetitions} onChange={(e) => edit({ maxRepetitions: e.target.value })} /></label>}
      {form.op === 'set' && <><label className="desk-field">Value type<select value={form.valueType} onChange={(e) => edit({ valueType: e.target.value as SnmpValue['type'] })}>{['octets', 'integer', 'oid', 'ipaddress', 'counter32', 'gauge32', 'timeticks', 'counter64'].map((type) => <option key={type}>{type}</option>)}</select></label><label className="desk-field">Value<input className="input" value={form.value} onChange={(e) => edit({ value: e.target.value })} /></label><p className="desk-hint">SET changes the agent. It requires a writable object and {form.version === '2c' ? 'a read-write community.' : 'a user meeting the configured group security level.'}</p></>}
      {form.op === 'walk' && <p className="desk-hint">WALK stays within the chosen OID subtree and stops after at most 4096 objects.</p>}
      {blocked && <p className="desk-note">{blocked}</p>}
      <button className="btn btn-primary" type="submit" disabled={sending || blocked !== undefined}>{sending ? 'Sending…' : 'Send request'}</button>
    </form>
    {error && <p className="desk-error" role="alert">{error}</p>}
    {snmpResults(device).length > 0 && <label className="desk-field">Recent operations<select value={token ?? ''} onChange={(e) => setToken(e.target.value || null)}><option value="">Choose a result…</option>{[...snmpResults(device)].reverse().map((row) => <option key={row.token} value={row.token}>{row.token} · {row.ok ? 'completed' : row.error ?? 'failed'}</option>)}</select></label>}
    {job && <p role="status">Waiting for {job.op.toUpperCase()} {job.oid}; retries: {job.retries}. Advance the simulation to receive the response.</p>}
    {result && <SnmpResultTable result={result} />}
    {token && !job && !result && <p role="status">Request {token} has no retained result yet.</p>}
    <section aria-label="SNMP traps"><h3>Traps</h3><p>{state['listening'] === true ? 'Listening on UDP 162.' : 'Trap reception is off.'}</p>
      <button type="button" className="btn" disabled={sending || blocked !== undefined} onClick={() => {
        const id = ++generation.current; setSending(true); setError('');
        void engine.configure(deviceId, [`service snmptrap ${state['listening'] === true ? 'off' : 'on'}`]).then((reply) => { if (generation.current === id && !reply.ok) setError(reply.lines.filter((line) => !line.ok).map((line) => line.error?.message ?? line.output ?? 'Trap setting refused.').join(' ')); }, (err: unknown) => { if (generation.current === id) setError(err instanceof Error ? err.message : String(err)); }).finally(() => { if (generation.current === id) setSending(false); });
      }}>{state['listening'] === true ? 'Stop listening' : 'Listen for traps'}</button>
      {traps.length === 0 ? <p className="desk-empty">No traps received.</p> : <table className="desk-table"><thead><tr><th scope="col">Time</th><th scope="col">Source</th><th scope="col">Trap</th><th scope="col">Values</th></tr></thead><tbody>{[...traps].reverse().map((trap) => <tr key={trap.seq}><td>{(trap.at / SEC).toFixed(3)} s</td><td>{trap.from}</td><td>{trap.trap}</td><td>{trap.varbinds.map((v) => `${v.oid}: ${snmpValueLabel(v.oid, v.value)}`).join('; ')}</td></tr>)}</tbody></table>}
    </section>
  </div>;
}
