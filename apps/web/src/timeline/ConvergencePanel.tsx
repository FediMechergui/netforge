import { useEffect, useRef, useState } from 'react';
import type { ConvergenceProtocol } from '@netforge/engine';
import { CONVERGENCE_QUIET_MS, MS, SEC } from '@netforge/engine/contracts';
import { engine } from '../bridge/client';
import { useStore } from '../store/store';
import { readConvergence, type ConvergenceReport } from './convergence-client';

export function ConvergenceResultView({ report }: { report: ConvergenceReport }) {
  const result = report.control;
  return <div role="status" className="convergence-result">
    <p>{result.durationNs === null ? 'No full quiet period was observed. Advance the simulation and measure again.' : `Control plane settled after ${(result.durationNs / MS).toFixed(3)} ms (${result.changes} changes).`}</p>
    {result.last && <p>Last change: {result.last.device} · {result.last.subject}</p>}
    <p>{report.firstPing === null ? 'No successful ping is recorded in this interval.' : `First successful ping: ${((report.firstPing.at - result.from) / MS).toFixed(3)} ms after the start, on ${report.firstPing.device}; round trip ${(report.firstPing.rtt / MS).toFixed(3)} ms.`}</p>
    <p>Measured through {(report.to / SEC).toFixed(3)} s. Control-plane quiet does not prove end-to-end connectivity.</p>
  </div>;
}

/** Explicit measurements keep expensive trace reads out of the playback render loop. */
export function ConvergencePanel({ now, reviewing }: { now: number; reviewing: boolean }) {
  const epoch = useStore((state) => state.epoch);
  const devices = useStore((state) => state.snapshot?.devices);
  const [protocol, setProtocol] = useState<ConvergenceProtocol>('routing');
  const [only, setOnly] = useState('');
  const [device, setDevice] = useState('');
  const [from, setFrom] = useState('0');
  const [report, setReport] = useState<ConvergenceReport | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const generation = useRef(0);
  useEffect(() => {
    generation.current++; setReport(null); setError(''); setBusy(false); setFrom('0'); setDevice('');
    return () => { generation.current++; };
  }, [epoch]);
  const clear = () => { generation.current++; setReport(null); setError(''); setBusy(false); };
  return <>
    <p>Choose the instant of a fault or configuration change. A quiet period confirms the last control-plane change; a successful ping is reported separately.</p>
    <form onSubmit={(event) => {
      event.preventDefault();
      const start = Math.round(Number(from) * SEC), id = ++generation.current;
      setReport(null); setError('');
      if (from.trim() === '' || !Number.isFinite(start) || start < 0 || start > now) { setError('Enter a start time within the live simulation.'); return; }
      setBusy(true);
      void readConvergence((query) => engine.traceQuery(query), {
        protocol, from: start, to: now, ...(device ? { devices: [device] } : {}),
        ...(protocol === 'routing' && (only === 'ospf' || only === 'eigrp') ? { only } : {}),
      }, () => generation.current !== id).then((value) => { if (generation.current === id) setReport(value); }, (err: unknown) => { if (generation.current === id) setError(err instanceof Error ? err.message : String(err)); }).finally(() => { if (generation.current === id) setBusy(false); });
    }}>
      <label>Protocol<select value={protocol} onChange={(event) => { setProtocol(event.target.value as ConvergenceProtocol); clear(); }}>
        <option value="routing">Routing</option><option value="stp">Spanning tree</option><option value="etherchannel">EtherChannel</option><option value="fhrp">Gateway redundancy</option><option value="wireless">Wireless</option><option value="wan">WAN</option>
      </select></label>
      {protocol === 'routing' && <label>Routing process<select value={only} onChange={(event) => { setOnly(event.target.value); clear(); }}><option value="">All routing</option><option value="ospf">OSPF / OSPFv3</option><option value="eigrp">EIGRP</option></select></label>}
      <label>Device<select value={device} onChange={(event) => { setDevice(event.target.value); clear(); }}><option value="">All devices</option>{devices?.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}</select></label>
      <label>Start time (seconds)<input type="number" min="0" step="any" max={now / SEC} value={from} onChange={(event) => { setFrom(event.target.value); clear(); }} required /></label>
      <button type="button" onClick={() => { setFrom(String(now / SEC)); clear(); }}>Mark now</button>
      <button type="submit" disabled={busy || reviewing}>{busy ? 'Measuring…' : 'Measure'}</button>
    </form>
    <p>Required quiet period: {CONVERGENCE_QUIET_MS[protocol] / 1000} s.{reviewing ? ' Return to now to measure the live trace.' : ''}</p>
    {error && <p role="alert">{error}</p>}
    {report && <ConvergenceResultView report={report} />}
  </>;
}
