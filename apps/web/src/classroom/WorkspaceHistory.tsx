import { useEffect,useRef,useState } from 'react';
import { engine } from '../bridge/client';
import { store } from '../store/store';
import { navigateClassroom } from './navigation';
import { requestKey,schoolPath,schoolRequest,type Page } from './client';
import { assessmentMessage,downloadSchoolFile,type Workspace } from './assessment-types';

interface Checkpoint {id:string;name:string;description:string;workspace_revision:number;created_at:string;display_name:string}
type Anchor={kind:'workspace'}|{kind:'device'|'link'|'checkpoint';id:string}|{kind:'time';now:number};
interface Comment {id:string;parent_id:string|null;author_id:string;display_name:string;anchor:Anchor;body:string;resolved:boolean;revision:number;deleted_at:string|null;created_at:string;can_edit:boolean;anchor_archived:boolean}
interface Comparison {left:{name:string};right:{name:string};changes:{kind:string;id:string;field:string;before:unknown;after:unknown}[]}
const readable=(value:unknown)=>typeof value==='string'?value:JSON.stringify(value,null,2);
function anchorName(anchor:Anchor,workspace:Workspace,checkpoints:Checkpoint[]){
  if(anchor.kind==='workspace')return 'Workspace';
  if(anchor.kind==='time')return `Simulation time ${anchor.now/1e9} s`;
  if(anchor.kind==='checkpoint')return 'Checkpoint: '+(checkpoints.find(c=>c.id===anchor.id)?.name??anchor.id);
  if(anchor.kind==='device')return 'Device: '+(workspace.content.topology.devices.find(d=>d.id===anchor.id)?.name??anchor.id);
  return 'Link: '+anchor.id;
}

