import { useEffect, useRef, useState } from 'react';
import type { DeviceSnapshot } from '@netforge/engine';
import { engine } from '../bridge/client';
import { processState, deviceBusyReason } from '../desktop/shared';
import { useStore } from '../store/store';
import { isReviewing } from '../timeline/timeline-client';

interface FtpState {
  listening: boolean;
  accepted: number;
  refused: number;
  accounts: {user: string; writable: boolean}[];
  sessions: {peer: string; user?: string; phase: string; port?: number}[];
  history: {peer: string; user?: string; op: string; path: string; bytes: number; code: number}[];
}

export function FtpServices({ device }: { device: DeviceSnapshot }) {
  const epoch = useStore(s => s.epoch);
  const reviewing = useStore(s => isReviewing(s.timeline.review));
  const [user, setUser] = useState(''), [password, setPassword] = useState('');
  const [write, setWrite] = useState(false), [busy, setBusy] = useState(false), [message, setMessage] = useState('');
  const generation = useRef(0);
  useEffect(() => {
    setBusy(false); setUser(''); setPassword(''); setMessage(''); setWrite(false);
    return () => { generation.current++; };
  }, [device.id, epoch]);
  const state = processState(device, 'ftp-server') as unknown as FtpState | undefined;
  if (!state) return null;
  const disabled = reviewing || busy || !!deviceBusyReason(device);
  const valid = /^[A-Za-z0-9_.-]{1,48}$/.test(user) && /^[A-Za-z0-9_.-]{1,64}$/.test(password);
  const configure = async (line: string, success: string) => {
    if (disabled) return;
    const current = generation.current;
    setBusy(true); setMessage('');
    try {
      const result = await engine.configure(device.id, [line]);
      if (generation.current !== current) return;
      if (!result.ok) throw new Error('The server refused this setting. Check the account and access mode.');
      setMessage(success); setPassword('');
    } catch (err) {
      if (generation.current === current) setMessage(err instanceof Error ? err.message : String(err));
    } finally {
      if (generation.current === current) setBusy(false);
    }
  };
  return <section className="insp-section" aria-label="FTP service">
    <h3>Passive FTP</h3>
    <p>{state.listening ? 'Listening on TCP 21.' : 'Service stopped.'} {state.accepted} accepted · {state.refused} refused</p>
    <button type="button" className="btn" disabled={disabled} onClick={() => void configure('service ftp ' + (state.listening ? 'off' : 'on'), 'Service updated.')}>
      {state.listening ? 'Stop FTP' : 'Start FTP'}
    </button>
    <p>FTP and TFTP share the server files below. Stop TFTP when files require sign-in. Changes here close active FTP sessions.</p>
    <p className="dim">Use disposable training passwords. They appear in recorded inputs, the configuration and simulated packets.</p>
    <form autoComplete="off" onSubmit={e => {
      e.preventDefault();
      if (valid) void configure('ftp-user ' + user + ' ' + password + ' ' + (write ? 'write' : 'read'), 'Saved account ' + user + '.');
    }}>
      <label className="settings-field">FTP username<input className="input" disabled={disabled} value={user} onChange={e => setUser(e.target.value)} required maxLength={48}/></label>
      <label className="settings-field">Training password<input type="password" className="input" autoComplete="new-password" disabled={disabled} required value={password} onChange={e => setPassword(e.target.value)} maxLength={64}/></label>
      <label><input type="checkbox" disabled={disabled} checked={write} onChange={e => setWrite(e.target.checked)}/> Allow uploads</label>
      {(user || password) && !valid && <p className="dim">Fill both fields with letters, numbers, periods, underscores or hyphens.</p>}
      <p><button type="submit" className="btn" disabled={disabled || !valid}>Save FTP account</button></p>
    </form>
    <p role="status">{message}</p>
    {state.accounts.map(a => <p key={a.user}>{a.user} · {a.writable ? 'Read and write' : 'Read only'}{' '}
      <button type="button" className="btn" aria-label={'Revoke ' + a.user} disabled={disabled || !/^[A-Za-z0-9_.-]{1,48}$/.test(a.user)}
        onClick={() => void configure('ftp-revoke ' + a.user, 'Revoked ' + a.user + '.')}>Revoke</button></p>)}
    {state.sessions.map((s, i) => <p key={i}>{s.peer} · {s.user ?? 'Signing in'} · {s.phase} {s.port && '· TCP ' + s.port}</p>)}
    {!!state.history.length && <details><summary>Recent FTP transfers</summary>
      <ol>{[...state.history].reverse().map((row, i) =>
        <li key={i}>{row.peer} · {row.user} · {row.op} {row.path} · {row.bytes} bytes · {row.code}</li>)}</ol>
    </details>}
  </section>;
}
