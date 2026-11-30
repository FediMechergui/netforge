import { useEffect,useState } from 'react';
import { requestKey,schoolPath,schoolRequest,type Page,type RosterMember } from './client';
import { assessmentMessage,downloadSchoolFile,type Assignment,type Workspace } from './assessment-types';
import { WorkspaceHistory } from './WorkspaceHistory';
import { openSharedRoom } from './room-client';
import { store } from '../store/store';
import { navigateClassroom } from './navigation';
import { ClassroomControls } from './ClassroomControls';

interface WorkspaceSummary {id:string;owner_id:string;display_name:string;lab_revision_id:string;revision:number;frozen:boolean;updated_at:string;connections?:number;progress?:{score:number;total:number}|null}
interface Team {owner:{user_id:string;display_name:string};members:{user_id:string;display_name:string;role:'editor'|'viewer';active:boolean}[];revision:number}
export function ClassroomWorkspaces({school,assignment}:{school:string;assignment:Assignment}){
  const [items,setItems]=useState<WorkspaceSummary[]>([]),[next,setNext]=useState<string|null>(null),[roster,setRoster]=useState<RosterMember[]>([]),[owner,setOwner]=useState('');
  const [workspace,setWorkspace]=useState<Workspace>(),[team,setTeam]=useState<Team>(),[roles,setRoles]=useState<Record<string,'editor'|'viewer'>>({}),[reason,setReason]=useState('');
  const [error,setError]=useState(''),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false),path=(tail:string)=>schoolPath(school,tail);
  async function work(action:()=>Promise<void>){setBusy(true);setError('');setNotice('');try{await action();}catch(e){setError(assessmentMessage(e));}finally{setBusy(false);}}
  async function list(after?:string){const page=await schoolRequest<Page<WorkspaceSummary>>(path(`/assignments/${assignment.id}/workspaces`+(after?'?after='+after:'')));setItems(old=>after?[...old,...page.items]:page.items);setNext(page.next);}
  async function open(id:string){const [saved,members]=await Promise.all([schoolRequest<Workspace>(path('/workspaces/'+id)),schoolRequest<Team>(path(`/workspaces/${id}/team`))]);setWorkspace(saved);setTeam(members);setRoles(Object.fromEntries(members.members.map(m=>[m.user_id,m.role])));}
  useEffect(()=>{const abort=new AbortController();void work(async()=>{
    const page=await schoolRequest<Page<WorkspaceSummary>>(path(`/assignments/${assignment.id}/workspaces`),{signal:abort.signal});if(abort.signal.aborted)return;setItems(page.items);setNext(page.next);
    const all:RosterMember[]=[];let cursor:string|null=null;do{const rosterPage:Page<RosterMember>=await schoolRequest<Page<RosterMember>>(path(`/classes/${assignment.class_id}/roster?limit=100`+(cursor?'&after='+cursor:'')),{signal:abort.signal});all.push(...rosterPage.items);cursor=rosterPage.next;}while(cursor&&!abort.signal.aborted);
    if(!abort.signal.aborted)setRoster(all.filter(m=>m.role==='student'&&m.state==='active'));
  });return()=>abort.abort();},[school,assignment.id]);
  useEffect(()=>{
    const abort=new AbortController();let running=false;
    const timer=setInterval(()=>{if(running||busy||document.visibilityState!=='visible')return;running=true;void(async()=>{
      const refreshed:WorkspaceSummary[]=[];let cursor:string|null=null;
      do{const page:Page<WorkspaceSummary>=await schoolRequest(path(`/assignments/${assignment.id}/workspaces?limit=100`+(cursor?'&after='+cursor:'')),{signal:abort.signal});refreshed.push(...page.items);cursor=page.next;}while(cursor&&refreshed.length<items.length&&!abort.signal.aborted);
      if(!abort.signal.aborted){setItems(refreshed);setNext(cursor);}
    })().catch(e=>{if(!abort.signal.aborted)setError(assessmentMessage(e));}).finally(()=>{running=false;});},5000);
    return()=>{abort.abort();clearInterval(timer);};
  },[school,assignment.id,items.length,busy]);
  async function create(){const saved=await schoolRequest<Workspace>(path(`/assignments/${assignment.id}/learner-workspaces`),{method:'POST',key:requestKey(),body:{ownerId:owner}});await list();await open(saved.id);setNotice('Learner workspace is ready. Starting it also starts any assignment time limit.');}
  async function saveTeam(){if(!workspace)return;await schoolRequest<Team>(path(`/workspaces/${workspace.id}/team`),{method:'PUT',revision:workspace.revision,body:{members:Object.entries(roles).map(([userId,role])=>({userId,role}))}});await open(workspace.id);await list();setNotice('Team updated. Submitted attempts keep their original participants.');}
  async function freeze(){if(!workspace)return;const value=await schoolRequest<Workspace>(path(`/workspaces/${workspace.id}/freeze`),{method:'PUT',revision:workspace.revision,body:{frozen:!workspace.frozen,reason}});setWorkspace(value);setReason('');await list();setNotice(value.frozen?'Workspace frozen. Saved-state edits, hints and submissions are blocked.':'Workspace resumed. Assignment dates and time limits still apply.');}
  const closed=assignment.archived||assignment.class_archived||!!assignment.policy.closesAt&&Date.now()>=Date.parse(assignment.policy.closesAt);
  return <section className="school-section classroom-workspaces" aria-busy={busy}><div className="assessment-heading"><h3>Learner workspaces</h3><button className="btn" disabled={busy} onClick={()=>void work(async()=>{await list();if(workspace)await open(workspace.id);})}>Refresh workspaces</button></div>
    {error&&<p className="school-error" role="alert">{error}</p>}{notice&&<p className="school-notice" role="status">{notice}</p>}
    <ClassroomControls school={school} assignment={assignment} workspaces={items} onChanged={()=>list()}/>
    <form className="school-inline-form" onSubmit={e=>{e.preventDefault();void work(create);}}><label>Start a learner workspace<select aria-label="Start a learner workspace" value={owner} onChange={e=>setOwner(e.target.value)} required><option value="">Choose a learner</option>{roster.map(m=><option key={m.user_id} value={m.user_id}>{m.display_name}</option>)}</select></label><button className="btn" disabled={busy||!owner||closed}>Open or create workspace</button></form><p className="dim">For timed assignments, creating a workspace starts its clock. Team editors share work and receive the same submitted grade; viewers can discuss and inspect work.</p>
    <ul className="school-roster">{items.map(w=><li key={w.id}><span>{w.display_name} · {w.frozen?'Frozen':'Editable'} · {w.connections??0} connected · saved {new Date(w.updated_at).toLocaleString()}{w.lab_revision_id!==assignment.lab_revision_id?' · Previous lab revision':''}{w.progress&&<span className="workspace-live-progress"><progress aria-label={'Live progress for '+w.display_name} max={w.progress.total||1} value={w.progress.score}/>{w.progress.score} / {w.progress.total} automatic points</span>}</span><button className="btn" disabled={busy} aria-current={workspace?.id===w.id?'true':undefined} onClick={()=>void work(()=>open(w.id))}>Inspect {w.display_name}’s workspace</button></li>)}</ul>{next&&<button className="btn" disabled={busy} onClick={()=>void work(()=>list(next))}>More workspaces</button>}
    {workspace&&team&&<div className="workspace-inspection"><h4>{team.owner.display_name}’s workspace · revision {workspace.revision}</h4><div className="studio-actions"><button className="btn" onClick={()=>downloadSchoolFile('workspace-'+workspace.id+'.json',workspace.content)}>Download learner’s saved work</button><button className="btn" disabled={busy} onClick={()=>void work(async()=>{await openSharedRoom(school,workspace.id,team.owner.display_name+' · '+assignment.title);store.getState().setView('topology');navigateClassroom(false);})}>Join live workspace</button></div>
      <form className="school-inline-form" onSubmit={e=>{e.preventDefault();void work(freeze);}}><label>Reason for {workspace.frozen?'resuming':'freezing'}<input required maxLength={2000} value={reason} onChange={e=>setReason(e.target.value)}/></label><button className="btn" disabled={busy||!reason.trim()}>{workspace.frozen?'Resume workspace':'Freeze workspace'}</button></form>
      <details><summary>Team permissions</summary><p>The owner is always an editor. Only active enrolled learners can join. Changes apply to future attempts.</p><form onSubmit={e=>{e.preventDefault();void work(saveTeam);}}><div className="workspace-team">{roster.filter(m=>m.user_id!==workspace.owner_id).map(m=><label key={m.user_id}>{m.display_name}<select aria-label={'Workspace role for '+m.display_name} value={roles[m.user_id]??''} onChange={e=>{const role=e.target.value;setRoles(old=>{const value={...old};if(role)value[m.user_id]=role as 'editor'|'viewer';else delete value[m.user_id];return value;});}}><option value="">No access</option><option value="editor">Editor · included in future grades</option><option value="viewer">Viewer · discussion only</option></select></label>)}</div>{team.members.filter(m=>!m.active).map(m=><p key={m.user_id}>{m.display_name} is no longer active. <button type="button" className="school-text-button" onClick={()=>setRoles(old=>{const value={...old};delete value[m.user_id];return value;})}>Remove from team</button></p>)}<button className="btn" disabled={busy}>Save team permissions</button></form></details>
      <WorkspaceHistory key={workspace.id} school={school} workspace={workspace} locked={closed||workspace.frozen||workspace.lab_revision_id!==assignment.lab_revision_id||!!assignment.policy.timeLimitMinutes&&Date.now()>=Date.parse(workspace.created_at)+assignment.policy.timeLimitMinutes*60000} onChanged={value=>{setWorkspace(value);void list();}}/>
    </div>}
  </section>;
}
