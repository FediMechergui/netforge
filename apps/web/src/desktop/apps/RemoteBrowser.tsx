import {useState} from 'react';
import type {DeviceSnapshot} from '@netforge/engine';
import {engine} from '../../bridge/client';
import {isReviewing} from '../../timeline/timeline-client';
import {useStore} from '../../store/store';
import {deviceBusyReason,errorText,processState} from '../shared';
import './portal.css';

type RemoteState = {
  state:string; user?:string; gateway?:string; reason?:string; busy:boolean;
  trust?:{name:string;issuer:string};
  routes:{host:string;route:'tunnel'|'direct'}[];
  history:{message:string;ok:boolean;text?:string;route?:string;token:string}[];
};

export function RemoteBrowser({device}:{device:DeviceSnapshot}) {
  const epoch = useStore(s=>s.epoch);
  return <RemotePanel key={device.id+'-'+epoch} device={device}/>;
}

function RemotePanel({device}:{device:DeviceSnapshot}) {
  const state = processState(device,'http-client')?.vpn as RemoteState|undefined;
  const [gateway,setGateway] = useState(state?.gateway ?? '');
  const [user,setUser] = useState(state?.user ?? '');
  const [code,setCode] = useState('');
  const [host,setHost] = useState(state?.routes[0]?.host ?? '');
  const [path,setPath] = useState('/');
  const [name,setName] = useState(state?.trust?.name ?? '');
  const [issuer,setIssuer] = useState(state?.trust?.issuer ?? '');
  const [routeHost,setRouteHost] = useState('');
  const [mode,setMode] = useState('tunnel');
  const [pending,setPending] = useState(false);
  const [note,setNote] = useState('');
  const [error,setError] = useState('');
  const reviewing = useStore(s=>isReviewing(s.timeline.review));
  const blocked = reviewing ? 'Return to now before changing the session.' : deviceBusyReason(device);
  const busy = !!blocked || pending || !!state?.busy;
  const online = state?.state === 'connected';
  const routes = state?.routes ?? [];
  const selected = routes.find(r=>r.host===host);
  const last = state?.history.at(-1);
  const reply = !online && last?.route === 'tunnel' && last.ok ? undefined : last;
  const submit = async (op:'connect'|'disconnect'|'get'|'trust'|'route') => {
    if (busy) return;
    setPending(true); setError(''); setNote('');
    try {
      if (op === 'trust' || op === 'route') {
        const line = op === 'trust' ? 'vpn trust '+name+' '+issuer : 'vpn route '+routeHost+' '+mode;
        const r = await engine.configure(device.id,[line]);
        if (!r.ok) throw new Error('Check the profile fields and try again.');
        if (op === 'route') { setHost(routeHost); setRouteHost(''); }
        setNote(op === 'trust' ? 'Trusted identity saved.' : 'Route saved.');
      } else {
        if (op === 'connect') {
          await engine.hostRequest(device.id,{app:'vpn.command',op,gateway,user,code});
          setCode('');
        } else if (op === 'get') await engine.hostRequest(device.id,{app:'vpn.command',op,host,path});
        else await engine.hostRequest(device.id,{app:'vpn.command',op});
      }
    } catch (e) { setError(errorText(e)); }
    finally { setPending(false); }
  };
  const text = (label:string,value:string,change:(s:string)=>void,kind:'name'|'code'|'address'|'path'='name') =>
    <label>{label}<input className="input desk-mono" type={kind==='code'?'password':'text'}
      autoComplete={kind==='code'?'new-password':'off'} spellCheck={false} value={value}
      required maxLength={kind==='path'?96:48} onChange={e=>change(e.target.value)}
      pattern={kind==='address'?'[0-9.]{7,15}':kind==='path'?undefined:'[A-Za-z0-9_.\\-]{1,48}'}/></label>;

  return <section className="vpn-panel" aria-label="Web VPN client">
    <div className="vpn-line"><strong>Web VPN</strong><span data-online={online}>{online ? 'Connected' : state?.busy ? 'Working…' : 'Offline'}</span></div>
    <p className="desk-sub">Simulated TLS for this window. Use disposable lab codes. Saved work and packets can show them.</p>
    {blocked && <p className="desk-note">{blocked}</p>}
    {online ? <div className="vpn-line"><span>{state?.user} via {state?.gateway}</span>
      <button className="btn" type="button" disabled={busy} onClick={()=>void submit('disconnect')}>Disconnect</button></div>
      : <form onSubmit={e=>{e.preventDefault(); void submit('connect');}}>
        {text('Portal address',gateway,setGateway,'address')}{text('Training account',user,setUser)}
        {text('Training code',code,setCode,'code')}
        <button className="btn btn-primary" disabled={busy || !state?.trust}>Connect</button>
      </form>}
    <details open={!state?.trust || !routes.length}>
      <summary>Trust and route settings</summary>
      <p>Changing trust ends the current connection.</p>
      <form onSubmit={e=>{e.preventDefault(); void submit('trust');}}>
        {text('Trusted name',name,setName)}{text('Trusted issuer',issuer,setIssuer)}
        <button className="btn" disabled={busy}>Save trust</button>
      </form>
      <form onSubmit={e=>{e.preventDefault(); void submit('route');}}>
        {text('Website address',routeHost,setRouteHost,'address')}
        <label>Route<select className="input" value={mode} onChange={e=>setMode(e.target.value)}>
          <option value="tunnel">VPN</option><option value="direct">Direct</option></select></label>
        <button className="btn" disabled={busy}>Save route</button>
      </form>
    </details>
    {note && <p role="status">{note}</p>}
    {!!routes.length && <>
      <h3 className="desk-heading">Page route</h3>
      <div className="vpn-line" role="group" aria-label="Website routes">{routes.map(r=>
        <button key={r.host} className="btn" aria-pressed={r.host===host} onClick={()=>setHost(r.host)}>
          {r.host} · {r.route==='direct'?'Direct':'VPN'}</button>)}</div>
      {selected && <ol className="vpn-path" aria-label="Selected path">
        <li>This device</li>{selected.route==='tunnel' && <li>{online ? state?.gateway : 'VPN closed'}</li>}
        <li>{selected.host}</li>
      </ol>}
      <form onSubmit={e=>{e.preventDefault(); void submit('get');}}>
        {text('Page path',path,setPath,'path')}
        <button className="btn btn-primary" disabled={busy || !selected || !/^\/[a-zA-Z0-9_/-]*$/.test(path)}>Open page</button>
      </form>
    </>}
    <div role="status" className="vpn-outcome">
      {state?.busy ? 'Run to idle to finish the request.' : <>
        {state?.reason && state.reason!==reply?.message && <p>{state.reason}</p>}
        {reply && <><strong>{reply.message}</strong>{reply.text && <pre>{reply.text}</pre>}</>}
      </>}
    </div>
    {error && <p className="desk-error" role="alert">{error}</p>}
  </section>;
}
