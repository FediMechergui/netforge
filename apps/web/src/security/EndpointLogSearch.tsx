import { useId, useState } from 'react';
import { endpointArgument, type EndpointDesktopView } from './model';

interface Props {
  files: EndpointDesktopView['files'];
  disabled: boolean;
  run: (command: string, receive: (output: string) => void) => Promise<void>;
}

export function EndpointLogSearch({ files, disabled, run }: Props) {
  const logs = files.filter(file => file.kind === 'file' && !file.quarantined && file.path.endsWith('.jsonl'));
  const saved = files.filter(file => file.kind === 'file' && !file.quarantined && file.path.endsWith('.search'));
  const [selected, setSelected] = useState('');
  const [filters, setFilters] = useState('');
  const [destination, setDestination] = useState('/work/review.search');
  const [result, setResult] = useState('');
  const fieldGuide = useId();
  const source = logs.find(file => file.path === selected)?.path ?? logs[0]?.path;

  function search(action: 'find' | 'save') {
    if (!source || disabled) return;
    const command = ['siem', action, endpointArgument(source)];
    if (action === 'save') command.push(endpointArgument(destination.trim()));
    if (filters.trim()) command.push(filters.trim());
    void run(command.join(' '), setResult);
  }

  return <>
    <form className="security-policy-form" onSubmit={event => { event.preventDefault(); search('find'); }}>
      <label>Log source<select value={source ?? ''} disabled={disabled} onChange={event => { setSelected(event.target.value); setResult(''); }}>
        {logs.map(file => <option key={file.path}>{file.path}</option>)}
      </select></label>
      <label>Search filters<input value={filters} disabled={disabled} maxLength={2048} placeholder="host=desk-7 source=dns"
        aria-describedby={fieldGuide} onChange={event => setFilters(event.target.value)} /></label>
      <button className="btn" disabled={disabled || !source}>Run search</button>
    </form>
    <p id={fieldGuide} className="desk-note">Filter by id, source, host, account, session, process, name, peer, result, port, protection, mac, gateway, lease, request or status. Use from and until for a UTC event-time window. The end is excluded.</p>
    <form className="security-policy-form" onSubmit={event => { event.preventDefault(); search('save'); }}>
      <label>Saved search path<input value={destination} disabled={disabled} maxLength={512} onChange={event => setDestination(event.target.value)} /></label>
      <button className="btn" disabled={disabled || !source || !destination.trim().endsWith('.search')}>Save search</button>
    </form>
    {saved.length > 0 && <div className="security-policy-form" role="group" aria-label="Saved searches">
      {saved.map(file => <button className="btn" key={file.path} disabled={disabled}
        onClick={() => void run('siem run ' + endpointArgument(file.path), setResult)}>Run {file.path}</button>)}
    </div>}
    {result && <pre className="security-terminal" role="log" aria-label="Search results" tabIndex={0}>{result}</pre>}
  </>;
}
