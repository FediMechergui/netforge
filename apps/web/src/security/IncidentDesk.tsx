import { useState } from 'react';
import type { EndpointIncident, IncidentReview, IncidentState } from '@netforge/engine/contracts';
import { formatSimTime } from '@netforge/engine/pure';
import { downloadFile } from '../shared/download-file';
import { endpointArgument, type EndpointDesktopView } from './model';

type Props = {
  files: EndpointDesktopView['files'];
  disabled: boolean;
  run: (command: string, receive: (output: string) => void) => Promise<void>;
};
type Hit = { id: string; source: string; time: string; observed: string; host: string } & Record<string, string | number>;
type Ticket = Omit<IncidentReview, 'at'> & { id: string; version: number; stale: boolean };
type Desk = {
  page: number; pages: number; total: number; sha256: string;
  counts: Record<string, number>; hits: Hit[]; cases: Ticket[];
};
type Detection = { alerts: string[]; evidence: string[]; total: number };
type Report = { incident: EndpointIncident; reportSha256: string; records: Hit[] };
const closed = (state: IncidentState) => state === 'escalated' || state === 'resolved' || state === 'benign';

export function IncidentDesk({ files, disabled, run }: Props) {
  const logs = files.filter(file => file.kind === 'file' && !file.quarantined && file.path.endsWith('.jsonl'));
  const [path, setPath] = useState('');
  const source = logs.find(file => file.path === path)?.path ?? logs[0]?.path;
  return <>
    <label className="desk-field">Evidence source
      <select value={source ?? ''} disabled={disabled} onChange={event => setPath(event.target.value)}>
        {logs.map(file => <option key={file.path}>{file.path}</option>)}
      </select>
    </label>
    {source ? <Workbench key={source} source={source} disabled={disabled} run={run} /> : <p>No log sources available.</p>}
  </>;
}

