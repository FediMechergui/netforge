import { useState } from 'react';
import { buildIpfixExport, IpfixCollector } from '@netforge/engine/pure';
import type { CaptureStatistics } from '@netforge/engine';
import './netscope.css';

interface IpfixPanelResult {
  exportedRecords: number;
  omittedFlows: number;
  templates: IpfixCollector['learnedTemplates'];
  records: IpfixCollector['records'];
  messages: { kind: 'template' | 'data'; templateId: number; records: number; length: number; sequence: number; hex: string }[];
}

function preview(bytes: Uint8Array): string {
  const shown = bytes.subarray(0, 48);
  const hex = Array.from(shown, (byte) => byte.toString(16).padStart(2, '0')).join(' ');
  return bytes.length > shown.length ? `${hex} … (${bytes.length} bytes total)` : hex;
}

/** Offline IPFIX template/collector lesson for one already captured NetScope flow snapshot. */
export function IpfixExportPanel({ stats }: { stats: CaptureStatistics }) {
  const [domain, setDomain] = useState('42007');
  const [result, setResult] = useState<IpfixPanelResult | undefined>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const collect = () => {
    const observationDomainId = Number(domain);
    if (!Number.isInteger(observationDomainId) || observationDomainId < 0 || observationDomainId > 0xffff_ffff) {
      setError('Use an observation domain ID from 0 to 4294967295.');
      setResult(undefined);
      return;
    }
    setBusy(true);
    setError('');
    try {
      const exportTimeSeconds = Math.floor(Date.now() / 1000);
      const exported = buildIpfixExport(stats.flows, { exportTimeSeconds, observationDomainId, sequenceNumber: 0 });
      const collector = new IpfixCollector({ templateTtlSeconds: 600, maxRecords: 10_000 });
      const messages = exported.messages.map((message, index) => {
        const received = collector.receive(message.bytes, exportTimeSeconds + index);
        return { kind: message.kind, templateId: message.templateId, records: received.dataRecords, length: message.bytes.length, sequence: received.sequenceNumber, hex: preview(message.bytes) };
      });
      setResult({
        exportedRecords: exported.exportedRecords,
        omittedFlows: exported.omittedFlows,
        templates: collector.learnedTemplates,
        records: [...collector.records],
        messages,
      });
    } catch (cause) {
      setResult(undefined);
      setError(cause instanceof Error ? cause.message : 'The IPFIX export or collector rejected these flow records.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <details className="ns-ipfix" aria-label="IPFIX template and collector lab">
      <summary>Open IPFIX template / collector lab</summary>
      <p className="ns-note">
        This offline lab encodes the captured directional counters as IPFIX v10 Template and Data messages, then feeds them to a bounded in-browser collector. It is a protocol-format exercise: no router exporter is configured, and no UDP message leaves this browser.
      </p>
      {stats.flowsTruncated && <p className="ns-note" role="status">The capture flow summary is truncated; the export represents only the retained rows.</p>}
      <div className="ns-ipfix-controls">
        <label>Observation domain ID
          <input type="number" min="0" max="4294967295" step="1" value={domain} onChange={(event) => setDomain(event.target.value)} />
        </label>
        <button type="button" className="btn" disabled={busy || stats.flows.length === 0} onClick={collect}>
          {busy ? 'Collecting…' : 'Encode templates and collect flows'}
        </button>
      </div>
      {error && <p className="ns-err" role="alert">{error}</p>}
      {result && (
        <div className="ns-ipfix-result" aria-live="polite">
          <p className="ns-note">
            Collector learned {result.templates.length} template{result.templates.length === 1 ? '' : 's'} and retained {result.records.length} data record{result.records.length === 1 ? '' : 's'} from {result.exportedRecords} flow{result.exportedRecords === 1 ? '' : 's'}. {result.omittedFlows > 0 ? `${result.omittedFlows} unsupported or over-limit flow rows were omitted.` : 'No flow rows were omitted.'} {stats.flowsTruncated && 'The source capture summary is truncated.'}
          </p>
          <h6>Learned templates</h6>
          {result.templates.length === 0 ? <p className="ns-note">No flow had complete IP counters and a supported address tuple.</p> : result.templates.map((template) => (
            <div className="ns-ipfix-template" key={`${template.observationDomainId}:${template.templateId}`}>
              <strong>Domain {template.observationDomainId} · template {template.templateId}</strong>
              <ol>{template.fields.map((field) => <li key={`${field.id}:${field.name}`}><code>{field.id}</code> {field.name} <span>({field.length} bytes)</span></li>)}</ol>
              <p className="ns-note">Expires at collector time {template.expiresAt} unless this template is refreshed.</p>
            </div>
          ))}
          <h6>Received messages</h6>
          <table className="table compact">
            <thead><tr><th>Message</th><th>Template</th><th className="num">Data records</th><th className="num">Bytes</th><th className="num">Sequence</th></tr></thead>
            <tbody>{result.messages.map((message, index) => (
              <tr key={`${message.kind}:${message.templateId}:${index}`}>
                <td>{message.kind === 'template' ? 'Template Set' : 'Data Set'}</td>
                <td className="num">{message.templateId}</td>
                <td className="num">{message.records}</td>
                <td className="num">{message.length}</td>
                <td className="num">{message.sequence}</td>
              </tr>
            ))}</tbody>
          </table>
          <h6>Collected flow records</h6>
          {result.records.length === 0 ? <p className="ns-note">The collector has no decodable data records.</p> : (
            <table className="table compact">
              <thead><tr><th>Source</th><th>Destination</th><th className="num">IP protocol</th><th className="num">Packets</th><th className="num">IP octets</th></tr></thead>
              <tbody>{result.records.map((record, index) => (
                <tr key={`${record.templateId}:${record.source}:${record.destination}:${index}`}>
                  <td className="mono">{record.source}{record.sourcePort === undefined ? '' : `:${record.sourcePort}`}</td>
                  <td className="mono">{record.destination}{record.destinationPort === undefined ? '' : `:${record.destinationPort}`}</td>
                  <td className="num">{record.protocol}</td>
                  <td className="num">{record.packets}</td>
                  <td className="num">{record.ipOctets}</td>
                </tr>
              ))}</tbody>
            </table>
          )}
          <details className="ns-ipfix-raw">
            <summary>Inspect the first message bytes</summary>
            <pre>{result.messages[0]?.hex ?? 'No messages were generated.'}</pre>
          </details>
          <p className="ns-note">The template uses IANA information elements for IP addresses, protocol, transport ports, packet count and IP octet count. Capture start/end times remain in the local flow view; this first export profile does not encode them.</p>
        </div>
      )}
    </details>
  );
}
