import { useState } from 'react';
import type { DeviceSnapshot, NtpStateView, SyslogMessageRow } from '@netforge/engine';
import type { IpfixCollectedFlow } from '@netforge/engine/pure';
import { useStore } from '../store/store';
import './time-evidence.css';

type Flow = IpfixCollectedFlow;
type Logged = Pick<SyslogMessageRow, 'from' | 'hostname' | 'stamp' | 'message' | 'receivedStamp' | 'severity' | 'updatedAt'>;

function flowLabel(flow: Flow) {
  const src = flow.source + (flow.sourcePort === undefined ? '' : ':' + flow.sourcePort);
  const dst = flow.destination + (flow.destinationPort === undefined ? '' : ':' + flow.destinationPort);
  return src + ' → ' + dst;
}

/** A matching destination alone is insufficient. Limit this join to logged transport ACL permits. */
export function logMatchesFlow(flow: Flow, log: Logged) {
  if (!flow.startStamp || !flow.exporterAddress || log.severity !== 6 || log.from !== flow.exporterAddress || log.stamp !== flow.startStamp) return false;
  if (flow.sourcePort === undefined || flow.destinationPort === undefined) return false;
  const protocol = flow.protocol === 17 ? 'udp' : flow.protocol === 6 ? 'tcp' : undefined;
  if (!protocol || !log.message.startsWith('%ACL-6:')) return false;
  const tuple = flow.source + '(' + flow.sourcePort + ') -> ' + flow.destination + '(' + flow.destinationPort + ')';
  return log.message.includes(' permitted ' + protocol + ' ' + tuple + ', ');
}

function ClockEvidence({ state }: { state: NtpStateView }) {
  const info = state.auth!;
  return (
    <section className="insp-section time-evidence" aria-label="Time authentication">
      <div className="panel-title">Time authentication</div>
      <strong>{info.required ? 'Signed time required' : 'Per-server policy'}</strong>
      {state.peers.map(peer => (
        <div className="te-peer" key={peer.address}>
          <div><b>{peer.address}</b> · {peer.authenticated ? 'Verified' : 'Unverified'}</div>
          <div>{peer.keyId ? 'Key ' + peer.keyId + ' · ' + (peer.algorithm ?? 'undefined') + (peer.trusted ? ' · trusted' : ' · untrusted') : 'No key assigned'}</div>
          {peer.lastReject && <div className="te-warn">{peer.lastReject}</div>}
        </div>
      ))}
      {state.master && <div>Time master · stratum {state.master.stratum}</div>}
      <div className="dim">Verified requests {info.acceptedRequests} · replies {info.acceptedReplies}</div>
      <div className="dim">Refused {info.rejected} · replays {info.replays}</div>
      {info.lastReject && <div className="te-warn">Last refusal · {info.lastReject}</div>}
    </section>
  );
}

const uniqueFlow = (r: Flow) => [r.exporterAddress, r.observationDomainId, r.protocol, r.source, r.sourcePort, r.destination,
  r.destinationPort, r.flowStartMilliseconds, r.flowEndMilliseconds].join('|');

export function FlowComparison({ devices, records }: { devices: readonly DeviceSnapshot[]; records: readonly Flow[] }) {
  const [picked, setPicked] = useState('');
  const choices = records.filter(r => r.flowStartMilliseconds !== undefined && r.flowEndMilliseconds !== undefined).slice(-64).reverse();
  const current = choices.find(r => uniqueFlow(r) === picked) ?? choices[0];
  if (!current) return null;
  const source = current.exporterAddress ? devices.find(d => d.ports.some(p => p.l3.ipv4?.address === current.exporterAddress)) : undefined;
  const logRows = devices.flatMap(d => {
    const table = d.tables.extra?.find(t => t.name === 'syslog-messages');
    const rows = (table?.rows ?? []) as unknown as Logged[];
    return rows.filter(log => logMatchesFlow(current, log)).map(log => ({ receiver: d.name, log }));
  });
  const clock = source?.tables.extra?.find(t => t.name === 'clock')?.rows[0];
  const duration = current.flowEndMilliseconds! - current.flowStartMilliseconds!;
  const latest = logRows.find(({ log }) => log.hostname === source?.name && clock?.source === 'ntp' &&
    typeof clock.authenticationKeyId === 'number' && typeof clock.since === 'number' && clock.since <= log.updatedAt);
  const match = latest ?? logRows[0];
  return (
    <section className="insp-section time-evidence" aria-label="Flow and log comparison">
      <div className="panel-title">Flow and log comparison</div>
      <label>Timed flow
        <select value={uniqueFlow(current)} onChange={e => setPicked(e.target.value)}>
          {choices.map((r, i) => <option key={i} value={uniqueFlow(r)}>{r.startStamp} · {r.source}:{r.sourcePort ?? '–'} · domain {r.observationDomainId}</option>)}
        </select>
      </label>
      <p className="te-route">{flowLabel(current)}</p>
      <div className="dim">Domain {current.observationDomainId} · exporter {current.exporterAddress}</div>
      <div className="te-stats">
        <div><b>{current.packets}</b>{current.samplingInterval ? 'sampled packets' : 'packets'}</div>
        <div><b>{current.ipOctets}</b>IP bytes</div>
        <div><b>{duration} ms</b>duration</div>
      </div>
      <ol className="te-track">
        <li>First packet · exporter UTC<br /><b>{current.startStamp}</b></li>
        {match && <li>Permit sent to {match.receiver}<br /><b>{match.log.stamp}</b>
          <details><summary>Read the permit</summary><p>{match.log.message}</p>
            <span className="dim">Receiver clock · {match.log.receivedStamp}</span>
          </details>
        </li>}
        <li>Last packet · +{duration} ms</li>
      </ol>
      <div role="status" className={latest ? 'te-result' : 'te-warn'}>
        {latest ? 'Matching permit · exporter time verified with key ' + clock?.authenticationKeyId
          : match ? 'Matching permit · check the current clock source' : 'No matching permit in the retained logs'}
      </div>
      <small>Match both addresses, ports, protocol, exporter and sender time. Check delivery at the receiver separately.</small>
    </section>
  );
}

function CompareTimings({ records }: { records: Flow[] }) {
  const devices = useStore(s => s.snapshot?.devices);
  return <FlowComparison devices={devices ?? []} records={records} />;
}

export function TimeEvidence({ device }: { device: DeviceSnapshot }) {
  const time = device.processes.find(p => p.process === 'ntp')?.state as unknown as NtpStateView | undefined;
  const flows = device.processes.find(p => p.process === 'ipfix')?.state.records as Flow[] | undefined;
  return <>
    {time?.auth && <ClockEvidence state={time} />}
    {!!flows?.length && <CompareTimings records={flows} />}
  </>;
}
