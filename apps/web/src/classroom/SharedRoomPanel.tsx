import { useState } from 'react';
import type { SimSnapshot } from '@netforge/engine';
import { useStore } from '../store/store';
import { navigateClassroom } from './navigation';
import { downloadSchoolFile } from './assessment-types';
import { leaveSharedRoom } from './room-client';
import { useSharedRoom,updateSharedRoom,type RoomNote } from './room-state';
import './shared-room.css';
const EMPTY_DEVICES:SimSnapshot['devices']=[];

export function SharedRoomPanel(){
  const room=useSharedRoom(),client=room.client,state=room.state,devices=useStore(s=>s.snapshot?.devices??EMPTY_DEVICES);
  const [expanded,setExpanded]=useState(false),[busy,setBusy]=useState(false),[reason,setReason]=useState(''),[text,setText]=useState(''),[device,setDevice]=useState(''),[noteId,setNoteId]=useState(''),[faultKind,setFaultKind]=useState('power-loss'),[delay,setDelay]=useState(0);
  if(!client)return null;
  const policy=state?.policy,locked=busy||room.status!=='connected'||!policy?.canEdit||policy.frozen||policy.closed||!!policy.takeover&&policy.takeover!==client.peer;
  async function work(action:()=>Promise<unknown>){setBusy(true);updateSharedRoom({error:''});try{await action();}catch(e){updateSharedRoom({error:e instanceof Error?e.message:'This shared action could not complete.'});}finally{setBusy(false);}}
  function noteValue():RoomNote {const position=devices.find(d=>d.id===device)?.position??{x:0,y:0};return {id:noteId||crypto.randomUUID(),text,x:position.x+50,y:position.y+50,owner:client!.user,color:'blue'};}
  return <aside className={'shared-room-panel'+(expanded?' expanded':'')} aria-label="Shared classroom session">
    <button className="shared-room-toggle" aria-expanded={expanded} onClick={()=>setExpanded(!expanded)}><span className={'shared-indicator '+room.status}/><strong>{client.title}</strong><span>{room.status==='connected'?`${state?.peers.length??1} present${state?.dirty?' · Unsaved':' · Saved'}`:room.status}</span><span aria-hidden="true">{expanded?'−':'+'}</span></button>
    {expanded&&<div className="shared-room-body"><p>{room.status==='connected'?'Everyone in this workspace shares the same simulation clock.':'Reconnect to continue from the server’s last durable state.'}</p>
      {room.error&&<p role="alert" className="shared-error">{room.error}</p>}{room.notice&&<p role="status">{room.notice}</p>}
      {policy?.frozen&&<p role="status">The instructor has frozen this workspace.</p>}{policy?.closed&&<p role="status">This assignment’s editing window has ended.</p>}{policy?.takeover&&<p role="status">The instructor controls this workspace.</p>}
      <div className="shared-actions">{room.status!=='connected'&&<button className="btn" disabled={busy} onClick={()=>void work(()=>client.reconnect())}>Reconnect</button>}
        <button className="btn" disabled={locked} onClick={()=>void work(()=>client.save())}>Pause and save shared work</button><button className="btn" onClick={()=>navigateClassroom(true)}>Assignment and submission</button>
        <button className="btn" disabled={busy} onClick={()=>void work(()=>leaveSharedRoom())}>Leave shared session</button></div>
      <p className="dim">Accepted edits are kept on the server when you leave. Save to include them in a checkpoint or submission. Your personal simulator returns when you leave.</p>
      {!!client.conflictCount&&<p><button className="btn" onClick={()=>downloadSchoolFile('unaccepted-shared-edits.json',client.conflicts())}>Download {client.conflictCount} unaccepted edit{client.conflictCount===1?'':'s'}</button> Reconnecting reloads the server state; these edits are never replayed automatically.</p>}
      <h4>People and device control</h4><ul className="shared-people">{state?.peers.map(peer=><li key={peer.id}><strong>{peer.name}{peer.id===client.peer?' (you)':''}</strong><span>{peer.instructor?'Instructor':peer.editing?'Editor':'Viewer'}{peer.selected?' · '+(devices.find(d=>d.id===peer.selected)?.name??peer.selected):''}</span></li>)}</ul>
      {state?.leases.map(lease=><p key={lease.device}>{devices.find(d=>d.id===lease.device)?.name??lease.device} · {lease.name}{lease.peer===client.peer&&<button className="btn btn-ghost" onClick={()=>void work(()=>client.call('releaseLease',lease.device))}>Release device</button>}</p>)}
      {room.feedback&&<section><h4>Live automatic feedback</h4><p role="status">{room.feedback.score} / {room.feedback.total} points</p><ul>{room.feedback.results.map(task=><li key={task.task}>{task.task}: {task.status?'Needs review':task.pass?'Passed':'Unfinished'}</li>)}</ul></section>}
      <details><summary>Shared notes ({room.notes.length})</summary><ul>{room.notes.map(note=><li key={note.id}><p className="shared-note-text">{note.text}</p>{(note.owner===client.user||policy?.canManage)&&<div className="shared-actions"><button className="btn" disabled={locked} onClick={()=>{setNoteId(note.id);setText(note.text);}}>Edit note</button><button className="btn" disabled={locked} onClick={()=>void work(()=>client.note(null,note.id))}>Delete note</button></div>}</li>)}</ul>
        <form onSubmit={e=>{e.preventDefault();void work(async()=>{await client.note(noteValue());setText('');setNoteId('');});}}><label>Note<textarea aria-label="Shared note" required maxLength={4000} value={text} onChange={e=>setText(e.target.value)}/></label><label>Place beside<select value={device} onChange={e=>setDevice(e.target.value)}><option value="">Canvas origin</option>{devices.map(d=><option key={d.id} value={d.id}>{d.name}</option>)}</select></label><button className="btn" disabled={locked||!text.trim()}>{noteId?'Update note':'Add shared note'}</button>{noteId&&<button type="button" className="btn" onClick={()=>{setNoteId('');setText('');}}>Cancel edit</button>}</form>
      </details>
      {policy?.canManage&&<details><summary>Instructor controls</summary><label>Reason<input aria-label="Shared action reason" required maxLength={2000} value={reason} onChange={e=>setReason(e.target.value)}/></label>
        <button className="btn" disabled={busy||room.status!=='connected'||!reason.trim()} onClick={()=>void work(()=>client.call('takeover',{enabled:policy.takeover!==client.peer,reason}))}>{policy.takeover===client.peer?'Release instructor control':'Take instructor control'}</button>
        <h4>Device assignments</h4>{devices.map(d=><label key={d.id}>{d.name}<select aria-label={'Assigned editor for '+d.name} disabled={busy} value={policy.assigned[d.id]??''} onChange={e=>void work(()=>client.call('assignDevices',{[d.id]:e.target.value||null}))}><option value="">Any team editor</option>{state?.peers.filter(p=>p.editing&&!p.instructor).map(p=><option key={p.id} value={p.user}>{p.name}</option>)}</select></label>)}
        <h4>Inject a fault</h4><form onSubmit={e=>{e.preventDefault();void work(()=>client.call('fault',{reason,delay:delay*1e9,fault:{id:crypto.randomUUID(),kind:faultKind,target:{device},hiddenFromStudent:true}}));}}><label>Device<select aria-label="Fault target device" required value={device} onChange={e=>setDevice(e.target.value)}><option value="">Choose device</option>{devices.map(d=><option key={d.id} value={d.id}>{d.name}</option>)}</select></label><label>Fault<select value={faultKind} onChange={e=>setFaultKind(e.target.value)}><option value="power-loss">Power loss</option></select></label><label>Delay (simulation seconds)<input type="number" min={0} max={3600} value={delay} onChange={e=>setDelay(Number(e.target.value))}/></label><button className="btn" disabled={locked||!reason.trim()||!device}>Schedule fault</button></form>
      </details>}
    </div>}
  </aside>;
}
