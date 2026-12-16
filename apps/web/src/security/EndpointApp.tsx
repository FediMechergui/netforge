import {EndpointPolicyTools} from './EndpointPolicyTools';
import { EndpointLogSearch } from './EndpointLogSearch';
import { ControlReview } from './ControlReview';
import { IncidentDesk } from './IncidentDesk';
import {useCallback,useEffect,useRef,useState} from 'react';
import type {SecurityCommand,SecurityCommandResult} from '@netforge/engine/contracts';
import {formatSimTime} from '@netforge/engine/pure';
import {engine} from '../bridge/client';
import { downloadFile } from '../shared/download-file';
import {useStore} from '../store/store';
import {isReviewing} from '../timeline/timeline-client';
import {DeviceGone,useDeviceById,type DesktopAppProps} from '../desktop/shared';
import {endpointArgument,processDepth,type EndpointDesktopView} from './model';
import './security.css';

type Pane='terminal'|'processes'|'files'|'services'|'activity'|'search'|'desk'|'controls';
const defaultPanes:readonly Pane[]=['terminal','processes','files','services','activity'];
const labels:Record<Pane,string>={terminal:'Terminal',processes:'Processes',files:'Files',services:'Services & protection',activity:'Activity',search:'Log search',desk:'Incident desk',controls:'Control review'};
export function EndpointApp({deviceId}:DesktopAppProps){
  const device=useDeviceById(deviceId),epoch=useStore(s=>s.epoch),reviewing=useStore(s=>isReviewing(s.timeline?.review));
  const [view,setView]=useState<EndpointDesktopView|null>(null),[principal,setPrincipal]=useState<string>(),[pane,setPane]=useState<Pane>('terminal');
  const [line,setLine]=useState(''),[cwd,setCwd]=useState<string>(),[transcript,setTranscript]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false),[consent,setConsent]=useState(false);
  const generation=useRef(0),readVersion=useRef(0),inFlight=useRef(false),terminal=useRef<HTMLPreElement>(null),input=useRef<HTMLInputElement>(null),context=useRef('');
  const refresh=useCallback(async(token:number)=>{
    const version=++readVersion.current;
    const state=await engine.endpointDesktop(deviceId,principal);
    if(generation.current===token&&version===readVersion.current)setView(state??null);
  },[deviceId,principal]);
  useEffect(()=>{
    const token=++generation.current;setView(null);setError('');setBusy(false);inFlight.current=false;setCwd(undefined);setConsent(false);setTranscript('');
    let cancelled=false,polling=false;
    const poll=async()=>{if(cancelled||polling||inFlight.current)return;polling=true;try{await refresh(token);}catch(err){if(!cancelled&&generation.current===token)setError(err instanceof Error?err.message:String(err));}finally{polling=false;}};
    void poll();const timer=setInterval(()=>void poll(),1500);
    return()=>{cancelled=true;clearInterval(timer);generation.current++;};
  },[deviceId,epoch,principal,reviewing,refresh]);
  useEffect(()=>{if(terminal.current)terminal.current.scrollTop=terminal.current.scrollHeight;input.current?.scrollIntoView({block:'nearest',inline:'nearest'});},[transcript]);
  useEffect(()=>{const next=deviceId+':'+epoch;if(context.current!==next){context.current=next;setPrincipal(undefined);setPane('terminal');setLine('');}},[deviceId,epoch]);
  const send=async(request:SecurityCommand):Promise<SecurityCommandResult|undefined>=>{
    if(reviewing||inFlight.current)return undefined;const token=generation.current;readVersion.current++;inFlight.current=true;setBusy(true);setError('');
    try{const result=await engine.securityCommand(request);if(generation.current!==token)return undefined;if(!result.ok)setError(result.reason??result.output??'The action was refused.');await refresh(token);return result;}
    catch(err){if(generation.current===token)setError(err instanceof Error?err.message:String(err));return undefined;}
    finally{if(generation.current===token){inFlight.current=false;setBusy(false);}}
  };
  const run=async(command:string,receive?:(output:string)=>void)=>{
    if(!view||blocked)return;const token=generation.current;
    const request:SecurityCommand=view.range?{kind:'range.start',actor:view.range.actor,family:'endpoint-command',source:view.range.source,target:deviceId,input:{command,...(cwd?{cwd}:{})}}
      :{kind:'endpoint-command',device:deviceId,principal:view.principal,command,...(cwd?{cwd}:{})};
    const result=await send(request);if(!result||generation.current!==token)return;
    const output=result.output??result.reason??(result.action!==undefined?'Action recorded.':'');
    receive?.(output);
    if(result.cwd!==undefined)setCwd(result.cwd);
    setTranscript(previous=>(previous+(previous?'\n':'')+`${view.principal}:${cwd??(view.os==='windows'?'C:/':'/')} $ ${command}\n${output}`).slice(-65536));setLine('');input.current?.focus();
  };
  async function downloadEvidence(path: string) {
    if (!view || reviewing || inFlight.current) return;
    const token = generation.current;
    inFlight.current = true;
    setBusy(true);
    setError('');
    try {
      const content = await engine.downloadEndpointEvidence(deviceId, view.principal, path);
      if (generation.current === token) downloadFile(path.split('/').at(-1)!, content);
    } catch (error) {
      if (generation.current === token) setError(error instanceof Error ? error.message : 'Evidence download failed.');
    } finally {
      if (generation.current === token) { inFlight.current = false; setBusy(false); }
    }
  }
  if(!device)return <DeviceGone/>;
  if(!view)return <div className="desk-app"><p role="status">{error||'Loading the endpoint workspace…'}</p></div>;
  const actor=view.users.find(user=>user.id===view.principal),administrator=actor?.administrator===true;
  const panes: Pane[] = [...defaultPanes];
  if (pane==='search'||pane==='desk'||view.files.some(file=>file.path.endsWith('.jsonl'))) panes.push('search','desk');
  if (pane==='controls'||view.files.some(file=>file.path==='/records/observations.json')) panes.push('controls');
  const blocked=reviewing||busy||!view.powered||!!view.range&&(!view.range.view.scopeAccepted||view.range.view.paused||view.at>=view.range.view.startedAt+view.range.view.duration);
  const prompt=view.os==='windows'?`${cwd??'C:/'}>`:`${view.principal}@${view.hostname}:${cwd??'/'}$`;
  return <div className="desk-app security-endpoint">
    <header className="security-heading"><div><strong>{view.hostname}</strong><span>{view.os==='windows'?'Windows':'Linux'} · simulated endpoint</span></div><span className={view.powered?'security-powered':'security-off'}>{view.powered?'Powered on':'Powered off'}</span></header>
    {view.range?<section className="security-scope" aria-label="Exercise scope"><strong>{view.range.view.title}</strong><p>{view.range.purpose}</p><p>Assigned role: {view.range.view.role} · Account: {view.principal} · Elapsed: {formatSimTime(Math.max(0,view.at-view.range.view.startedAt))} / {formatSimTime(view.range.view.duration)}</p>
      <p>Permitted targets: {view.range.view.targets.map(target=>target.label).join(', ')}.</p>
      {!view.range.view.scopeAccepted&&<><label><input type="checkbox" checked={consent} onChange={event=>setConsent(event.target.checked)} disabled={busy||reviewing}/> I understand the exercise scope and will use only these simulated targets.</label><button type="button" className="btn" disabled={!consent||busy||reviewing} onClick={()=>void send({kind:'range.accept',actor:view.range!.actor,version:view.range!.scopeVersion,confirmation:true})}>Accept exercise scope</button></>}
      {view.range.view.paused&&<p role="status">The instructor has frozen this range.</p>}
    </section>:<label className="desk-field">Simulated account<select aria-label="Simulated account" value={view.principal} disabled={busy||reviewing} onChange={event=>setPrincipal(event.target.value)}>{view.users.filter(user=>!user.disabled).map(user=><option value={user.id} key={user.id}>{user.name}{user.administrator?' · administrator':''}</option>)}</select></label>}
    {reviewing&&<p className="desk-note">Reviewing saved history. Return to now to make changes.</p>}
    {error&&<p role="alert" className="security-error">{error}</p>}
    <div className="security-tabs" role="tablist" aria-label="Endpoint tools" onKeyDown={event=>{if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;event.preventDefault();const at=panes.indexOf(pane),index=event.key==='Home'?0:event.key==='End'?panes.length-1:(at+(event.key==='ArrowRight'?1:-1)+panes.length)%panes.length;setPane(panes[index]!);(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')[index])?.focus();}}>{panes.map(item=><button type="button" key={item} id={`endpoint-tab-${deviceId}-${item}`} role="tab" aria-selected={pane===item} aria-controls={`endpoint-pane-${deviceId}`} tabIndex={pane===item?0:-1} onClick={()=>setPane(item)}>{labels[item]}</button>)}</div>
    <section role="tabpanel" id={`endpoint-pane-${deviceId}`} aria-labelledby={`endpoint-tab-${deviceId}-${pane}`} className="security-pane">
      {pane==='search'&&<EndpointLogSearch key={view.principal} files={view.files} disabled={blocked} run={run}/>}
      {pane==='controls'&&<ControlReview key={view.principal} disabled={blocked} run={run}/>}
      {pane==='desk'&&<IncidentDesk key={view.principal} files={view.files} disabled={blocked} run={run}/>}
      {pane==='terminal'&&<><p className="desk-note">Type <code>help</code> for this endpoint’s supported commands. File and process actions use the selected account’s permissions.</p><pre ref={terminal} className="security-terminal" role="log" aria-label="Endpoint terminal output" aria-live="polite">{transcript||'Ready. No commands have been run in this window.'}</pre><form className="security-command" onSubmit={event=>{event.preventDefault();void run(line);}}><label htmlFor={`endpoint-command-${deviceId}`}>{prompt}</label><input ref={input} id={`endpoint-command-${deviceId}`} aria-label="Endpoint command" value={line} onChange={event=>setLine(event.target.value)} maxLength={4096} disabled={blocked} autoComplete="off" spellCheck={false}/><button className="btn" disabled={blocked||!line.trim()}>Run</button></form></>}
      {pane==='processes'&&<><div className="security-table"><table className="desk-table"><thead><tr><th>PID / parent</th><th>Executable / account</th><th>State</th><th>Action</th></tr></thead><tbody>{view.processes.map(process=><tr key={process.pid}><td>{process.pid} / {process.parent??'—'}</td><td style={{paddingInlineStart:8+processDepth(process,view.processes)*12}}><code>{process.executable}</code><small>{process.user}{process.service?' · '+process.service:''}</small></td><td>{process.state}</td><td><button className="btn btn-small" disabled={blocked||process.state!=='running'||!administrator&&process.user!==view.principal} onClick={()=>void run(`kill ${process.pid}`)}>Stop</button></td></tr>)}</tbody></table></div><h3>Simulated sockets</h3><div className="security-table"><table className="desk-table"><thead><tr><th>Process</th><th>Local / remote</th><th>Protocol / state</th></tr></thead><tbody>{view.sockets.map(socket=><tr key={socket.id}><td>{socket.pid}</td><td>{socket.localPort} → {socket.remote?`${socket.remote.address}:${socket.remote.port}`:'listener'}</td><td>{socket.protocol} · {socket.state}</td></tr>)}</tbody></table></div>{!view.sockets.length&&<p>No sockets.</p>}</>}
      {pane==='files'&&<><p className="desk-note">File contents are read through the terminal and checked against the account’s permissions. Quarantine preserves the original file.</p><div className="security-table"><table className="desk-table"><thead><tr><th>Path</th><th>Owner / mode</th><th>State</th><th>Action</th></tr></thead><tbody>{view.files.map(file=><tr key={file.path}><td><code>{file.path}</code></td><td>{file.owner} · {file.mode.toString(8).padStart(3,'0')}</td><td>{file.quarantined?'Quarantined':file.kind}</td><td>{file.kind==='file'&&<><button className="btn btn-small" disabled={blocked||file.quarantined} onClick={()=>{setPane('terminal');void run(`cat ${endpointArgument(file.path)}`);}}>Read</button>{file.path.endsWith('.evidence.json')&&<button className="btn btn-small" disabled={blocked||file.quarantined} onClick={()=>void downloadEvidence(file.path)}>Download evidence</button>}<button className="btn btn-small" disabled={blocked||!administrator} onClick={()=>void run(`${file.quarantined?'release':'quarantine'} ${endpointArgument(file.path)}`)}>{file.quarantined?'Release':'Quarantine'}</button></>}</td></tr>)}</tbody></table></div></>}
      {pane==='services'&&<><div className="security-table"><table className="desk-table"><thead><tr><th>Service / executable</th><th>Listener</th><th>State</th><th>Controls</th></tr></thead><tbody>{view.services.map(service=>{const running=view.processes.some(process=>process.service===service.id&&process.state==='running');return <tr key={service.id}><td>{service.id}<small><code>{service.executable}</code></small></td><td>{service.listen?`${service.listen.protocol}/${service.listen.port}`:'—'}</td><td>{running?'Running':'Stopped'}</td><td><button className="btn btn-small" disabled={blocked||!administrator} onClick={()=>void run(`systemctl ${running?'stop':'start'} ${endpointArgument(service.id)}`)}>{running?'Stop':'Start'}</button><button className="btn btn-small" disabled={blocked||!administrator} onClick={()=>void run(`systemctl restart ${endpointArgument(service.id)}`)}>Restart</button></td></tr>;})}</tbody></table></div><dl className="security-policy"><dt>Access models</dt><dd>{view.policy.accessModels.join(', ').toUpperCase()}</dd><dt>Application allowlist</dt><dd>{view.policy.applicationAllowlist.enabled?view.policy.applicationAllowlist.paths.join(', ')||'Enabled; no executables allowed':'Disabled'}</dd><dt>Host firewall</dt><dd>{view.policy.firewall.enabled?`Enabled · inbound ${view.policy.firewall.defaultIn}, outbound ${view.policy.firewall.defaultOut} · ${view.policy.firewall.rules.length} rules`:'Disabled'}</dd><dt>Endpoint protection</dt><dd>{view.policy.protection.enabled?'Enabled':'Disabled'}</dd></dl><EndpointPolicyTools policy={view.policy} disabled={blocked||!administrator} run={run}/><button className="btn" disabled={blocked||!administrator||!view.policy.protection.enabled} onClick={()=>void run('scan')}>Scan authored indicators</button><h3>Pending scheduled work</h3>{view.pendingJobs.length?<ul>{view.pendingJobs.map(job=><li key={job.id}>{job.id}: {job.remaining} remaining, next at {formatSimTime(job.nextAt)}</li>)}</ul>:<p>No pending jobs.</p>}</>}
      {pane==='activity'&&<>{view.droppedEvents>0&&<p className="desk-note">{view.droppedEvents} older events are outside this retained view.</p>}<ol className="security-events">{view.events.map(event=><li key={event.sequence}><time>{formatSimTime(event.at)}</time><div><strong>{event.action}</strong> · {event.outcome}<p>{event.actor} → {event.target}</p><p>{event.reason}</p></div></li>)}</ol>{view.range&&<><h3>Range actions</h3><ol className="security-events">{view.range.view.actions.map(action=><li key={action.id}><time>{formatSimTime(action.startedAt)}</time><div><strong>{action.family}</strong> · {action.status}<p>{action.reason}</p>{action.status==='running'&&<button className="btn" disabled={busy||reviewing} onClick={()=>void send({kind:'range.cancel',actor:view.range!.actor,action:action.id})}>Cancel action</button>}</div></li>)}</ol>{view.range.view.droppedEvidence>0&&<p>{view.range.view.droppedEvidence} older range evidence records exceeded retention.</p>}</>}</>}
    </section>
  </div>;
}