function Workbench({ source, disabled, run }: Pick<Props, 'disabled' | 'run'> & { source: string }) {
  const [desk, setDesk] = useState<Desk>();
  const [rule, setRule] = useState('');
  const [kind, setKind] = useState('signature');
  const [by, setBy] = useState('host');
  const [threshold, setThreshold] = useState('3');
  const [seconds, setSeconds] = useState('60');
  const [result, setResult] = useState<Detection>();
  const [selection, select] = useState<readonly string[]>([]);
  const [caseId, setCaseId] = useState('');
  const [current, setCurrent] = useState('');
  const [state, setState] = useState<IncidentState>('investigating');
  const [confidence, setConfidence] = useState('high');
  const [finding, setFinding] = useState('');
  const [note, setNote] = useState('');
  const [message, setMessage] = useState('');
  const [preview, setPreview] = useState<Report>();
  const ticket = desk?.cases.find(item => item.id === current);
  const validSelection = selection.length > 0 && selection.length <= 16;
  const log = endpointArgument(source);

  function request<T>(verb: string, args: string, receive: (value: T) => void) {
    if (disabled) return;
    setMessage('');
    void run('siem ' + verb + ' ' + log + ' ' + args, output => {
      if (!output.startsWith('{')) return; // EndpointApp already presents the refusal.
      try { receive(JSON.parse(output) as T); }
      catch { setMessage('Incomplete response. Reload the timeline to try again.'); }
    });
  }
  function choose(item?: Ticket) {
    setPreview(undefined);
    setCurrent(item?.id ?? '');
    select(item?.ids ?? []);
    setState('investigating');
    setConfidence('high');
    setFinding('');
    setNote('');
    setCaseId('');
    setMessage('');
  }
  function load(page: number) {
    request<Desk>('desk', String(page), next => {
      if (desk?.sha256 !== next.sha256) {
        choose();
        setResult(undefined);
      } else if (current) {
        const update = next.cases.find(row => row.id === current);
        if (update?.version !== ticket?.version) choose(update);
      }
      setDesk(next);
    });
  }
  function detect() {
    const mode = kind === 'signature' ? kind : [kind, by, threshold, seconds].join(' ');
    request<Detection>('detect', mode + ' ' + rule.trim(), data => {
      setResult(data);
      select(data.evidence.length <= 16 ? data.evidence : []);
      if (data.evidence.length > 16) setMessage('More than 16 matching records. Narrow the rule or select the records for this case.');
    });
  }
  function save() {
    if (!desk || !validSelection) return;
    const args = ticket ? [ticket.id, ticket.version, state, confidence, endpointArgument(finding.trim()), selection.join(','), endpointArgument(note.trim())]
      : [endpointArgument(caseId.trim()), selection.join(',')];
    request<Ticket>(ticket ? 'review' : 'open', args.join(' '), data => {
      const next = { ...data, stale: false };
      setDesk({ ...desk, cases: [next, ...desk.cases.filter(row => row.id !== next.id)] });
      choose(next);
      setMessage('Saved ' + next.id + ' · ' + next.state + ' · revision ' + next.version);
    });
  }
  function report(item: Ticket) {
    request<Report>('report', item.id + ' ' + item.version, packet => {
      if (!packet.reportSha256) throw new Error('Missing receipt');
      downloadFile(item.id + '-v' + item.version + '.incident.json', packet);
      setPreview(packet);
      setMessage('Report exported · SHA-256 ' + packet.reportSha256);
    });
  }
  return <div className="incident-desk">
    <div className="incident-bar">
      <button type="button" className="btn" disabled={disabled} onClick={() => load(1)}>{desk ? 'Reload timeline' : 'Load timeline'}</button>
      {desk ? <strong>{desk.total} observations · {desk.cases.length} cases</strong> : <span>Review events in UTC and select the evidence for a case.</span>}
    </div>
    {desk && <>
      <div className="incident-counts" aria-label="Observations by source">
        {Object.entries(desk.counts).map(([name, value]) => <span key={name}>{name} <b>{value}</b></span>)}
      </div>
      <details className="incident-detector" open>
        <summary>Test a detection rule</summary>
        <form className="security-policy-form" onSubmit={event => { event.preventDefault(); detect(); }} onChange={() => setResult(undefined)}>
          <label>Rule type<select value={kind} onChange={event => setKind(event.target.value)} disabled={disabled}>
            <option value="signature">Signature</option><option value="window">Rolling window</option>
          </select></label>
          {kind === 'window' && <>
            <label>Group by<select value={by} onChange={event => setBy(event.target.value)} disabled={disabled}>
              {['host', 'account', 'peer'].map(value => <option key={value}>{value}</option>)}
            </select></label>
            <label>Threshold<input type="number" min={2} max={256} value={threshold} onChange={event => setThreshold(event.target.value)} disabled={disabled} required /></label>
            <label>Window (seconds)<input type="number" min={1} max={86400} value={seconds} onChange={event => setSeconds(event.target.value)} disabled={disabled} required /></label>
          </>}
          <label className="incident-wide">Rule criteria<input maxLength={2048} value={rule} placeholder="source=identity result=denied"
            onChange={event => setRule(event.target.value)} disabled={disabled} required spellCheck={false} /></label>
          <button className="btn" disabled={disabled || !rule.trim()}>Test rule</button>
        </form>
        <p className="desk-note">Match a source and exact fields across the entire file. Both ends of a rolling window count. Testing only raises alerts.</p>
        {result && <p role="status">{result.alerts.length} alerts across {result.total} records · {result.evidence.length} supporting records
          {result.alerts.length > 0 && <> · Triggered by {result.alerts.join(', ')}</>}</p>}
      </details>
      <h3>Event timeline</h3>
      <div className="security-table incident-table" tabIndex={0} role="region" aria-label="Event timeline">
        <table className="desk-table"><thead><tr><th>Evidence</th><th>Event (UTC)</th><th>Source / host</th><th>Fields</th></tr></thead>
          <tbody>{desk.hits.map(({ id, source, host, time, observed, ...fields }) =>
            <tr key={id} data-selected={selection.includes(id)}>
              <td><label><input type="checkbox" checked={selection.includes(id)} aria-label={'Include ' + id}
                disabled={disabled || (selection.length >= 16 && !selection.includes(id))}
                onChange={event => select(event.target.checked ? [...selection, id] : selection.filter(value => value !== id))}/> {id}</label>
                {result?.alerts.includes(id) && <small className="incident-alert">Trigger</small>}</td>
              <td><code>{time.slice(11, 23)}</code><small>{time.slice(0, 10)}</small>
                {time !== observed && <small>Received {observed}</small>}</td>
              <td>{source}<small>{host}</small></td>
              <td>{Object.entries(fields).map(([key, value]) => <code key={key}>{key}={value} </code>)}</td>
            </tr>)}</tbody>
        </table>
      </div>
      {desk.pages > 1 && <div className="incident-bar">
        <button className="btn" disabled={disabled || desk.page === 1} onClick={() => load(desk.page - 1)}>Previous</button>
        <span>Page {desk.page} of {desk.pages}</span>
        <button className="btn" disabled={disabled || desk.page === desk.pages} onClick={() => load(desk.page + 1)}>Next</button>
      </div>}
      <div className="incident-bar"><span>{selection.length} of 16 selected {selection.join(', ')}</span>
        <button className="btn btn-small" disabled={disabled || !selection.length} onClick={() => select([])}>Clear selection</button></div>
      <h3>Case queue</h3>
      {desk.cases.length > 0 && <div className="incident-bar" role="group" aria-label="Case queue">
        {desk.cases.map(row => <button className="btn" key={row.id} aria-pressed={current === row.id} disabled={disabled}
          onClick={() => choose(row)}>{row.id} · {row.stale ? 'source changed' : row.state} · v{row.version}</button>)}
        <button className="btn" disabled={disabled} onClick={() => choose()}>New case</button>
      </div>}
      {ticket && <div className="incident-summary">
        <strong>{ticket.id} · {ticket.state} · revision {ticket.version}</strong>
        <p>{ticket.finding} · {ticket.confidence} confidence · {ticket.ids.join(', ')}</p>
        <p>{ticket.note}</p>
        {ticket.stale && <p role="alert">Source changed. Restore the original file before reviewing this case.</p>}
        <div className="incident-bar">
          <button className="btn" disabled={disabled || ticket.stale} onClick={() =>
            request<Report>('inspect', ticket.id + ' ' + ticket.version, setPreview)}>Review history</button>
          {closed(ticket.state) && <button className="btn" disabled={disabled || ticket.stale} onClick={() => report(ticket)}>Download case report</button>}
        </div>
        {preview && <CaseHistory report={preview} disabled={disabled} />}
      </div>}
      {!ticket?.stale && <form className="security-policy-form" onSubmit={event => { event.preventDefault(); save(); }}>
        {!ticket ? <label>Case ID<input value={caseId} maxLength={32} required pattern="[A-Za-z0-9][A-Za-z0-9._\-]*"
          onChange={event => setCaseId(event.target.value)} disabled={disabled} /></label> : <>
          <label>Disposition<select value={state} disabled={disabled} onChange={event => setState(event.target.value as IncidentState)}>
            <option value="investigating">Investigating</option>
            {ticket.state === 'investigating' && <><option value="escalated">Escalated</option><option value="resolved">Resolved</option><option value="benign">Benign</option></>}
          </select></label>
          <label>Confidence<select value={confidence} disabled={disabled} onChange={event => setConfidence(event.target.value)}>
            <option value="high">High</option><option value="medium">Medium</option><option value="low">Low</option>
          </select></label>
          <label>Finding code<input value={finding} onChange={event => setFinding(event.target.value)} required maxLength={64} disabled={disabled} /></label>
          <label className="incident-wide">Reason for decision<textarea value={note} required minLength={12} maxLength={240} rows={3} disabled={disabled}
            onChange={event => setNote(event.target.value.replace(/[\r\n]+/g, ' '))} placeholder="Explain the observation and your conclusion (12–240 characters)." /></label>
        </>}
        <button className="btn" disabled={disabled || !validSelection || (ticket ? !finding.trim() || note.trim().length < 12 : !caseId.trim())}>
          {!ticket ? 'Open case' : closed(ticket.state) ? 'Reopen investigation' : 'Save review'}
        </button>
      </form>}
      {message && <p role="status">{message}</p>}
    </>}
  </div>;
}

