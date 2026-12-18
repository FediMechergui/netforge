import { useState } from 'react';
import type { AaaView, DeviceSnapshot } from '@netforge/engine';
import { downloadFile } from '../shared/download-file';
import './access-evidence.css';

type RecordRow = AaaView['history'][number];
const filters = ['All', 'Decisions', 'Accounting'] as const;
type Filter = typeof filters[number];
const isAccounting = (r: RecordRow) => r.operation === 'Start' || r.operation === 'Stop';
const format = (n: number) => (n / 1e9).toFixed(3) + ' s';

export function matchAccounting(records: RecordRow[]) {
  const times = new Map<string, RecordRow>();
  const labels = new Map<number, string>();
  for (const row of records) {
    if (!row.session || !isAccounting(row) || !['acknowledged', 'recorded'].includes(row.result)) continue;
    const key = JSON.stringify([row.session, row.user, row.peer, row.result]);
    if (row.operation === 'Start') {
      times.set(key, row);
      labels.set(row.sequence, 'No matching stop in history');
      continue;
    }
    const start = times.get(key);
    if (start) {
      labels.set(row.sequence, 'Paired with start #' + start.sequence + ' · ' + format(row.at - start.at));
      labels.set(start.sequence, 'Paired with stop #' + row.sequence);
      times.delete(key);
    } else labels.set(row.sequence, 'No matching start in history');
  }
  return labels;
}

export function AccessHistory({state, name}: {state: AaaView; name: string}) {
  const [filter, choose] = useState<Filter>('All');
  const [user, setUser] = useState('');
  const labels = matchAccounting(state.history);
  const matches = state.history.filter(row => row.user.toLowerCase().includes(user.trim().toLowerCase())
    && (filter === 'All' || (filter === 'Accounting' ? isAccounting(row) : !isAccounting(row))));
  return <section className="access-review" aria-label="Remote access evidence">
    <div className="access-heading">
      <h3>Remote access</h3>
      <button type="button" className="btn" disabled={!matches.length} onClick={() =>
        downloadFile('remote-access.json', {device: name, unit: 'nanoseconds', records: matches})}>Export records</button>
    </div>
    {state.enabled && <p><strong>Login</strong> · {state.methods.join(' → ')} · {state.timeout} s per server</p>}
    {!!state.servers.length && <p>Servers · {state.servers.join(', ')}</p>}
    {!!state.clients.length && <p>Trusted clients · {state.clients.join(', ')}</p>}
    <p className="dim">{state.pending} pending · {state.discarded} discarded</p>
    <div role="group" aria-label="Filter access records">
      {filters.map(f => <button className="btn" type="button" key={f} aria-pressed={filter === f} onClick={() => choose(f)}>{f}</button>)}
    </div>
    <input className="input" type="search" aria-label="Filter by account" placeholder="Filter by account" value={user}
      onChange={e => setUser(e.currentTarget.value)} />
    <p className="dim" role="status">{matches.length} of {state.history.length} records · newest first</p>
    {matches.length > 0 && <ol tabIndex={0} aria-label="Access records">
      {matches.slice().reverse().map(row => <li key={row.sequence}
        data-warning={['timeout', 'reject', 'denied', 'undelivered', 'unavailable'].includes(row.result)}>
        <div className="access-heading"><strong>{row.operation} · {row.result}</strong><span>#{row.sequence} · {format(row.at)}</span></div>
        <div>{row.user} · {row.peer}</div>
        {row.session && <code>{row.session}</code>}
        {labels.has(row.sequence) && <div>{labels.get(row.sequence)}</div>}
      </li>)}
    </ol>}
  </section>;
}

export function AccessEvidence({ device }: { device: DeviceSnapshot }) {
  const state = device.processes.find(p => p.process === 'vty')?.state.aaa as AaaView | undefined;
  return state ? <AccessHistory key={device.id} name={device.name} state={state} /> : null;
}
