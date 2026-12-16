import { useState } from 'react';
import type { DeviceSnapshot } from '@netforge/engine';
import { fmtRemaining, useTickNow } from './TablesView';
import './recovery.css';

type Recovery = NonNullable<DeviceSnapshot['recovery']>;
type Comparison = NonNullable<Recovery['comparison']>;

function Review({ diff }: { diff: Comparison }) {
  const [filter, setFilter] = useState<'all' | 'set' | 'unset'>('all');
  const rows = diff.changes.filter(row => filter === 'all' || filter === row.op);
  const counts = { all: diff.changes.length, set: 0, unset: 0 };
  for (const change of diff.changes) counts[change.op]++;
  return (
    <details className="recovery-review" open>
      <summary>Last comparison · {diff.total} {diff.total === 1 ? 'change' : 'changes'}</summary>
      <p>{diff.left} → {diff.right}</p>
      {!!diff.total && (
        <div className="recovery-filters" role="group" aria-label="Filter configuration changes">
          {(['all', 'unset', 'set'] as const).map(op => (
            <button type="button" key={op} aria-pressed={filter === op} onClick={() => setFilter(op)}>
              {{ all: 'All', unset: 'Remove', set: 'Apply' }[op]} {counts[op]}
            </button>
          ))}
        </div>
      )}
      <div aria-live="polite" className="recovery-changes">
        {rows.map((change, i) => (
          <div key={i} data-op={change.op}>
            <b aria-label={change.op === 'unset' ? 'Remove' : 'Apply'}>{change.op === 'unset' ? '−' : '+'}</b>
            <code>{change.context && <span>{change.context}</span>}{change.command}</code>
          </div>
        ))}
        {!rows.length && <span className="dim">{diff.total ? 'No changes in this filter.' : 'The configurations match.'}</span>}
      </div>
      {diff.total > diff.changes.length && <p>Showing the first {diff.changes.length} of {diff.total} changes.</p>}
    </details>
  );
}

function Deadline({ pending }: { pending: NonNullable<Recovery['pending']> }) {
  const now = useTickNow();
  return (
    <div className="recovery-pending">
      <b role="timer">Rollback in {fmtRemaining(pending.deadline - now)}</b>
      <div>{pending.url}</div>
      <p>Use <code>configure confirm</code> to keep the change or <code>configure revert now</code> to undo it.</p>
    </div>
  );
}

export function RecoveryView({ state }: { state: Recovery }) {
  const diff = state.comparison;
  return (
    <section className="insp-section recovery" aria-label="Configuration archive">
      <div className="panel-title">Configuration archive</div>
      {state.pending && <Deadline pending={state.pending} />}
      {state.lastError && <p className="recovery-error">{state.lastError}</p>}
      <div className="recovery-status" data-saved={state.startupMatches}>
        {state.startupMatches ? 'Startup matches running' : 'Startup differs from running'}
      </div>
      {state.path && <>
        <div className="recovery-volume">
          <strong>{state.path}</strong>
          <span>{state.versions.length} of {state.maximum} versions</span>
        </div>
        <ol className="recovery-versions">
          {state.versions.map(v => (
            <li key={v.url}>
              <span>{v.url}{v.matchesRunning && <b>Current</b>}</span>
              <small>{v.size} B</small>
            </li>
          ))}
        </ol>
        <div className="dim">{state.writeMemory ? 'Also archives on write memory' : 'Manual archive'}</div>
      </>}
      {diff && <Review key={diff.left + '|' + diff.right + '|' + diff.total} diff={diff} />}
      {!!state.history.length && (
        <details className="recovery-events">
          <summary>Change history · {state.history.length}</summary>
          <ol>{state.history.slice().reverse().map((item, i) => (
            <li key={i}><span>{(item.at / 1e9).toFixed(1)} s</span><b>{item.action}</b> {item.url}</li>
          ))}</ol>
        </details>
      )}
      {!diff && <p>Run <code>show archive config differences</code> in the console to review a comparison here.</p>}
    </section>
  );
}
