import { availabilityFrame, type AvailabilityExercise } from '@netforge/engine/pure';

function Endpoint({ x, client = false }: { x: number; client?: boolean }) {
  return <g transform={`translate(${x},60)`}>
    <g stroke="currentColor" strokeWidth="1.65" fill="var(--panel)" strokeLinejoin="round">
      {client ? <>
        <rect x="-14" y="-10" width="28" height="17" rx="2" />
        <path d="M0 7v5m-8 0h16" />
      </> : <>
        {[-10, 2].map(y => <g key={y}>
          <rect x="-13" y={y} width="26" height="9" rx="2" />
          <path d={`M-9 ${y+4.5}h3m3 0h2`} />
        </g>)}
      </>}
    </g>
    <text y="29">{client ? 'Client' : 'Service'}</text>
  </g>;
}

function Node({ x, y, label, state }: { x: number; y: number; label: string; state: string }) {
  const unavailable = ['Offline', 'Isolated', 'Expired', 'Help ended', 'Table empty', 'Stale path'].includes(state);
  return <g transform={`translate(${x},${y})`}>
    <rect x="-48" y="-20" width="96" height="40" rx="5" fill="var(--panel-2)"
      stroke={unavailable ? 'var(--err)' : 'var(--border-strong)'} strokeWidth="1.5" />
    <text y="-4" fontWeight="600">{label}</text>
    <text y="11" fill={unavailable ? 'var(--ha-alert)' : 'var(--accent)'}>{state}</text>
  </g>;
}

export function AvailabilityDiagram({ study, second, alternative }: {
  study: AvailabilityExercise; second: number; alternative: boolean;
}) {
  const f = availabilityFrame(study.id, alternative, second);
  const label = alternative ? study.alternative : study.baseline;
  const chassis = study.id === 'stack' || study.id === 'split';
  const dual = study.id !== 'stack' || alternative;
  const broken = f.path === 'lost' || f.path === 'unsafe';
  const verdict = f.path === 'lost' ? 'Interrupted' : f.path === 'unsafe' ? 'Unsafe' : 'Delivered';
  const top = 'M43 60H57L88 24H252L283 60H297';
  const bottom = 'M43 60H57L88 96H252L283 60H297';
  const straight = 'M43 60H297';
  const selected = !chassis ? straight : f.path === 'b' ? bottom : top;
  const title = [label, second + ' s', verdict, f.left, f.right, f.detail].join('. ');
  return <figure className="ha-figure" data-path={f.path}>
    <figcaption><strong>{label}</strong><span>{verdict}</span></figcaption>
    <svg role="img" aria-label={title} viewBox="0 0 340 120" fill="currentColor" textAnchor="middle">
      <g fill="none" stroke="var(--border-strong)" strokeWidth="2.5" strokeLinejoin="round">
        <path d={chassis ? top : straight} />
        {chassis && <>
          <path d={dual ? bottom : 'M217 96H252L283 60H297'} />
          <path d="M170 44V76" strokeDasharray={f.interconnect === 'down' ? '3 4' : undefined} />
        </>}
        {broken ? <path d={selected + (f.path === 'unsafe' ? bottom : '')} stroke="var(--ha-alert)" strokeDasharray="4 5" />
          : <><path d={selected} stroke="var(--ok)" />
            <path className="ha-packet" d={selected} stroke="var(--ha-good)" strokeWidth="4" strokeDasharray="7 30" /></>}
      </g>
      <Endpoint x={28} client /><Endpoint x={312} />
      {chassis ? <>
        <Node x={170} y={24} label="Member A" state={f.left} />
        <Node x={170} y={96} label="Member B" state={f.right} />
        {f.interconnect === 'down' && <path d="M165 55l10 10m-10 0l10-10" stroke="var(--ha-alert)" strokeWidth="2.5" />}
      </> : <>
        <Node x={111} y={60} label="Router" state={f.left} />
        <Node x={229} y={60} label="Neighbor" state={f.right} />
        <text x="170" y="102" fill="var(--text-dim)">
          {f.remaining === undefined ? 'OSPF adjacency' : f.remaining === 0 ? 'Assistance ended' : f.remaining + ' s of grace left'}
        </text>
      </>}
    </svg>
    <p>{f.detail}</p>
  </figure>;
}
