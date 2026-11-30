import { useEffect, useRef, useState } from 'react';
import type { DeviceSnapshot } from '@netforge/engine';
import { MAX_TOPOLOGY_FILE_CHARS, isTopologyFileName, walkConfigText } from '@netforge/engine/web';
import { engine } from '../bridge/client';
import { fileContentOf, fileNameProblem, contentProblem, fmtBytes, hostFiles } from '../automation/workspace-model';
import { processState, deviceBusyReason } from '../desktop/shared';
import { store, useStore } from '../store/store';
import { isReviewing } from '../timeline/timeline-client';

export function tftpFlashExports(config: string): string[] {
  return walkConfigText(config).filter((line) => !line.negate && line.context.length === 0 && line.tokens[0] === 'tftp-server').map((line) => line.tokens[1]!).filter((path) => typeof path === 'string');
}
export function tftpFlashCommand(path: string, enabled: boolean): string {
  const file = path.trim().replace(/^flash:/, '');
  if (file.length > 255 || !isTopologyFileName(file)) throw new Error('Enter a plain flash file name, such as backup.cfg.');
  const token = `flash:${file}`;
  return `${enabled ? '' : 'no '}tftp-server ${/[\s"\\]/.test(token) ? JSON.stringify(token) : token}`;
}

/** The server's files: store is its TFTP root; an NF-OS device exports named flash files. */
export function TftpServices({ device }: { device: DeviceSnapshot }) {
  const epoch = useStore((s) => s.epoch), reviewing = useStore((s) => isReviewing(s.timeline.review));
  const generation = useRef(0);
  const [busy, setBusy] = useState(false), [problem, setProblem] = useState(''), [message, setMessage] = useState('');
  const [path, setPath] = useState(''), [content, setContent] = useState(''), [flash, setFlash] = useState('');
  const [deleting, setDeleting] = useState<string | null>(null);
  useEffect(() => {
    generation.current++;
    setBusy(false); setProblem(''); setMessage(''); setPath(''); setContent(''); setFlash(''); setDeleting(null);
    return () => { generation.current++; };
  }, [device.id, epoch]);
  const state = processState(device, 'tftp') ?? {}, files = hostFiles(device);
  // Empty stores are omitted from snapshots; capability determines which filesystem the device supports.
  const hostStore = device.capabilities.includes('host');
  const exports = tftpFlashExports(device.runningConfig), listening = state['listening'] === true;
  const reason = reviewing ? 'Return to now to change files or services.' : deviceBusyReason(device), disabled = busy || reason !== undefined;
  const transfers = Array.isArray(state['transfers']) ? state['transfers'] as Record<string, unknown>[] : [];
  const results = Array.isArray(state['results']) ? state['results'] as Record<string, unknown>[] : [];
  const run = (action: (current: () => boolean) => Promise<void>): void => {
    if (disabled) return;
    const id = ++generation.current;
    const current = () => generation.current === id && store.getState().epoch === epoch && !isReviewing(store.getState().timeline.review);
    setBusy(true); setProblem(''); setMessage('');
    void action(current).catch((err: unknown) => { if (current()) setProblem(err instanceof Error ? err.message : String(err)); }).finally(() => { if (generation.current === id) setBusy(false); });
  };
  const configure = async (command: string) => {
    const response = await engine.configure(device.id, [command]);
    if (!response.ok) throw new Error(response.lines.filter((line) => !line.ok).map((line) => line.error?.message ?? line.output ?? 'The device refused the change.').join(' '));
  };
  const load = (name: string, download: boolean) => run(async (current) => {
    const topology = await engine.exportTopology(); if (!current()) return;
    const text = fileContentOf(topology, device.id, name);
    if (text === undefined) throw new Error('This file no longer exists.');
    if (!download) { setPath(name); setContent(text); return; }
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
    const link = document.createElement('a'); link.href = url; link.download = name; link.click(); setTimeout(() => URL.revokeObjectURL(url), 0);
  });
  return <section className="insp-section tftp-service" aria-label="TFTP service">
    <h3>TFTP</h3><p>{listening ? 'Listening on UDP 69.' : 'Service stopped.'} TFTP transfers files without authentication.</p>
    {reason && <p className="insp-note">{reason}</p>}
    {hostStore ? <>
      <button type="button" className="btn" disabled={disabled} onClick={() => run(async (current) => { await configure(`service tftp ${listening ? 'off' : 'on'}`); if (current()) setMessage('TFTP service setting saved.'); })}>{listening ? 'Stop TFTP' : 'Start TFTP'}</button>
      <p>Files in this server’s root are available for download. Incoming backups appear here when their transfer finishes.</p>
      <table className="table"><thead><tr><th scope="col">File</th><th scope="col">Size</th><th scope="col">Actions</th></tr></thead><tbody>
        {files.length === 0 ? <tr><td colSpan={3}>No files stored.</td></tr> : files.map((file) => <tr key={file.path}><td className="mono">{file.path}</td><td>{fmtBytes(file.size)}</td><td>
          <button type="button" className="btn" disabled={disabled} onClick={() => load(file.path, false)}>Edit {file.path}</button>{' '}
          <button type="button" className="btn" aria-label={`Download ${file.path}`} disabled={disabled} onClick={() => load(file.path, true)}>Download</button>{' '}
          {deleting === file.path ? <><button type="button" className="btn" disabled={disabled} onClick={() => run(async (current) => { await engine.hostRequest(device.id, { app: 'file.delete', path: file.path }); if (current()) { setDeleting(null); setMessage(`Deleted ${file.path}.`); } })}>Confirm delete {file.path}</button><button type="button" className="btn" onClick={() => setDeleting(null)}>Keep file</button></> : <button type="button" className="btn" disabled={disabled} onClick={() => setDeleting(file.path)}>Delete</button>}
        </td></tr>)}
      </tbody></table>
      <form onSubmit={(event) => { event.preventDefault(); run(async (current) => {
        const name = path.trim(), error = fileNameProblem(name, files, !files.some((file) => file.path === name)) ?? contentProblem(content);
        if (error !== undefined) throw new Error(error);
        await engine.hostRequest(device.id, { app: 'file.write', path: name, content }); if (current()) setMessage(`Saved ${name}.`);
      }); }}>
        <label className="settings-field">File name<input className="input mono" value={path} onChange={(e) => setPath(e.target.value)} disabled={disabled} required maxLength={255} placeholder="router-backup.cfg" /></label>
        <label className="settings-field">Contents<textarea className="input mono" value={content} onChange={(e) => setContent(e.target.value)} disabled={disabled} rows={8} spellCheck={false} maxLength={MAX_TOPOLOGY_FILE_CHARS} /></label>
        <label className="settings-field">Load a text file<input type="file" disabled={disabled} onChange={(e) => {
          const file = e.target.files?.[0]; e.target.value = ''; if (!file) return;
          run(async (current) => {
            if (file.size > MAX_TOPOLOGY_FILE_CHARS * 4) throw new Error('This file exceeds the simulator’s text file limit.');
            const text = await file.text(); if (!current()) return;
            const error = contentProblem(text); if (error) throw new Error(error);
            setPath(file.name); setContent(text);
          });
        }} /></label>
        <button type="submit" className="btn" disabled={disabled}>{files.some((file) => file.path === path.trim()) ? 'Replace file' : 'Save file'}</button>
      </form>
    </> : <>
      <p>Choose the flash files this device serves. Transfers are read only.</p>
      <ul>{exports.map((file) => <li key={file}><span className="mono">{file}</span>{' '}<button className="btn" type="button" disabled={disabled} onClick={() => run(async () => { await configure(tftpFlashCommand(file, false)); })}>Stop serving {file}</button></li>)}</ul>
      <form onSubmit={(e) => { e.preventDefault(); run(async (current) => { await configure(tftpFlashCommand(flash, true)); if (current()) { setFlash(''); setMessage('Flash export saved.'); } }); }}>
        <label className="settings-field">Flash file<input className="input mono" value={flash} onChange={(e) => setFlash(e.target.value)} disabled={disabled} required placeholder="flash:backup.cfg" /></label><button className="btn" type="submit" disabled={disabled}>Serve flash file</button>
      </form>
    </>}
    {transfers.length > 0 && <><h4>Active transfers</h4><table className="table"><thead><tr><th scope="col">Peer</th><th scope="col">File</th><th scope="col">Operation</th><th scope="col">Progress</th></tr></thead><tbody>{transfers.map((transfer, index) => <tr key={String(transfer['token'] ?? index)}><td>{String(transfer['peer'] ?? '')}</td><td>{String(transfer['file'] ?? '')}</td><td>{String(transfer['op'] ?? '')}</td><td>{String(transfer['bytes'] ?? 0)} bytes · {String(transfer['phase'] ?? '')}</td></tr>)}</tbody></table></>}
    <p>Downloads served: {Number(state['served'] ?? 0)} · Uploads stored: {Number(state['stored'] ?? 0)}</p>
    {results.length > 0 && <ul aria-label="Recent TFTP results">{results.slice(-8).reverse().map((result, index) => <li key={String(result['token'] ?? index)}>{String(result['token'] ?? '')}: {result['ok'] === true ? `${Number(result['bytes'] ?? 0)} bytes transferred` : String(result['error'] ?? 'Transfer failed')}</li>)}</ul>}
    {problem && <p className="reason-box" role="alert">{problem}</p>}{message && <p className="reason-box ok" role="status">{message}</p>}
  </section>;
}
