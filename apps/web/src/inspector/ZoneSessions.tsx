import { useState } from 'react';
import type { DeviceSnapshot, ZoneEvent, ZoneState } from '@netforge/engine';
import { useTickNow } from './TablesView';
import './zone-sessions.css';

const label: Record<ZoneEvent['action'], string> = {
  pass: 'Passed', inspect: 'Inspected', return: 'Reply', drop: 'Blocked',
};
const filters = ['All', 'Replies', 'Blocked', 'Applications', 'Alerts'] as const;
const seconds = (ns: number) => (ns / 1e9).toFixed(2) + ' s';

/** Group retransmissions in the application and alert views. The raw history stays available under All. */
function requestRows(events: ZoneEvent[], group: boolean) {
  const rows: {event: ZoneEvent; times: number[]}[] = [];
  const segments = new Map<string, number[]>();
  for (const event of events) {
    const times = [event.time];
    const s = event.segment, app = event.application;
    if (group && s && app) {
      const key = JSON.stringify([event.pair, event.src, event.dst, s.opened, s.srcPort, s.dstPort, s.sequence,
        app.profile, app.seq, app.action, app.application, app.method, app.host, app.path, event.sensor]);
      const previous = segments.get(key);
      if (previous) {
        previous.push(event.time);
        continue;
      }
      segments.set(key, times);
    }
    rows.push({event, times});
  }
  return rows;
}

function Firewall({ state }: { state: ZoneState }) {
  const [filter, setFilter] = useState<(typeof filters)[number]>('All');
  const [pair, setPair] = useState('');
  const now = useTickNow(250, state.sessions.length > 0);
  const counts = state.counters;
  const pairName = state.pairs.some(row => row.name === pair) ? pair : '';
  const sessions = state.sessions.filter(s => !pairName || pairName === s.pair);
  const hasRequests = state.profiles?.length || state.recent.some(e => e.application);
  const hasSensor = state.pairs.some(p => p.sensor) || state.recent.some(e => e.sensor);
  const available = filters.filter(f => (f !== 'Applications' || hasRequests) && (f !== 'Alerts' || hasSensor));
  const visibleFilter = available.includes(filter) ? filter : 'All';
  const events = state.recent.filter(e => {
    if (pairName && pairName !== e.pair) return false;
    switch (visibleFilter) {
      case 'Replies': return e.action === 'return';
      case 'Blocked': return e.action === 'drop';
      case 'Applications': return e.application !== undefined;
      case 'Alerts': return !!e.sensor;
      case 'All': return true;
    }
  }).reverse();
  return (
    <section className="zone-sessions" aria-label="Zone firewall">
      <div className="zf-header">
        <h3 className="panel-title">Zone firewall</h3>
        <span className="dim">IPv4 transit</span>
      </div>
      <dl className="zf-counts">
        <div><dt>Tracked</dt><dd>{counts.inspected}</dd></div>
        <div><dt>Replies</dt><dd>{counts.returned}</dd></div>
        <div><dt>Passed</dt><dd>{counts.passed}</dd></div>
        <div><dt>Blocked</dt><dd>{counts.dropped}</dd></div>
      </dl>
      <label className="zf-direction">Direction
        <select value={pairName} onChange={e => setPair(e.target.value)}>
          <option value="">All directions</option>
          {state.pairs.map(p => <option key={p.name} value={p.name}>{p.source} → {p.destination} · {p.name}</option>)}
        </select>
      </label>
      <h4>Active sessions ({sessions.length})</h4>
      {sessions.length === 0 ? <p className="dim">No active sessions in this view.</p> : (
        <ul className="zf-rows" aria-label="Active firewall sessions" tabIndex={0}>
          {sessions.map(s => (
            <li key={[s.pair, s.protocol, s.src, s.srcPort, s.dst, s.dstPort, s.echoId].join('|')}>
              <div className="zf-header"><strong>{s.protocol.toUpperCase()} · {s.phase}</strong>
                <span>Expires in {seconds(Math.max(0, s.expires - now))}</span>
              </div>
              <div>{s.src}{s.srcPort && ':' + s.srcPort} → {s.dst}{s.dstPort && ':' + s.dstPort}</div>
              <div className="dim">{s.pair} / {s.rule}{s.echoId !== undefined && ' · ID ' + s.echoId}</div>
              {s.application && <div>{s.application.application} · {s.application.host}{s.application.path}</div>}
              <div>{s.sent} sent · {s.returned} replies</div>
            </li>
          ))}
        </ul>
      )}
      <p className="dim">{counts.closed} closed · {counts.expired} expired · {counts.revoked} revoked</p>
      <h4>Recent decisions</h4>
      <div className="zf-filter" role="group" aria-label="Filter firewall decisions">
        {available.map(f => <button key={f} type="button" aria-pressed={visibleFilter === f} onClick={() => setFilter(f)}>{f}</button>)}
      </div>
      {events.length === 0 ? <p className="dim">No matching decisions.</p> : (
        <ol className="zf-rows" aria-label="Firewall decisions" tabIndex={0}>
          {requestRows(events, visibleFilter === 'Applications' || visibleFilter === 'Alerts').map(({event: e, times}, i) => (
            <li key={e.time + '-' + i} data-action={e.action}>
              <div className="zf-header">
                <strong>{e.sensor?.action === 'alert' ? 'Alert' : e.action === 'inspect' && e.application ? 'Allowed' : label[e.action]} · {e.application?.application ?? e.service}</strong>
                <span className="dim">{seconds(e.time)}</span>
              </div>
              {e.application ? (
                <>
                  <div>{e.application.method ? e.application.method + ' ' + e.application.host + e.application.path : 'Unsupported request'}</div>
                  <div>{e.application.profile} · {e.application.seq === 'implicit' ? 'Implicit denial' : 'Rule ' + e.application.seq}{e.logged && ' · logged'}</div>
                  {e.sensor && (
                    <div className="zf-finding">
                      Signature {e.sensor.seq} · {e.sensor.mode} · {e.sensor.action === 'block' ? 'blocked' : 'forwarded'}
                      {e.sensor.seconds && <div>Threshold reached · {e.sensor.count} in {e.sensor.seconds} s</div>}
                    </div>
                  )}
                  <div className="dim">{e.src} → {e.dst} · {e.pair}</div>
                  {times.length > 1 && (
                    <details className="zf-repeats">
                      <summary>{times.length} packets · {times.length - 1} repeats</summary>
                      <div>{times.map(seconds).join(' · ')}</div>
                    </details>
                  )}
                </>
              ) : (
                <>
                  <div>{e.src} → {e.dst}</div>
                  <div className="dim">{e.source} → {e.destination}{e.pair !== 'none' && ' · ' + e.rule}</div>
                  <div>{e.reason}{e.logged && ' · logged'}</div>
                </>
              )}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

export function ZoneSessions({ device }: { device: DeviceSnapshot }) {
  const state = device.processes.find(p => p.process === 'ipv4')?.state.zones as ZoneState | undefined;
  return state ? <Firewall key={device.id} state={state} /> : null;
}
