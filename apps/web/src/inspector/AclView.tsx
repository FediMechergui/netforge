import { useEffect, useId, useRef, useState } from 'react';
import type { AclListView, DeviceSnapshot, SimSnapshot } from '@netforge/engine';
import { timeRangeActive } from '@netforge/engine/pure';
import { formatClock } from '@netforge/engine/contracts';
import { engine } from '../bridge/client';
import type { AclEvaluateResult } from '../bridge/protocol';
import { useStore } from '../store/store';
import { aclAdvisor } from './acl-advisor';
import { aclImpactPreview } from './acl-impact';
import { aclDraft, aclDraftText, aclFindings, aclPacket } from './acl-tester';
import { aclSnapshotContext } from './acl-context';
import './acl.css';

export function AclEntries({ list }: { list: AclListView }) {
  const explicit = list.entries.some((entry) => entry.seq !== null);
  const findings = aclFindings(aclDraft(list, aclDraftText(list)));
  return <>
    <p>{list.bindings.length === 0 ? 'Not applied as a packet filter.' : list.bindings.map((binding) => `${binding.iface} ${binding.dir}`).join(' · ')}</p>
    {!explicit && <p role="note">This list has no explicit entries. It permits traffic until a rule is added; its implicit tail is inactive.</p>}
    <table className="acl-entries">
      <caption>IPv{list.family} {list.type} list {list.name}</caption>
      <thead><tr><th scope="col">Sequence</th><th scope="col">Rule</th><th scope="col">Hits</th></tr></thead>
      <tbody>{list.entries.map((entry) => <tr key={entry.seq ?? entry.implicit} className={entry.seq === null ? 'acl-implicit' : ''}>
        <td>{entry.seq ?? `implicit ${entry.implicit}`}</td><td><code>{entry.text}</code></td><td>{entry.matches}</td>
      </tr>)}</tbody>
    </table>
    {findings.length > 0 && <ul aria-label="ACL findings">{findings.map((finding, i) => <li key={i}><strong>{finding.severity}:</strong> {finding.text}</li>)}</ul>}
  </>;
}

export function AclDecisionView({ result }: { result: AclEvaluateResult }) {
  return <div role="status" className="acl-decision">
    <strong>{result.decision.action.toUpperCase()}</strong>{result.decision.seq === null ? result.decision.implicit === undefined ? ' — no active list entries' : ` — implicit ${result.decision.implicit}` : ` — entry ${result.decision.seq}`}
    <ol aria-label="First-match evaluation">{result.decision.trail.map((step, i) => <li key={i}>
      <code>{step.seq}: {step.text}</code> — {step.result === 'match' ? 'matched; evaluation stops here' : `missed${step.failed === undefined ? '' : ` (${step.failed})`}`}
    </li>)}</ol>
  </div>;
}

export function AclScheduleView({ device, now }: { device: DeviceSnapshot; now: number }) {
  if (!device.runningConfig.includes('time-range')) return null;
  const context = aclSnapshotContext(device, now), ranges = [...(context.timeRanges?.values() ?? [])];
  return <details><summary>Access schedules</summary>
    <p>{context.clock ? `Device clock: ${formatClock(context.clock, 'show-clock')}` : 'Device clock unavailable.'}</p>
    {ranges.length === 0 ? <p>No schedules are defined. Rules that name a missing schedule are inactive.</p> : <table className="acl-entries">
      <caption>Schedules at the displayed simulation time</caption>
      <thead><tr><th scope="col">Name</th><th scope="col">Status</th><th scope="col">Intervals</th></tr></thead>
      <tbody>{ranges.map(range => <tr key={range.name}><td>{range.name}</td><td>{timeRangeActive(range, context.clock) ? 'Active' : 'Inactive'}{range.invalid ? ` · ${range.invalid}` : ''}</td><td>{[...(range.absolute ? [range.absolute.text] : []), ...range.periodic.map(row => row.text)].map(text => <div key={text}><code>{text}</code></div>)}</td></tr>)}</tbody>
    </table>}
    <p>Times use this device's configured timezone. The start is included; the end is excluded. Edit schedules in the console.</p>
  </details>;
}