function CaseHistory({ report, disabled }: { report: Report; disabled: boolean }) {
  const [verification, setVerification] = useState('');
  async function compare(file: File) {
    if (file.size > 512 * 1024) { setVerification('Choose a case report up to 512 KB.'); return; }
    try {
      const local: unknown = JSON.parse(await file.text());
      // Verify the entire saved packet against the authorized simulation, even if a file contains a recalculated digest.
      setVerification(JSON.stringify(local) === JSON.stringify(report)
        ? 'Verified against this case revision and its original records.'
        : 'This file differs from the selected case revision. Check the source and report version.');
    } catch { setVerification('Unable to read the file as a JSON case report.'); }
  }
  return <section aria-label="Case history">
    <p>{report.incident.owner} · {report.incident.log}</p>
    <ol className="security-events">{report.incident.history.map((row, index) => <li key={index}>
      <time>{formatSimTime(row.at)}</time>
      <div>
        <strong>v{index + 1} · {row.state} · {row.finding}</strong>
        <p>{row.confidence} confidence · {row.ids.join(', ')}</p>
        <p>{row.note}</p>
      </div>
    </li>)}</ol>
    <p className="desk-note">Source SHA-256 <code>{report.incident.sha256}</code></p>
    <label className="desk-field">Compare a saved report
      <input type="file" accept="application/json,.json" disabled={disabled} onChange={event => {
        const file = event.target.files?.[0];
        if (file) void compare(file);
      }} />
    </label>
    {verification && <p role="status">{verification}</p>}
  </section>;
}
