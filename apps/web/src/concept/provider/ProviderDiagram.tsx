import {PROVIDER_IP_BYTES, type ProviderHop, type ProviderPath} from '@netforge/engine/pure';

const labels = ['PE-W', 'P1', 'P2', 'PE-E'] as const;
const verbs = {'push':'Push', 'swap':'Swap', 'pop-tunnel':'Pop tunnel', 'deliver':'Pop VPN', 'drop':'Drop'};

function Stack({values, dropped}: {values: readonly number[]; dropped?: boolean}) {
  return <span className="mpls-stack">
    {dropped ? <b className="mpls-bad">DROP</b> : values.length === 0 ? <b>IP</b> :
      values.map((n, i) => <b key={i} data-bottom={i === values.length - 1}
        title={i === values.length - 1 ? 'Bottom of stack · S = 1' : 'Top label · S = 0'}>{n}</b>)}
  </span>;
}

/** Use the actual next hop for each outbound segment. A second lookup at PE-E stays at PE-E. */
function Route({path, current, running}: {path: ProviderPath; current: number; running: boolean}) {
  const row = path.hops[current]!;
  const active = labels.indexOf(row.at);
  const x = (n: number) => 35 + n * 86;
  return <svg viewBox="0 0 328 81" role="img"
    aria-label={path.customer + ' path. ' + row.at + ' · ' + verbs[row.action] + (row.next ? ' to ' + row.next : '')}>
    {[0, 1, 2].map(i => <g key={i}>
      <path d={'M' + (x(i) + 18) + ' 32 h50'} className={i < active ? 'mpls-past' : 'mpls-future'}/>
      {i === active && row.next === labels[i + 1] && <path d={'M' + (x(i) + 18) + ' 32 h50'}
        className="mpls-flow" data-running={running} />}
    </g>)}
    {labels.map((node, i) => <g key={node} transform={'translate(' + x(i) + ' 32)'} data-active={active === i}
      data-visited={i < active} className="mpls-router">
      {i === active && <circle r="23" className="mpls-halo"/>}
      <circle r="17" className="mpls-disc"/>
      <path d="M-10 -6h7l-2 -2m2 2l-2 2M10 6H3l2 -2m-2 2l2 2M3 -3l6 -6m-4 0h4v4M-3 3l-6 6m4 0h-4v-4"
        stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.7" fill="none"/>
      <text y="37" textAnchor="middle">{node}</text>
    </g>)}
  </svg>;
}

export function ProviderDiagram({path, step, playing, name}: {
  path: ProviderPath; step: number; playing: boolean; name: string;
}) {
  const current = Math.min(step, path.hops.length - 1);
  const hop: ProviderHop = path.hops[current]!;
  const stopped = step !== current;
  return <figure className="mpls-path" data-action={hop.action}>
    <figcaption><strong>{name}</strong><span>{hop.at} · {verbs[hop.action]}{stopped ? ' · End' : ''}</span></figcaption>
    <Route path={path} current={current} running={playing && !stopped} />
    <div className="mpls-transition" aria-label="Label stack before and after">
      <Stack values={hop.before} /><span aria-hidden="true">→</span>
      <Stack values={hop.after} dropped={hop.action === 'drop'} />
      <span className="mpls-size">{hop.bytes ? hop.bytes + ' B' : 'No output'}</span>
    </div>
    <div className="mpls-notes">
      <strong>{hop.lookup}</strong>
      <p>{hop.note}</p>
      <small>{path.customer} · {path.destination} · {PROVIDER_IP_BYTES} B IP</small>
    </div>
  </figure>;
}