function PacketTester({ list, device }: { list: AclListView; device: string }) {
  const prefix = useId();
  const request = useRef(0);
  const [result, setResult] = useState<AclEvaluateResult | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => () => { request.current++; }, []);
  const field = (name: string, label: string, initial = '') => <label htmlFor={`${prefix}-${name}`} key={name}>{label}<input id={`${prefix}-${name}`} name={name} defaultValue={initial} autoComplete="off" spellCheck={false} /></label>;
  return <details open><summary>Test a packet</summary>
    <p>A read-only first-match evaluation of this list. No traffic is sent and hit counters stay unchanged.</p>
    <form onSubmit={(event) => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      const get = (name: string) => String(data.get(name) ?? '');
      const id = ++request.current;
      setResult(null); setError('');
      try {
        const tuple = aclPacket({ family: list.family, src: get('src'), dst: get('dst'), protocol: get('protocol'), srcPort: get('srcPort'), dstPort: get('dstPort'), icmpType: get('icmpType'), icmpCode: get('icmpCode'), tcpFlags: get('tcpFlags'), dscp: get('dscp'), fragment: data.has('fragment') });
        setBusy(true);
        void engine.aclEvaluate(device, list.name, tuple).then((value) => { if (request.current === id) setResult(value); }, (err: unknown) => { if (request.current === id) setError(String(err)); }).finally(() => { if (request.current === id) setBusy(false); });
      } catch (err) { setError(err instanceof Error ? err.message : String(err)); setBusy(false); }
    }}>
      <div className="acl-fields">
        {field('src', 'Source address', list.family === 4 ? '192.0.2.10' : '2001:db8::10')}
        {field('dst', 'Destination address', list.family === 4 ? '198.51.100.20' : '2001:db8:1::20')}
        {field('protocol', 'Protocol (name or number)', 'tcp')}
        {field('srcPort', 'Source port')}{field('dstPort', 'Destination port')}
        {field('tcpFlags', 'TCP flags (decimal)')}{field('icmpType', 'ICMP type')}{field('icmpCode', 'ICMP code')}
        {list.family === 4 && field('dscp', 'DSCP (0–63)')}
      </div>
      <label className="acl-checkbox"><input type="checkbox" name="fragment" /> Non-initial fragment (no transport header)</label>
      <button type="submit" disabled={busy}>{busy ? 'Evaluating…' : 'Evaluate packet'}</button>
    </form>
    {error && <p role="alert">{error}</p>}
    {result && <AclDecisionView result={result} />}
  </details>;
}

function DraftPreview({ list, device, world }: { list: AclListView; device: DeviceSnapshot; world: SimSnapshot }) {
  const [draft, setDraft] = useState(() => aclDraftText(list));
  const [preview, setPreview] = useState<ReturnType<typeof aclImpactPreview> | null>(null);
  const [error, setError] = useState('');
  const findings = aclAdvisor(list, device, world);
  return <details><summary>Placement and draft impact</summary>
    <p>Static IPv4 guidance for up to 50 active hosts. Return routes approximate ingress; other policies, NAT and path changes are outside this preview.</p>
    {findings.length ? <ul>{findings.map((finding, i) => <li key={i}>{finding.text}</li>)}</ul> : <p>No placement warning for the available hosts and bindings.</p>}
    <label>Draft rules<textarea rows={7} value={draft} spellCheck={false} onChange={(event) => { setDraft(event.target.value); setPreview(null); setError(''); }} /></label>
    <button type="button" onClick={() => {
      try { setPreview(aclImpactPreview(list, draft, device, world)); setError(''); }
      catch (err) { setError(err instanceof Error ? err.message : String(err)); setPreview(null); }
    }}>Preview draft</button>
    <p>The draft is not applied to the device.</p>
    {error && <p role="alert">{error}</p>}
    {preview && <div role="status">
      <p>{preview.tested} representative flows across {preview.hosts} hosts; {preview.changes.length} decisions change.{preview.omitted > 0 ? ` ${preview.omitted} further hosts omitted.` : ''}</p>
      {preview.changes.length > 0 && <table className="acl-entries"><thead><tr><th>Source</th><th>Destination</th><th>Traffic</th><th>Change</th></tr></thead><tbody>{preview.changes.map((flow, i) => <tr key={i}><td>{flow.source}</td><td>{flow.destination}</td><td>{flow.service}</td><td>{flow.before} → {flow.after}</td></tr>)}</tbody></table>}
    </div>}
  </details>;
}

/** Mounted beside the generic tables; configured but unbound lists remain inspectable. */
export function AclView({ device, focus = null }: { device: DeviceSnapshot; focus?: string | null }) {
  const world = useStore((state) => state.snapshot);
  const epoch = useStore((state) => state.epoch);
  const [lists, setLists] = useState<readonly AclListView[]>([]);
  const [selected, setSelected] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  useEffect(() => { if (focus !== null) setSelected(focus); }, [focus]);
  const hitSignature = JSON.stringify(device.tables.extra?.find((table) => table.name === 'acl')?.rows ?? []);
  useEffect(() => {
    let active = true;
    setLoading(true);
    void engine.aclLists(device.id).then((value) => {
      if (active) { setLists(value.lists); setError(''); }
    }, (err: unknown) => { if (active) setError(String(err)); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [device.id, device.runningConfig, hitSignature, epoch]);
  const key = (list: AclListView) => `${list.family}:${list.name}`;
  const list = lists.find((entry) => key(entry) === selected) ?? lists[0];
  return <section className="acl-workbench" aria-label="ACL workbench">
    <h3>Access lists</h3>
    {world !== null && <AclScheduleView device={device} now={world.now} />}
    {error ? <p role="alert">{error}</p> : list === undefined ? <p>{loading ? 'Loading access lists…' : 'No access lists are configured on this device.'}</p> : <>
      <label>List<select aria-label="Access list" value={key(list)} onChange={(event) => setSelected(event.target.value)}>{lists.map((entry) => <option key={key(entry)} value={key(entry)}>IPv{entry.family} · {entry.name} ({entry.type})</option>)}</select></label>
      <AclEntries list={list} />
      <PacketTester key={`${key(list)}:${aclDraftText(list)}`} list={list} device={device.id} />
      {list.family === 4 && world !== null && <DraftPreview key={`${key(list)}:${aclDraftText(list)}`} list={list} device={device} world={world} />}
    </>}
  </section>;
}
