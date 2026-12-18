import type {OverlayStep, OverlayTrace} from '@netforge/engine/pure';

const points = {ingress:[65,116], directory:[240,34], core:[240,116], egress:[415,116]} as const;
type Node = keyof typeof points;

function Station({id, label, active, failed}: {id: Node; label: string; active: boolean; failed: boolean}) {
  const [x,y] = points[id];
  return <g transform={'translate(' + x + ' ' + y + ')'} className="ovl-node" data-active={active} data-failed={failed}>
    {active && <circle r="28" fill="currentColor" opacity=".14" />}
    <circle r="20" className="ovl-disc" stroke="currentColor" strokeWidth="1.5" />
    <g strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" fill="none" className="ovl-icon">
      {failed ? <path d="M-6-6 6 6M-6 6 6-6"/> : id === 'directory'
        ? <><rect x="-10" y="-9" width="20" height="18" rx="2"/><path d="M-10-3H10M-4-3V9M0 2H6M0 6H4"/></>
        : id === 'core' ? <path d="M-11 0H11M0-11V11M-7-4-11 0-7 4M7-4 11 0 7 4M-4-7 0-11 4-7M-4 7 0 11 4 7"/>
        : <path d="M-10-5H9L5-9M9-5 5-1M10 5H-9L-5 1M-9 5-5 9"/>}
    </g>
    <text textAnchor="middle" y="40">{label}</text>
  </g>;
}

export function OverlayDiagram({trace, step, playing}: {trace:OverlayTrace; step:OverlayStep; playing:boolean}) {
  const [x1,y1] = points[step.from], [x2,y2] = points[step.to];
  const lost = step.value === 'DROP' || step.value === 'NONE';
  const packet = step.packet;
  const route = trace.nodes[step.from] + (step.from === step.to ? '' : ' → ' + trace.nodes[step.to]);
  const registration = trace.steps.some(s => s.action === 'register');
  return <figure className="ovl-figure" data-plane={step.plane} data-loss={lost}>
    <div className="ovl-diagram">
      <svg viewBox="0 0 480 174" role="img" aria-label={step.plane + ' · ' + route + ' · ' + step.title}>
        <path className="ovl-wire" d="M65 116H415" />
        <path className="ovl-wire" strokeDasharray="4 5" d={registration ? 'M65 116 240 34 415 116' : 'M65 116 240 34'} />
        {step.from !== step.to && <g key={step.action} className="ovl-flow" data-running={playing}>
          <line x1={x1} y1={y1} x2={x2} y2={y2} strokeWidth="2.6" stroke="currentColor" strokeDasharray="7 6"/>
          <g transform={'translate(' + (x1+x2)/2 + ' ' + (y1+y2)/2 + ') rotate(' + Math.atan2(y2-y1,x2-x1)*180/Math.PI + ')'}>
            <path d="M-4-6 5 0-4 6Z" fill="currentColor"/>
          </g>
        </g>}
        {(Object.keys(points) as Node[]).map(id => <Station key={id} id={id} label={trace.nodes[id]}
          active={step.from === id || step.to === id} failed={lost && step.to === id}/>)}
      </svg>
      <dl aria-label="Packet fields">
        <div><dt>Inner IP</dt><dd>{trace.destination}</dd></div>
        {packet ? <>
          <div><dt>Outer IP</dt><dd>{packet.to}</dd></div>
          <div><dt>{packet.tunnel} UDP</dt><dd>{packet.udp}</dd></div>
          {packet.vni !== undefined && <div><dt>VNI</dt><dd>{packet.vni}</dd></div>}
          {packet.sgt !== undefined && <div><dt>Source SGT</dt><dd>{packet.sgt}</dd></div>}
        </> : <div><dt>Tunnel</dt><dd>{step.plane === 'Control' ? 'Pending' : 'Removed'}</dd></div>}
      </dl>
    </div>
    <figcaption aria-live="polite">
      <div><span>{step.plane}</span><strong>{step.title}</strong><b>{step.field} · {step.value}</b></div>
      <p>{step.detail}</p>
    </figcaption>
  </figure>;
}
