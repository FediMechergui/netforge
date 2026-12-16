import { useMemo, useState } from 'react';
import type { DeviceSnapshot, MonitorSnapshot, PacketTuple, PolicyBinding, SimTime } from '@netforge/engine';
import { evaluatePath, hopStatus, isIpv4, readMonitors, readPolicies, type PathDecision } from '@netforge/engine/pure';
import { parseConfigText } from '@netforge/engine/web';
import { aclSnapshotContext } from './acl-context';
import { useTickNow } from './TablesView';
import './path-control.css';

function Decision({ decision }: { decision: PathDecision }) {
  return (
    <div className="pc-trail">
      <strong>{decision.nextHop ? decision.nextHop + ' via ' + decision.iface : 'Normal routing (' + decision.reason + ')'}</strong>
      <ol>
        {decision.trail.map(step => (
          <li key={step.sequence} data-match={step.matched}>
            <b>Sequence {step.sequence}</b> · {step.action} · {step.matched ? 'matched' : 'skipped'}
            {step.lists.map(list => <div key={list.name}>ACL {list.name} {list.result}{list.entry !== undefined && ' at ' + list.entry}</div>)}
            {step.choices.map(hop => <div key={hop.order}>{hop.address}{hop.track && ' · track ' + hop.track} · {hop.status}</div>)}
          </li>
        ))}
      </ol>
    </div>
  );
}

function Tester({ device, binding, now, monitors }: {
  device: DeviceSnapshot; binding: PolicyBinding; now: SimTime; monitors: MonitorSnapshot | undefined;
}) {
  const [src, setSrc] = useState(binding.packet?.src ?? '');
  const [dst, setDst] = useState(binding.packet?.dst ?? '');
  const [protocol, setProtocol] = useState('icmp');
  const [sourcePort, setSourcePort] = useState('49152');
  const [destPort, setDestPort] = useState('443');
  const config = useMemo(() => parseConfigText(device.runningConfig), [device.runningConfig]);
  const policies = useMemo(() => readPolicies(config), [config]);
  const interfaces = useMemo(() => readMonitors(config.root).interfaces, [config]);
  const ports = new Map(device.ports.map(p => [p.id, p]));
  const track = (id: number) => {
    const port = interfaces.get(id);
    return port ? ports.get(port)?.operUp === true : monitors?.tracks[id]?.status === 'Up';
  };
  const portOk = (s: string) => /^\d{1,5}$/.test(s) && Number(s) <= 65535;
  const valid = isIpv4(src) && isIpv4(dst) && (protocol === 'icmp' || (portOk(sourcePort) && portOk(destPort)));
  const packet: PacketTuple = protocol === 'icmp' ? { src, dst, family: 4, proto: 1, icmpType: 8, icmpCode: 0 }
    : { src, dst, family: 4, proto: protocol === 'tcp' ? 6 : 17, srcPort: Number(sourcePort), dstPort: Number(destPort) };
  const decision = valid ? evaluatePath(policies, binding.name, packet, aclSnapshotContext(device, now).clock,
    hop => hopStatus(ports, hop, track)) : undefined;
  return (
    <div className="pc-binding">
      <div className="pc-head"><strong>{binding.name}</strong><span>{binding.port}</span></div>
      <div className="dim">{binding.steered} policy · {binding.fallback} ordinary</div>
      {binding.last && binding.packet && (
        <details><summary>Last packet · {binding.packet.src} → {binding.packet.dst}</summary>
          <Decision decision={binding.last} />
        </details>
      )}
      <details>
        <summary>Test a packet</summary>
        <p>Preview this input policy with the current tracking states. No traffic is sent.</p>
        <div className="pc-fields">
          <label>Source IPv4<input spellCheck={false} value={src} onChange={e => setSrc(e.target.value)} /></label>
          <label>Destination IPv4<input spellCheck={false} value={dst} onChange={e => setDst(e.target.value)} /></label>
          <label>Protocol<select value={protocol} onChange={e => setProtocol(e.target.value)}>
            <option value="icmp">ICMP echo</option><option value="tcp">TCP</option><option value="udp">UDP</option>
          </select></label>
          {protocol !== 'icmp' && <>
            <label>Source port<input inputMode="numeric" value={sourcePort} onChange={e => setSourcePort(e.target.value)} /></label>
            <label>Destination port<input inputMode="numeric" value={destPort} onChange={e => setDestPort(e.target.value)} /></label>
          </>}
        </div>
        <div aria-live="polite">
          {decision ? <Decision decision={decision} /> : <p>Enter two IPv4 addresses{protocol !== 'icmp' ? ' and valid port numbers' : ''}.</p>}
        </div>
      </details>
    </div>
  );
}

export function PathControlDetails({ device, monitors, bindings, now }: {
  device: DeviceSnapshot; monitors: MonitorSnapshot | undefined; bindings: PolicyBinding[]; now: SimTime;
}) {
  return (
    <section className="insp-section path-control" aria-label="Path control">
      <div className="panel-title">Path control</div>
      {Object.values(monitors?.operations ?? {}).map(op => (
        <div className="pc-sample" key={op.id}>
          <div className="pc-head"><strong>IP SLA {op.id}</strong><span>{op.status} · {op.result}</span></div>
          <div className="mono">{op.sourcePort ?? op.source ?? 'Auto'} → {op.target ?? 'Unset'}</div>
          <div>{op.successes} {op.successes === 1 ? 'reply' : 'replies'} · {op.failures} failed{op.rttMs !== undefined && ' · ' + op.rttMs + ' ms'}</div>
          <div className="dim">Every {op.frequency} s · timeout {op.timeout} ms · threshold {op.threshold} ms</div>
        </div>
      ))}
      {Object.values(monitors?.tracks ?? {}).map(t => (
        <div className="pc-sample" key={t.id}>
          <div className="pc-head"><strong>Track {t.id} · {t.status}</strong><span>IP SLA {t.operation} · {t.mode}</span></div>
          <div className="dim">Delay down {t.down} s · up {t.up} s · {t.changes} {t.changes === 1 ? 'change' : 'changes'}</div>
          {t.pending && t.due !== undefined && <div className="pc-pending">Pending {t.pending} in {Math.max(0, Math.ceil((t.due - now) / 1e9))} s</div>}
        </div>
      ))}
      {bindings.map(b => <Tester key={b.port + '/' + b.name} device={device} binding={b} now={now} monitors={monitors} />)}
    </section>
  );
}

export function PathControl({ device }: { device: DeviceSnapshot }) {
  const state = device.processes.find(p => p.process === 'ipv4')?.state;
  const monitors = state?.ipSla as MonitorSnapshot | undefined;
  const bindings = state?.policies as PolicyBinding[] | undefined;
  const now = useTickNow(500, !!monitors || !!bindings);
  return monitors || bindings ? <PathControlDetails device={device} monitors={monitors} bindings={bindings ?? []} now={now} /> : null;
}
