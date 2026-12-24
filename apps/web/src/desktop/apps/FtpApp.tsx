import { useEffect, useRef, useState } from 'react';
import { engine } from '../../bridge/client';
import { useStore } from '../../store/store';
import { isReviewing } from '../../timeline/timeline-client';
import { fileContentOf, fmtBytes, hostFiles } from '../../automation/workspace-model';
import { DeviceGone, deviceBusyReason, processState, useDeviceById, type DesktopAppProps } from '../shared';
import './ftp.css';

type Transfer = {
  token: string; op: 'list' | 'get' | 'put'; server: string; phase: string; path: string;
  message: string; bytes: number; replies: number[]; listing?: string[];
};

export function FtpApp({ deviceId }: DesktopAppProps) {
  const device = useDeviceById(deviceId), epoch = useStore(s => s.epoch);
  const reviewing = useStore(s => isReviewing(s.timeline.review));
  const [server, setServer] = useState(''), [user, setUser] = useState(''), [password, setPassword] = useState('');
  const [remote, setRemote] = useState(''), [local, setLocal] = useState('');
  const [token, setToken] = useState(''), [directory, setDirectory] = useState('');
  const [sending, setSending] = useState(false), [error, setError] = useState('');
  const [preview, setPreview] = useState<{name: string; text: string}>();
  const feedback = useRef<HTMLElement>(null);
  const filePreview = useRef<HTMLDetailsElement>(null);
  const generation = useRef(0);
  useEffect(() => {
    setToken(''); setDirectory(''); setPassword(''); setUser(''); setServer('');
    setRemote(''); setLocal(''); setError(''); setPreview(undefined); setSending(false);
    return () => { generation.current++; };
  }, [deviceId, epoch]);
  const requests = ((device && processState(device, 'ftp-client')?.requests) ?? {}) as Record<string, Transfer>;
  const result = requests[token], listing = requests[directory]?.listing;
  useEffect(() => {
    if (result?.phase === 'done' || result?.phase === 'failed') feedback.current?.scrollIntoView({block: 'nearest'});
  }, [token, result?.phase]);
  useEffect(() => {
    if (preview && filePreview.current) {
      filePreview.current.open = true;
      filePreview.current.scrollIntoView({block: 'nearest'});
    }
  }, [preview]);
  if (!device) return <DeviceGone/>;
  const files = hostFiles(device);
  const reason = reviewing ? 'Return to now to transfer files.' : deviceBusyReason(device);
  const busy = sending || !!result && !['done','failed'].includes(result.phase);
  const disabled = !!reason || busy;

  const run = async (op: Transfer['op']) => {
    if (disabled) return;
    const current = generation.current;
    setError(''); setToken(''); setSending(true); setPreview(undefined);
    try {
      const ticket = await engine.hostRequest(deviceId, {app: 'ftp.transfer', op, server: server.trim(), user: user.trim(), password,
        remote: op === 'list' ? '' : remote, local: op === 'list' ? '' : local});
      if (current !== generation.current) return;
      setToken(ticket.requestId);
      if (op === 'list') setDirectory(ticket.requestId);
      if (op === 'put') setDirectory('');
    } catch (err) {
      if (current === generation.current) setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (current === generation.current) setSending(false);
    }
  };
  const read = async (name: string) => {
    const current = generation.current;
    try {
      const text = fileContentOf(await engine.exportTopology(), deviceId, name);
      if (current !== generation.current) return;
      if (text === undefined) throw new Error('The local file has been removed.');
      setPreview({name, text});
    } catch (err) {
      if (current === generation.current) setError(err instanceof Error ? err.message : String(err));
    }
  };
  const resetConnection = () => { setDirectory(''); setToken(''); setRemote(''); setError(''); };
  const canConnect = !!(server && user && password);
  const selected = !!(canConnect && remote && local);
  const localExists = files.some(f => f.path === local);

  return <div className="desk-app ftp-app">
    <p className="desk-note">Use training credentials only. FTP sends passwords in clear text. Lab recordings include your inputs.</p>
    {reason && <p role="status">{reason}</p>}
    <form onSubmit={e => { e.preventDefault(); void run('list'); }} autoComplete="off">
      <fieldset disabled={disabled}>
        <legend>Passive FTP</legend>
        <div className="ftp-fields">
          <label className="desk-field">Server IPv4<input className="input mono" required value={server} placeholder="10.0.0.20" onChange={e => {resetConnection(); setServer(e.target.value);}}/></label>
          <label className="desk-field">User<input className="input" required value={user} maxLength={48} onChange={e => {resetConnection(); setUser(e.target.value);}}/></label>
          <label className="desk-field">Training password<input className="input" type="password" autoComplete="new-password" required maxLength={64} value={password} onChange={e => {resetConnection(); setPassword(e.target.value);}}/></label>
        </div>
        <button className="btn" disabled={!canConnect}>List server files</button>
      </fieldset>
    </form>
    <div className="ftp-files">
      <section aria-label="Server files">
        <h3 className="panel-title">Server files</h3>
        {listing === undefined ? <p className="dim">List files to browse this server.</p> : !listing.length ? <p>Directory empty.</p> :
          listing.map(path => <button key={path} type="button" className="btn" aria-pressed={remote === path} disabled={disabled} onClick={() => {setRemote(path); setLocal(path);}}>{path}</button>)}
        <label className="desk-field">Server file<input className="input mono" disabled={disabled} maxLength={255} value={remote} onChange={e => setRemote(e.target.value)}/></label>
      </section>
      <section aria-label="Local files">
        <h3 className="panel-title">Local files</h3>
        {!files.length && <p className="dim">No local files yet.</p>}
        {files.map(file => <div key={file.path} className="ftp-row">
          <button type="button" className="btn" aria-pressed={local === file.path} disabled={disabled} onClick={() => {setLocal(file.path); setRemote(file.path);}}>{file.path} · {fmtBytes(file.size)}</button>
          <button type="button" className="btn" disabled={disabled} aria-label={'Read ' + file.path} onClick={() => void read(file.path)}>Read</button>
        </div>)}
        <label className="desk-field">Local file<input className="input mono" disabled={disabled} maxLength={255} value={local} onChange={e => setLocal(e.target.value)}/></label>
      </section>
    </div>
    <div className="ftp-row">
      <button type="button" className="btn btn-primary" disabled={disabled || !selected} onClick={() => void run('get')}>{localExists ? 'Replace local file' : 'Download to workstation'}</button>
      <button type="button" className="btn" disabled={disabled || !selected || !localExists} onClick={() => void run('put')}>{listing?.includes(remote) ? 'Replace server file' : 'Upload to server'}</button>
    </div>
    <p className="desk-note">Each transfer signs in again. A completed transfer replaces a matching file. Text files up to 128 KiB are supported.</p>
    {error && <p role="alert" className="desk-error">{error}</p>}
    {sending && <p role="status">Starting transfer…</p>}
    {result && <section ref={feedback} className="ftp-result" aria-label="FTP result">
      <p role="status">{busy ? 'Waiting for ' + result.phase + '. Advance the simulation to continue.' : result.message}
        {result.phase === 'done' && ' ' + result.bytes + ' bytes.'}</p>
      <div>Control replies <code>{result.replies.join(' → ') || 'Waiting'}</code></div>
    </section>}
    {preview && <details ref={filePreview} open><summary>{preview.name}</summary><pre>{preview.text}</pre></details>}
  </div>;
}
