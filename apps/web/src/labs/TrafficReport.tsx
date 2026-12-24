import type { LabStatus } from '@netforge/engine';
import { useState } from 'react';
import { downloadFile } from '../shared/download-file';
import { trafficSummary, type TrafficSummary } from './traffic';
import './traffic-report.css';

const filters = { all: 'All', red: 'Drill', service: 'Service', unverified: 'Unverified' };
const outcomes = { served: 'Served', reached: 'Reached server', blocked: 'Blocked', unverified: 'Unverified' };

export function TrafficReport({status, baseline}: {status: LabStatus; baseline?: TrafficSummary | undefined}) {
  const [filter, setFilter] = useState<keyof typeof filters>('all');
  const latest = trafficSummary(status);
  if (!latest) return null;
  const first = baseline?.lab === latest.lab ? baseline : null;
  const rows = latest.trials.filter(t => filter === 'all' || (filter === 'unverified' ? t.outcome === filter : t.workload === filter));
  return (
    <section className="traffic-report" aria-label="Traffic report">
      <div className="traffic-head">
        <h3 className="panel-title">Traffic report</h3>
        <button className="btn" type="button" onClick={() => downloadFile('branch-traffic.json', { baseline: first, latest })}>
          Export traffic report
        </button>
      </div>
      <dl className="traffic-metrics">
        <div><dt>Blue score</dt><dd>{latest.bluePoints} / {latest.total}
          {first && <small>First check {first.bluePoints}</small>}</dd></div>
        <div><dt>Red arrivals</dt><dd>{latest.redPoints} / {latest.drillTotal}
          {first && <small>First check {first.redPoints}</small>}</dd></div>
        <div><dt>Normal visits served</dt><dd>{latest.served} / {latest.serviceTotal}
          {first && <small>First check {first.served}</small>}</dd></div>
      </dl>
      {!first && <p>Choose <strong>Check my work</strong> to record your first result for this session.</p>}
      <p role="status">{latest.blocked} of {latest.drillTotal} drill requests blocked.
        {latest.unverified > 0 && <strong> {latest.unverified} unverified. Check connectivity and the server before judging the firewall.</strong>}
      </p>
      <details>
        <summary>Inspect {latest.trials.length} requests</summary>
        <p className="dim">A red point means the request reached the server, even if the reply failed. The blue score also checks the controls and workstation recovery.</p>
        <div className="traffic-filters" role="group" aria-label="Filter requests">
          {(Object.keys(filters) as (keyof typeof filters)[]).map(key =>
            <button key={key} className="btn" type="button" aria-pressed={filter === key} onClick={() => setFilter(key)}>{filters[key]}</button>)}
        </div>
        {rows.length ? <ul>{rows.map((row, i) =>
          <li key={i} data-outcome={row.outcome}>
            <span>{filters[row.workload]} · {row.from} → {row.server}</span>
            <code>{row.path}{row.tag && <span> · {row.tag}</span>}</code>
            <strong>{outcomes[row.outcome]}</strong>
          </li>)}</ul> : <p>No requests match this filter.</p>}
      </details>
    </section>
  );
}