export function WorkspaceHistory({school,workspace,locked,onChanged}:{school:string;workspace:Workspace;locked:boolean;onChanged:(workspace:Workspace)=>void}){
  const [checkpoints,setCheckpoints]=useState<Checkpoint[]>([]),[comments,setComments]=useState<Comment[]>([]),[checkpointNext,setCheckpointNext]=useState<string|null>(null),[commentNext,setCommentNext]=useState<string|null>(null);
  const [error,setError]=useState(''),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false),[refresh,setRefresh]=useState(0);
  const [name,setName]=useState(''),[description,setDescription]=useState(''),[compareId,setCompareId]=useState(''),[against,setAgainst]=useState(''),[comparison,setComparison]=useState<Comparison>();
  const [body,setBody]=useState(''),[anchor,setAnchor]=useState('workspace'),[time,setTime]=useState('0'),[reply,setReply]=useState<Comment>(),[editing,setEditing]=useState<{comment:Comment;body:string}>();
  const retry=useRef<{value:string;key:string}>(),path=(tail:string)=>schoolPath(school,tail),base='/workspaces/'+workspace.id;
  function key(value:unknown){const text=JSON.stringify(value);if(retry.current?.value!==text)retry.current={value:text,key:requestKey()};return retry.current.key;}
  async function work(action:()=>Promise<void>){setBusy(true);setError('');setNotice('');try{await action();}catch(e){setError(assessmentMessage(e));}finally{setBusy(false);}}
  useEffect(()=>{const abort=new AbortController();void Promise.all([
    schoolRequest<Page<Checkpoint>>(path(base+'/checkpoints'),{signal:abort.signal}),schoolRequest<Page<Comment>>(path(base+'/comments'),{signal:abort.signal}),
  ]).then(([states,threads])=>{if(abort.signal.aborted)return;setCheckpoints(states.items);setCheckpointNext(states.next);setComments(threads.items);setCommentNext(threads.next);}).catch(e=>{if(!abort.signal.aborted)setError(assessmentMessage(e));});return()=>abort.abort();},[school,workspace.id,workspace.revision,refresh]);
  async function more(kind:'checkpoints'|'comments',after:string){
    if(kind==='checkpoints'){const page=await schoolRequest<Page<Checkpoint>>(path(base+'/checkpoints?after='+after));setCheckpoints(old=>[...old,...page.items]);setCheckpointNext(page.next);}
    else{const page=await schoolRequest<Page<Comment>>(path(base+'/comments?after='+after));setComments(old=>[...old,...page.items]);setCommentNext(page.next);}
  }
  async function create(){
    const input={name,description};await schoolRequest(path(base+'/checkpoints'),{method:'POST',revision:workspace.revision,key:key({kind:'checkpoint',revision:workspace.revision,...input}),body:input});
    retry.current=undefined;setName('');setDescription('');setRefresh(n=>n+1);setNotice('Named checkpoint created from the saved workspace.');
  }
  async function restore(id:string){
    const value=await schoolRequest<Workspace>(path(`/checkpoints/${id}/restore`),{method:'POST',revision:workspace.revision,key:key({kind:'restore',id,revision:workspace.revision}),body:{}});
    retry.current=undefined;onChanged(value);setComparison(undefined);setNotice('Checkpoint restored as a new revision. Open the saved workspace to continue from it. Hint charges and submitted attempts remain in history.');
  }
  async function copy(id:string,download=false){
    const value=await schoolRequest<Checkpoint & {content:Workspace['content']}>(path('/checkpoints/'+id));
    if(download){downloadSchoolFile('checkpoint-'+id+'.json',value.content);return;}
    await engine.leaveReview();store.getState().setSnapshot(value.content.evidence?await engine.resumeEvidence(value.content.evidence):await engine.loadTopology(value.content.topology));
    await engine.pause();store.getState().setView('topology');navigateClassroom(false);
  }
  function selectedAnchor():Anchor{
    if(anchor==='time')return {kind:'time',now:Math.round(Number(time)*1e9)};
    if(anchor==='workspace')return {kind:'workspace'};
    const separator=anchor.indexOf(':');return {kind:anchor.slice(0,separator) as 'device'|'link'|'checkpoint',id:anchor.slice(separator+1)};
  }
  async function comment(){
    const input={body,...(reply?{parentId:reply.id}:{anchor:selectedAnchor()})};
    await schoolRequest(path(base+'/comments'),{method:'POST',key:key({kind:'comment',...input}),body:input});retry.current=undefined;setBody('');setReply(undefined);setRefresh(n=>n+1);setNotice('Comment added.');
  }
  async function update(comment:Comment,changes:Partial<{body:string;resolved:boolean;deleted:boolean}>){
    await schoolRequest(path('/comments/'+comment.id),{method:'PUT',revision:comment.revision,body:{body:comment.body,resolved:comment.resolved,deleted:false,...changes}});setEditing(undefined);setRefresh(n=>n+1);
  }
  const ordered=[...comments].sort((a,b)=>Date.parse(a.created_at)-Date.parse(b.created_at)||a.id.localeCompare(b.id));
  return <section className="school-section workspace-history" aria-busy={busy}><div className="assessment-heading"><h3>History and discussion</h3><button className="btn" disabled={busy} onClick={()=>setRefresh(n=>n+1)}>Refresh history</button></div>
    {error&&<p role="alert" className="school-error">{error}</p>}{notice&&<p role="status" className="school-notice">{notice}</p>}
    <details><summary>Named checkpoints ({checkpoints.length}{checkpointNext?'+':''})</summary>
      <p>Checkpoints preserve saved work. Save current simulator edits and written responses before naming a checkpoint. Restoring creates a new revision; opening a copy gives you a separate simulator session.</p>
      <form className="school-form" onSubmit={e=>{e.preventDefault();void work(create);}}><label>Checkpoint name<input required maxLength={120} value={name} onChange={e=>setName(e.target.value)} disabled={busy||locked}/></label><label>Checkpoint description<textarea maxLength={2000} value={description} onChange={e=>setDescription(e.target.value)} disabled={busy||locked}/></label><button className="btn" disabled={busy||locked||!name.trim()}>Name saved checkpoint</button></form>
      <ul className="workspace-checkpoints">{checkpoints.map(c=><li key={c.id}><h4>{c.name}</h4><p className="dim">Saved revision {c.workspace_revision} · {c.display_name} · {new Date(c.created_at).toLocaleString()}</p>{c.description&&<p className="assessment-response">{c.description}</p>}<div className="studio-actions"><button className="btn" disabled={busy} onClick={()=>void work(async()=>{setCompareId(c.id);setComparison(await schoolRequest<Comparison>(path(`/checkpoints/${c.id}/compare`+(against?'?against='+against:''))));})}>Compare {c.name}</button><button className="btn" disabled={busy||locked} onClick={()=>void work(()=>restore(c.id))}>Restore {c.name}</button><button className="btn" disabled={busy} onClick={()=>void work(()=>copy(c.id))}>Open copy of {c.name}</button><button className="btn" disabled={busy} onClick={()=>void work(()=>copy(c.id,true))}>Download {c.name}</button></div></li>)}</ul>
      {checkpointNext&&<button className="btn" disabled={busy} onClick={()=>void work(()=>more('checkpoints',checkpointNext))}>More checkpoints</button>}
      {checkpoints.length>0&&<label>Compare against<select aria-label="Compare against" value={against} onChange={e=>{setAgainst(e.target.value);setComparison(undefined);}}><option value="">Current saved workspace</option>{checkpoints.filter(c=>c.id!==compareId).map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></label>}
      {comparison&&<div><h4>{comparison.left.name} → {comparison.right.name}</h4>{comparison.changes.length?<div className="school-table-scroll"><table><thead><tr><th>Item</th><th>Field</th><th>Before</th><th>After</th></tr></thead><tbody>{comparison.changes.map((c,i)=><tr key={i}><th>{c.kind} · {c.id}</th><td>{c.field}</td><td><pre>{readable(c.before)}</pre></td><td><pre>{readable(c.after)}</pre></td></tr>)}</tbody></table></div>:<p>No topology or written-response changes.</p>}</div>}
    </details>
    <details><summary>Discussion ({comments.length}{commentNext?'+':''})</summary><p>Discuss the saved workspace, a device, a link or a recorded moment. Discussion remains available while configuration edits are frozen.</p>
      <div className="workspace-comments">{ordered.map(c=><article key={c.id} className={c.parent_id?'workspace-comment reply':'workspace-comment'}><h4>{c.display_name}{c.resolved?' · Resolved':''}</h4><p className="dim">{new Date(c.created_at).toLocaleString()} · {anchorName(c.anchor,workspace,checkpoints)}{c.anchor_archived?' · Archived reference':''}{c.parent_id?' · Reply to '+(comments.find(p=>p.id===c.parent_id)?.display_name??'an earlier thread'):''}</p>
        {editing?.comment.id===c.id?<form onSubmit={e=>{e.preventDefault();void work(()=>update(c,{body:editing.body}));}}><label>Edit comment<textarea required maxLength={4000} value={editing.body} onChange={e=>setEditing({...editing,body:e.target.value})}/></label><div className="studio-actions"><button className="btn" disabled={busy}>Save comment</button><button type="button" className="btn" onClick={()=>setEditing(undefined)}>Cancel edit</button></div></form>:<p className="assessment-response">{c.deleted_at?'Comment deleted.':c.body}</p>}
        <div className="studio-actions">{!c.parent_id&&<button className="btn" disabled={busy} onClick={()=>setReply(c)}>Reply to {c.display_name}</button>}{c.can_edit&&!c.deleted_at&&<><button className="btn" disabled={busy} onClick={()=>setEditing({comment:c,body:c.body})}>Edit comment by {c.display_name}</button>{!c.parent_id&&<button className="btn" disabled={busy} onClick={()=>void work(()=>update(c,{resolved:!c.resolved}))}>{c.resolved?'Reopen thread':'Resolve thread'}</button>}<button className="btn" disabled={busy} onClick={()=>void work(()=>update(c,{deleted:true}))}>Delete comment by {c.display_name}</button></>}</div>
      </article>)}</div>{commentNext&&<button className="btn" disabled={busy} onClick={()=>void work(()=>more('comments',commentNext))}>More comments</button>}
      <form className="school-form" onSubmit={e=>{e.preventDefault();void work(comment);}}>{reply?<p>Replying to {reply.display_name}. <button type="button" className="school-text-button" onClick={()=>setReply(undefined)}>Start a new thread</button></p>:<><label>Comment anchor<select aria-label="Comment anchor" value={anchor} onChange={e=>setAnchor(e.target.value)}><option value="workspace">Workspace</option>{workspace.content.topology.devices.map(d=><option key={d.id} value={'device:'+d.id}>Device: {d.name}</option>)}{workspace.content.topology.links.map(l=><option key={l.id} value={'link:'+l.id}>Link: {l.id}</option>)}{checkpoints.map(c=><option key={c.id} value={'checkpoint:'+c.id}>Checkpoint: {c.name}</option>)}{workspace.content.evidence&&<option value="time">Simulation time</option>}</select></label>{anchor==='time'&&<label>Simulation seconds<input type="number" min={0} max={(workspace.content.evidence?.at.now??0)/1e9} step="0.001" required value={time} onChange={e=>setTime(e.target.value)}/></label>}</>}
        <label>{reply?'Reply':'New comment'}<textarea required maxLength={4000} value={body} onChange={e=>setBody(e.target.value)} disabled={busy}/></label><button className="btn" disabled={busy||!body.trim()}>{reply?'Post reply':'Post comment'}</button></form>
    </details>
  </section>;
}
