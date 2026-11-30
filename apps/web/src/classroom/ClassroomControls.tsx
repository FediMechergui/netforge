import { useEffect,useState } from 'react';
import type { Topology } from '@netforge/engine';
import { engine } from '../bridge/client';
import { schoolPath,schoolRequest,requestKey,type Page } from './client';
import { assessmentMessage,type Assignment } from './assessment-types';

interface Target {workspaceId:string;status:'queued'|'leased'|'complete'|'failed';result?:{message?:string;code?:string}|null}
interface Action {id:string;kind:string;reason:string;created_at:string;targets:Target[]}
interface Spotlight {workspace_id:string;title:string;instructor:string;expires_at:string}
export function ClassroomControls({school,assignment,workspaces,onChanged}:{school:string;assignment:Assignment;workspaces:{id:string;display_name:string;lab_revision_id:string}[];onChanged:()=>Promise<void>}){
  const [kind,setKind]=useState('message'),[all,setAll]=useState(true),[selected,setSelected]=useState<string[]>([]),[reason,setReason]=useState(''),[message,setMessage]=useState(''),[seconds,setSeconds]=useState(90),[delay,setDelay]=useState(0);
  const [fault,setFault]=useState('{"id":"class-exercise","kind":"power-loss","target":{"device":"d_1"},"hiddenFromStudent":true}'),[topology,setTopology]=useState<Topology>();
  const [current,setCurrent]=useState<Action>(),[history,setHistory]=useState<Action[]>([]),[next,setNext]=useState<string|null>(null),[spotlight,setSpotlight]=useState<Spotlight|null>(null),[spotlightId,setSpotlightId]=useState('');
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
  const path=(tail:string)=>schoolPath(school,tail),actions=path(`/assignments/${assignment.id}/classroom-actions`),spotlightPath=path(`/classes/${assignment.class_id}/spotlight`);
  async function work(action:()=>Promise<void>){setBusy(true);setError('');setNotice('');try{await action();}catch(e){setError(assessmentMessage(e));}finally{setBusy(false);}}
  async function load(after?:string){const page=await schoolRequest<Page<Action>>(actions+'?limit=30'+(after?'&after='+after:''));setHistory(old=>after?[...old,...page.items]:page.items);setNext(page.next);}
  useEffect(()=>{const abort=new AbortController();void Promise.all([schoolRequest<Page<Action>>(actions+'?limit=30',{signal:abort.signal}),schoolRequest<{spotlight:Spotlight|null}>(spotlightPath,{signal:abort.signal})]).then(([page,value])=>{if(abort.signal.aborted)return;setHistory(page.items);setNext(page.next);setSpotlight(value.spotlight);}).catch(e=>{if(!abort.signal.aborted)setError(assessmentMessage(e));});return()=>abort.abort();},[school,assignment.id]);
  const waiting=current?.targets.some(target=>target.status==='queued'||target.status==='leased');
  useEffect(()=>{if(!waiting||!current)return;let live=true;const timer=setInterval(()=>void schoolRequest<Action>(actions+'/'+current.id).then(value=>{if(live)setCurrent(value);}).catch(e=>{if(live)setError(assessmentMessage(e));}),1500);return()=>{live=false;clearInterval(timer);};},[current?.id,waiting]);
  async function send(){
    const action=kind==='resume'?'freeze':kind,body:Record<string,unknown>={kind:action,reason,...(!all?{targets:selected}:{})};
    if(action==='message')body.text=message;
    if(action==='freeze')body.frozen=kind==='freeze';
    if(action==='step')body.seconds=seconds;
    if(action==='fault'){body.delay=delay;body.fault=JSON.parse(fault);}
    if(action==='topology'){if(!topology)throw new Error('Capture the simulator topology first.');body.topology=topology;}
    const accepted=await schoolRequest<{id:string}>(actions,{method:'POST',body,key:requestKey()});setCurrent(await schoolRequest<Action>(actions+'/'+accepted.id));await load();await onChanged();setNotice('Classroom action recorded. Each workspace reports its own delivery result.');
  }
  function delivery(action:Action){return <div className="classroom-delivery"><h5>{action.kind} · {new Date(action.created_at).toLocaleString()}</h5><p>{action.reason}</p><ul>{action.targets?.map(target=><li key={target.workspaceId}><strong>{workspaces.find(w=>w.id===target.workspaceId)?.display_name??target.workspaceId.slice(0,8)}</strong><span>{target.status==='leased'?'Applying':target.status==='complete'?'Applied':target.status==='failed'?'Refused': 'Queued'}{target.result?.message?' · '+target.result.message:''}</span></li>)}</ul></div>;}
  return <details className="classroom-controls"><summary>Classroom direction and spotlight</summary>{error&&<p role="alert" className="school-error">{error}</p>}{notice&&<p role="status" className="school-notice">{notice}</p>}
    <form className="school-form" onSubmit={e=>{e.preventDefault();void work(send);}}><label>Class action<select aria-label="Class action" value={kind} onChange={e=>setKind(e.target.value)}><option value="message">Send instructions</option><option value="freeze">Freeze workspaces</option><option value="resume">Resume workspaces</option><option value="step">Advance shared simulations</option><option value="fault">Inject a fault</option><option value="topology">Send a topology</option></select></label>
      <label>Reason<input aria-label="Class action reason" required maxLength={2000} value={reason} onChange={e=>setReason(e.target.value)}/></label>
      <label className="school-checkbox"><input type="checkbox" checked={all} onChange={e=>setAll(e.target.checked)}/>All active workspaces for this assignment revision</label>
      {!all&&<fieldset><legend>Selected workspaces</legend>{workspaces.filter(w=>w.lab_revision_id===assignment.lab_revision_id).map(w=><label className="school-checkbox" key={w.id}><input type="checkbox" checked={selected.includes(w.id)} onChange={e=>setSelected(old=>e.target.checked?[...old,w.id]:old.filter(id=>id!==w.id))}/>{w.display_name}</label>)}</fieldset>}
      {kind==='message'&&<label>Instructions<textarea aria-label="Class instructions" required maxLength={4000} value={message} onChange={e=>setMessage(e.target.value)}/></label>}
      {kind==='step'&&<label>Advance by simulation seconds<input type="number" min={.001} max={90} step="any" required value={seconds} onChange={e=>setSeconds(Number(e.target.value))}/></label>}
      {kind==='fault'&&<><label>Fault definition<textarea aria-label="Class fault definition" required maxLength={64000} value={fault} onChange={e=>setFault(e.target.value)}/></label><label>Delay in simulation seconds<input type="number" min={0} max={3600} value={delay} onChange={e=>setDelay(Number(e.target.value))}/></label><p className="dim">Use device and link IDs that exist in each selected workspace. Definitions stay private; invalid targets are refused individually.</p></>}
      {kind==='topology'&&<><p>A checkpoint preserves each previous network. Participants reconnect to the replacement. Fault scenarios retain their published initial topology and refuse replacement.</p><button type="button" className="btn" disabled={busy} onClick={()=>void work(async()=>{setTopology(await engine.exportTopology());setNotice('Simulator topology captured for the class action.');})}>Use current simulator topology</button>{topology&&<p>{topology.devices.length} devices · {topology.links.length} links ready to send.</p>}</>}
      <button className="btn" disabled={busy||!reason.trim()||!all&&!selected.length||kind==='topology'&&!topology}>Send class action</button></form>
    {current&&<section aria-live="polite">{delivery(current)}</section>}
    <form className="school-form" onSubmit={e=>{e.preventDefault();void work(async()=>{const result=await schoolRequest<{spotlight:Spotlight|null}>(spotlightPath,{method:'PUT',key:requestKey(),body:{workspaceId:spotlightId||null,reason,minutes:30}});setSpotlight(result.spotlight);setNotice(result.spotlight?'The class can observe this workspace for 30 minutes.':'Spotlight ended.');});}}><h4>Live spotlight</h4><p>{spotlight?`${spotlight.title} is shared until ${new Date(spotlight.expires_at).toLocaleTimeString()}.`:'No workspace is currently in the spotlight.'}</p><label>Spotlight workspace<select aria-label="Spotlight workspace" value={spotlightId} onChange={e=>setSpotlightId(e.target.value)}><option value="">End spotlight</option>{workspaces.map(w=><option key={w.id} value={w.id}>{w.display_name}</option>)}</select></label><p className="dim">Classmates can observe the live network. Team permissions still control editing; submission and history access stay private. The reason above is recorded in the audit trail.</p><button className="btn" disabled={busy||!reason.trim()}>{spotlightId?'Start spotlight':'End spotlight'}</button></form>
    <details><summary>Class action history</summary><button className="btn" disabled={busy} onClick={()=>void work(()=>load())}>Refresh action history</button>{history.map(action=><div key={action.id}>{delivery(action)}</div>)}{next&&<button className="btn" disabled={busy} onClick={()=>void work(()=>load(next))}>More class actions</button>}</details>
  </details>;
}
