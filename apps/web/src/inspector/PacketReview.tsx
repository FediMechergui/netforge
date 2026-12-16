import { useState } from 'react';
import type { DeviceSnapshot } from '@netforge/engine';
import { formatDurationNs } from '../vocab/fields';
import './packet-review.css';

type Review = NonNullable<DeviceSnapshot['diagnostics']>;
type Path = Review['paths'][number];
const last = (path: Path) => path.steps[path.steps.length - 1]!;
const result = (path: Path) => {
  switch (last(path).stage) {
    case 'drop': return 'Dropped';
    case 'transmit': return 'Sent';
    case 'deliver': return 'Local';
    default: return 'Incomplete';
  }
};

function saveReport(state: Review) {
  const file = new Blob([JSON.stringify({ format: 'netforge.packet-review/1', ...state }, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'packet-review.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function PacketDetail({ path }: { path: Path }) {
  const first = path.steps[0]!.at;
  const type = path.icmpType === 8 ? 'Echo request' : path.icmpType === 0 ? 'Echo reply' : 'IP protocol ' + path.protocol;
  return (
    <div className="pr-detail" aria-live="polite">
      <div className="pr-address">{path.source} → {path.destination}</div>
      <div className="dim">{type} · PDU {path.pdu} · {(first / 1e9).toFixed(3)} s</div>
      {path.parent !== undefined && <div>Copy of PDU {path.parent}</div>}
      {path.triggeredBy !== undefined && <div>Triggered by PDU {path.triggeredBy}</div>}
      <ol aria-label="Packet path">
        {path.steps.map((step, index) => (
          <li key={index} data-stage={step.stage}>
            <div><strong>{step.stage}</strong>{step.reason && <b> · {step.reason}</b>}
              {step.ttl !== undefined && <span>TTL {step.ttl}</span>}</div>
            <div>{step.stage === 'route' && step.prefix && step.nextHop
              ? step.prefix + ' via ' + step.nextHop + ' on ' + step.port
              : step.detail}</div>
            {step.list && step.sequence !== undefined && <div>ACL {step.list} · sequence {step.sequence}</div>}
            {step.at !== first && <small>+{step.at - first} ns</small>}
          </li>
        ))}
      </ol>
      {path.truncated && <div className="dim">Intermediate steps omitted.</div>}
    </div>
  );
}

export function PacketReview({ state }: { state: Review }) {
  const [filter, setFilter] = useState('All');
  const [selected, setSelected] = useState(0);
  const retained = state.paths;
  const paths = retained.filter(p => filter === 'All' || result(p) === filter);
  const current = paths.find(p => p.number === selected) ?? paths.at(-1);
  const scope = state.condition;
  return (
    <section className="insp-section packet-review" aria-label="Packet review">
      <div className="pr-head"><div className="panel-title">Packet review</div>
        <button type="button" disabled={!retained.length && !state.comparisons.length} onClick={() => saveReport(state)}>Export JSON</button>
      </div>
      <div className="pr-status"><strong data-running={state.active}>{state.active ? 'Capturing' : 'Stopped'}</strong>
        <span>{retained.length} of {state.limit} retained</span>
        {!!state.evicted && <span>{state.evicted} evicted</span>}
      </div>
      <div className="dim">{scope.ingress ?? 'Any ingress'} · {scope.source ? scope.source + ' → ' + scope.destination : 'Any IPv4 pair'}</div>
      {!!retained.length && <div className="pr-filters" role="group" aria-label="Filter packet outcomes">
        {['All', 'Dropped', 'Sent'].map(key => (
          <button key={key} type="button" aria-pressed={filter === key} onClick={() => { setFilter(key); setSelected(0); }}>
            {key} {key === 'All' ? retained.length : retained.filter(p => result(p) === key).length}
          </button>
        ))}
      </div>}
      {current ? <>
        <select aria-label="Captured packet" value={current.number} onChange={e => setSelected(Number(e.target.value))}>
          {paths.slice().reverse().map(p => <option key={p.number} value={p.number}>
            #{p.number} · {result(p)} · {last(p).reason ?? last(p).port ?? 'PDU ' + p.pdu}
          </option>)}
        </select>
        <PacketDetail path={current} />
      </> : <p>{retained.length ? 'No packets match this filter.' : state.active ? 'Waiting for a matching IPv4 packet.' : 'No retained packet paths.'}</p>}
      {state.comparisons.slice().reverse().map(({ before, after, added, removed }) => (
        <details className="pr-diff" key={before.command} open>
          <summary>{after ? 'Before and after' : 'Saved baseline'}<code>{before.command}</code></summary>
          <div className="dim">
            Baseline at {(before.at / 1e9).toFixed(3)} s
            {after && (after.at === before.at ? ' · Same simulation instant' : ' · Compared ' + formatDurationNs(after.at - before.at) + ' later')}
          </div>
          {!after && before.lines.map((line, i) => <code key={i}>{line}</code>)}
          {removed.map((line, i) => <code key={'old' + i} className="pr-old">− {line}</code>)}
          {added.map((line, i) => <code key={'new' + i} className="pr-new">+ {line}</code>)}
          {after && !removed.length && !added.length && <div className="dim">No changes.</div>}
        </details>
      ))}
    </section>
  );
}
