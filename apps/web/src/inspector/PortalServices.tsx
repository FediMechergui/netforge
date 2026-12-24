import {useState} from 'react';
import type {DeviceSnapshot} from '@netforge/engine';
import {engine} from '../bridge/client';
import {processState,deviceBusyReason,errorText} from '../desktop/shared';
import {useStore} from '../store/store';
import {isReviewing} from '../timeline/timeline-client';
import '../desktop/apps/portal.css';

type PortalState = {
  listening:boolean; identity?:{name:string;issuer:string;status:string};
  users:{user:string;active:boolean}[];connections:{peer:string;user:string}[];
  resources:{page:string;allow:boolean}[];history:{event:string;user?:string;peer:string;resource?:string}[];
};

export function PortalServices({device}:{device:DeviceSnapshot}) {
  const epoch = useStore(s=>s.epoch);
  return <PortalSettings key={device.id+'-'+epoch} device={device}/>;
}

function PortalSettings({device}:{device:DeviceSnapshot}) {
  const portal = processState(device,'http-server')?.portal as PortalState|undefined;
  const reviewing = useStore(s=>isReviewing(s.timeline.review));
  const [name,setName] = useState(portal?.identity?.name ?? '');
  const [issuer,setIssuer] = useState(portal?.identity?.issuer ?? '');
  const [status,setStatus] = useState(portal?.identity?.status ?? 'valid');
  const [user,setUser] = useState(''), [code,setCode] = useState('');
  const [host,setHost] = useState(''), [path,setPath] = useState('/');
  const [access,setAccess] = useState('deny');
  const [account,setAccount] = useState('active');
  const [saving,setSaving] = useState(false),[message,setMessage] = useState('');
  const busy = saving || !!deviceBusyReason(device) || reviewing;
  const save = async (line:string,note:string)=>{
    if (busy || /[\r\n]/.test(line)) return;
    setSaving(true);setMessage('');
    try {
      const result = await engine.configure(device.id,[line]);
      if (!result.ok) throw new Error('Check the portal values and try again.');
      setMessage(note);setCode('');
    } catch(e) {setMessage(errorText(e));}
    finally {setSaving(false);}
  };
  const field = (label:string,value:string,change:(s:string)=>void,secret=false)=>
    <label>{label}<input className="input" autoComplete={secret?'new-password':'off'} type={secret?'password':'text'}
      required value={value} maxLength={48} pattern="[a-zA-Z0-9_.\-]{1,48}" spellCheck={false} onChange={e=>change(e.target.value)}/></label>;
  return <section className="insp-section" aria-label="Remote access service">
    <details>
      <summary className="panel-title">Web VPN portal</summary>
      <div className="vpn-panel">
        <p>Simulated TLS. Use training codes only. Saved work and packets may contain them.</p>
        <div className="vpn-line">
          <strong>{portal?.listening?'Listening on TCP 443':'Stopped'}</strong>
          <button className="btn" disabled={busy || !portal?.identity} onClick={()=>void save('service vpn '+(portal?.listening?'off':'on'),'Service updated.')}>
            {portal?.listening?'Stop portal':'Start portal'}</button>
        </div>
        <details open={!portal?.identity}>
          <summary>Portal identity</summary>
          <form onSubmit={e=>{e.preventDefault();void save('vpn identity '+name+' '+issuer+' '+status,'Identity saved.');}}>
            {field('Portal name',name,setName)}{field('Issuer',issuer,setIssuer)}
            <label>Certificate<select value={status} onChange={e=>setStatus(e.target.value)} className="input">
              <option value="valid">Valid</option><option value="expired">Expired</option><option value="revoked">Revoked</option></select></label>
            <button className="btn" disabled={busy}>Save identity</button>
          </form>
        </details>
        <h4>Accounts</h4>
        {portal?.users.map(u=><div className="vpn-line" key={u.user}>
          <span>{u.user} · {u.active?'Active':'Revoked'}</span>
          <button className="btn" onClick={()=>{setUser(u.user);setCode('');setAccount(u.active?'revoked':'active');}}>Edit {u.user}</button>
        </div>)}
        <form onSubmit={e=>{e.preventDefault();void save('vpn user '+user+' '+code+' '+account,'Account '+user+' '+account+'.');}}>
          {field('Portal user',user,setUser)}{field('Account code',code,setCode,true)}
          <label>Account state<select className="input" value={account} onChange={e=>setAccount(e.target.value)}>
            <option value="active">Active</option><option value="revoked">Revoked</option></select></label>
          <button className="btn" disabled={busy}>Save account</button>
        </form>
        <h4>Page rules</h4>
        {portal?.resources.map(r=><div key={r.page}>{r.page} · {r.allow?'Allow':'Deny'}</div>)}
        <form onSubmit={e=>{e.preventDefault();void save('vpn publish '+host+' '+path+' '+access,'Page rule saved.');}}>
          {field('Private server',host,setHost)}
          <label>Page<input className="input" value={path} maxLength={96} required onChange={e=>setPath(e.target.value)}/></label>
          <label>Access<select className="input" value={access} onChange={e=>setAccess(e.target.value)}>
            <option value="deny">Deny</option><option value="allow">Allow</option></select></label>
          <button className="btn" disabled={busy || !/^\/[a-zA-Z0-9_/-]*$/.test(path)}>Save rule</button>
        </form>
        {message && <p role="status">{message}</p>}
        <h4>Open sessions ({portal?.connections.length ?? 0})</h4>
        {portal?.connections.map((c,i)=><div key={i}>{c.user || 'Signing in'} · {c.peer}</div>)}
        {!!portal?.history.length && <details><summary>Recent decisions</summary>
          <ol>{portal.history.slice().reverse().map((r,i)=><li key={i}>{r.event} · {r.user || r.peer} {r.resource ?? ''}</li>)}</ol>
        </details>}
      </div>
    </details>
  </section>;
}
