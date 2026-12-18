import { useState } from 'react';
import type { ControlPlaneView, DeviceSnapshot, LoginGuardView } from '@netforge/engine';
import { downloadFile } from '../shared/download-file';
import './access-evidence.css';
import './management-protection.css';

type Row = ControlPlaneView['classes'][number];
const metrics = ['matched', 'bytes', 'conform', 'exceed', 'marked', 'dropped'] as const;

/** A counter reset or policy replacement invalidates the comparison. */
export function comparePolicy(current: ControlPlaneView, baseline: ControlPlaneView): Row[] | undefined {
  if (current.policy !== baseline.policy || current.revision !== baseline.revision ||
      current.classes.length !== baseline.classes.length || baseline.error || current.error) return;
  const rows: Row[] = [];
  for (const [i, row] of current.classes.entries()) {
    const old = baseline.classes[i];
    if (!old || old.name !== row.name || old.rateBps !== row.rateBps || old.burstBytes !== row.burstBytes ||
        old.exceedAction !== row.exceedAction || old.conformAction !== row.conformAction) return;
    const next = {...row};
    for (const key of metrics) {
      if (row[key] < old[key]) return;
      next[key] -= old[key];
    }
    rows.push(next);
  }
  return rows;
}

function TrafficClass({row}: {row: Row}) {
  const accepted = row.matched - row.dropped;
  return <li className="cp-class">
    <div className="access-heading">
      <strong>{row.name}</strong>
      <span>{row.matched} matched · {row.bytes} B</span>
    </div>
    {row.missing ? <div className="cp-warn">Class map missing</div> : row.rateBps ?
      <div>{row.rateBps} bit/s · {row.burstBytes} B burst</div> : <div className="dim">Unmetered</div>}
    <div aria-hidden="true" className="cp-bar">
      {row.matched > 0 && <>
        <span style={{flex: accepted}} />
        <span style={{flex: row.dropped}} />
      </>}
    </div>
    <div className="access-heading">
      <span>{accepted} accepted</span>
      <span className={row.dropped ? 'cp-warn' : ''}>{row.dropped} dropped</span>
    </div>
    {row.rateBps !== undefined && <p>{row.conform} conform · {row.exceed} exceed · {row.marked} marked</p>}
  </li>;
}

export function ProtectionPanel({device, policy, guard}: {device: string; policy?: ControlPlaneView; guard?: LoginGuardView}) {
  const [baseline, setBaseline] = useState<ControlPlaneView>();
  const changes = baseline && policy && comparePolicy(policy, baseline);
  const rows = changes ?? policy?.classes;
  return <>
    {guard && <section className="access-review" aria-label="Login protection">
      <div className="access-heading">
        <h3>Login protection</h3>
        <strong className={guard.quiet ? 'cp-warn' : ''}>{guard.quiet ? 'Quiet · ' + guard.remaining + ' s left' : 'Watching'}</strong>
      </div>
      <p>{guard.failures} of {guard.attempts} failures in {guard.window} s · {guard.block} s block</p>
      <div>{guard.blocks} quiet periods · {guard.refused} refused</div>
      <p className="dim">{guard.except ? 'During quiet mode, sources permitted by ACL ' + guard.except + ' can still authenticate.' :
        'During quiet mode all new remote logins must wait.'}</p>
    </section>}
    {policy && <section className="access-review" aria-label="Control plane input">
      <div className="access-heading">
        <h3>Control plane input</h3>
        <code>{policy.policy}</code>
      </div>
      {policy.error ? <p className="cp-warn" role="alert">{policy.error}</p> : <>
        <p className="dim">Packets for this router. Forwarded traffic is excluded.</p>
        <div role="group" aria-label="Counter comparison">
          <button className="btn" type="button" onClick={() => setBaseline(changes ? undefined : policy)}>
            {changes ? 'Show totals' : 'Set baseline'}
          </button>
          <button className="btn" type="button" onClick={() => downloadFile('control-plane.json',
            {device, policy, ...(changes && {baseline, changes}), ...(guard && {guard})})}>Export counters</button>
        </div>
        <p className="dim" role="status">{changes ? 'Change since baseline' :
          baseline ? 'Counters changed or reset. Showing totals.' : 'Current totals'}</p>
        <ul className="cp-classes" aria-label="Input policy classes">
          {rows?.map(row => <TrafficClass key={row.name} row={row} />)}
        </ul>
      </>}
    </section>}
  </>;
}

export function ManagementProtection({device}: {device: DeviceSnapshot}) {
  const policy = device.processes.find(p => p.process === 'ipv4')?.state.controlPlane as ControlPlaneView | undefined;
  const guard = device.processes.find(p => p.process === 'vty')?.state.loginGuard as LoginGuardView | undefined;
  return policy || guard ? <ProtectionPanel key={device.id} device={device.name} policy={policy} guard={guard} /> : null;
}
