import { useEffect,useRef,useState } from 'react';
import type { LabDocument,Topology } from '@netforge/engine';
import { engine } from '../bridge/client';
import { store,useStore } from '../store/store';
import { Markdown } from '../labs/LabPanel';
import { parseMarkdown } from '../labs/markdown';
import { navigateClassroom } from './navigation';
import { requestKey,schoolPath,schoolRequest,type Page,SchoolError } from './client';
import { assessmentMessage,downloadSchoolFile,type Assignment,type StudentLab,type Workspace,type SubmissionSummary,type PracticeCheck } from './assessment-types';
import { WorkspaceHistory } from './WorkspaceHistory';
import { openSharedRoom } from './room-client';
import { useSharedRoom } from './room-state';
import {setPersonalLearningWorkspace,setReadingLearningWorkspace} from './LearningActivity';
import { ClassAnnouncements } from './ClassroomNotices';

// This binding deliberately ends on a page reload and on any simulator load/reset (epoch change).
let active:{school:string;user:string;workspace:string;epoch:number;record:boolean}|undefined;
export function AssignmentWorkspace({school,user,assignment,content,onSubmitted}:{school:string;user:string;assignment:Assignment;content:StudentLab;onSubmitted:(id:string)=>void}){
  const [workspace,setWorkspace]=useState<Workspace>(),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
  const [responses,setResponses]=useState<Record<string,string>>({}),[hints,setHints]=useState<Record<string,string>>({}),[now,setNow]=useState(Date.now());
  const [practice,setPractice]=useState<PracticeCheck|null>(null),practiceKey=useRef<{revision:number;key:string}>();
  const [available,setAvailable]=useState<{id:string;owner_id:string;display_name:string;lab_revision_id:string}[]>([]);
  const submitKey=useRef<{revision:number;key:string}>(),epoch=useStore(s=>s.epoch);
  const path=(tail:string)=>schoolPath(school,tail);
  const shared=useSharedRoom(),inShared=!!workspace&&shared.client?.school===school&&shared.client?.workspace===workspace.id;
  const current=inShared&&shared.status==='connected'||!!workspace&&!shared.client&&active?.school===school&&active?.user===user&&active.workspace===workspace.id&&active.epoch===epoch;
  const installed=import.meta.env.NETFORGE_ENGINE_BUILD as string|undefined,compatible=!!installed&&installed===assignment.engine_build;
  const closed=assignment.archived||assignment.class_archived||!!assignment.policy.closesAt&&now>=Date.parse(assignment.policy.closesAt);
  const expires=workspace&&assignment.policy.timeLimitMinutes?Date.parse(workspace.created_at)+assignment.policy.timeLimitMinutes*60_000:null;
  const expired=expires!==null&&now>=expires,locked=closed||expired||!!workspace?.frozen||workspace?.can_edit===false;
  useEffect(()=>{setReadingLearningWorkspace(workspace&&!locked?{school,user,workspace:workspace.id}:undefined);return()=>setReadingLearningWorkspace();},[school,user,workspace?.id,locked]);
  const checking=practice?.status==='queued'||practice?.status==='leased';
  function received(value:Workspace){setWorkspace(value);setResponses(value.content.responses??{});}
  async function work(action:()=>Promise<void>){setBusy(true);setError('');setNotice('');try{await action();}catch(e){setError(assessmentMessage(e));}finally{setBusy(false);}}
  useEffect(()=>{let live=true;void schoolRequest<Page<{id:string;owner_id:string;display_name:string;lab_revision_id:string}>>(path(`/assignments/${assignment.id}/workspaces?limit=100`)).then(async page=>{
    const all=[...page.items];let cursor=page.next;
    while(cursor&&live){const next=await schoolRequest<typeof page>(path(`/assignments/${assignment.id}/workspaces?limit=100&after=${cursor}`));all.push(...next.items);cursor=next.next;}
    const choices=all.filter(w=>w.lab_revision_id===assignment.lab_revision_id),match=choices.find(w=>w.id===active?.workspace)??choices.find(w=>w.owner_id===user)??choices[0];
    if(live)setAvailable(choices);
    if(match){const saved=await schoolRequest<Workspace>(path('/workspaces/'+match.id));if(live)received(saved);}
  }).catch(e=>{if(live)setError(assessmentMessage(e));});return()=>{live=false;};},[school,user,assignment.id,assignment.lab_revision_id]);
  useEffect(()=>{const timer=setInterval(()=>setNow(Date.now()),1000);return()=>clearInterval(timer);},[]);
  useEffect(()=>{let live=true;const update=(event:Event)=>{const detail=(event as CustomEvent<{school:string;id:string}>).detail;if(detail.school===school&&detail.id===workspace?.id)void schoolRequest<Workspace>(path('/workspaces/'+detail.id)).then(value=>{if(live)setWorkspace(value);}).catch(()=>{});};window.addEventListener('netforge:workspace-saved',update);return()=>{live=false;window.removeEventListener('netforge:workspace-saved',update);};},[school,workspace?.id]);
  useEffect(()=>{if(!workspace||!assignment.policy.liveFeedback)return;let live=true;void schoolRequest<{check:PracticeCheck|null}>(path(`/workspaces/${workspace.id}/feedback`)).then(value=>{if(live)setPractice(value.check);}).catch(e=>{if(live)setError(assessmentMessage(e));});return()=>{live=false;};},[workspace?.id,assignment.policy.liveFeedback]);
  useEffect(()=>{if(!checking||!practice)return;let live=true;const timer=setInterval(()=>void schoolRequest<PracticeCheck>(path('/practice-checks/'+practice.id)).then(value=>{if(live)setPractice(value);}).catch(e=>{if(live)setError(assessmentMessage(e));}),2500);return()=>{live=false;clearInterval(timer);};},[checking,practice?.id]);
  async function load(saved:Workspace,initial=false){
    if(!compatible||saved.shared_runtime||content.sharedRequired){await joinShared(saved);return;}
    await engine.leaveReview();
    if(!initial&&saved.content.evidence){store.getState().setSnapshot(await engine.resumeEvidence(saved.content.evidence));}
    else{
      const topology=initial?content.initial:saved.content.topology;
      const document:LabDocument={format:'netforge.lab/1',meta:{name:'assignment-'+assignment.lab_revision_id,version:1,title:content.title,seed:content.initial.seed,instructions:content.instructions},topology,tasks:[]};
      store.getState().setSnapshot(await engine.loadLabDocument(document));
    }
    await engine.pause();
    active={school,user,workspace:saved.id,epoch:store.getState().epoch,record:initial||!!saved.content.evidence||JSON.stringify(saved.content.topology)===JSON.stringify(content.initial)};
    setPersonalLearningWorkspace(active);
    store.getState().setView('topology');navigateClassroom(false);
  }
  async function start(){const saved=await schoolRequest<Workspace>(path(`/assignments/${assignment.id}/workspaces`),{method:'POST',key:requestKey(),body:{}});received(saved);await load(saved);}
  async function joinShared(saved:Workspace){await openSharedRoom(school,saved.id,assignment.title);active=undefined;store.getState().setView('topology');navigateClassroom(false);}
  async function startShared(){const saved=await schoolRequest<Workspace>(path(`/assignments/${assignment.id}/workspaces`),{method:'POST',key:requestKey(),body:{}});received(saved);await joinShared(saved);}
  async function save():Promise<Workspace>{
    if(!workspace)throw new Error('Start the assignment before saving.');
    if(inShared&&shared.client){const saved=await shared.client.save(responses);received(saved);return saved;}
    if(!compatible||workspace.shared_runtime||content.sharedRequired)throw new Error('Open the shared workspace before saving its simulation and your responses.');
    const latest=await schoolRequest<Workspace>(path('/workspaces/'+workspace.id));
    if(latest.revision!==workspace.revision)throw new Error('This workspace changed in another session. Reload its saved work before choosing which edits to keep.');
    let body=workspace.content;
    if(current){await engine.pause();const evidence=await engine.captureEvidence();body={topology:evidence.topology,...(active?.record?{evidence}:{})};}
    const saved=await schoolRequest<Workspace>(path('/workspaces/'+workspace.id),{method:'PUT',revision:workspace.revision,body:{...body,responses}});received(saved);return saved;
  }
  async function submit(){
    if(!workspace)return;
    // A lost response retries the exact accepted workspace revision and key, without saving or charging a new attempt.
    let retry=submitKey.current;
    if(!retry){const saved=await save();retry={revision:saved.revision,key:requestKey()};submitKey.current=retry;}
    try{const accepted=await schoolRequest<SubmissionSummary>(path(`/assignments/${assignment.id}/submissions`),{method:'POST',key:retry.key,body:{workspaceId:workspace.id,workspaceRevision:retry.revision}});submitKey.current=undefined;setNotice('Submission saved. Grading will continue even if you leave this page.');onSubmitted(accepted.id);}
    catch(e){if(e instanceof SchoolError&&e.status>0&&e.status<500)submitKey.current=undefined;throw e;}
  }
  async function checkPractice(){
    if(!workspace)return;let retry=practiceKey.current;
    if(!retry){const saved=await save();retry={revision:saved.revision,key:requestKey()};practiceKey.current=retry;}
    try{setPractice(await schoolRequest<PracticeCheck>(path(`/workspaces/${workspace.id}/feedback`),{method:'POST',key:retry.key,body:{workspaceRevision:retry.revision}}));practiceKey.current=undefined;}
    catch(e){if(e instanceof SchoolError&&e.status>0&&e.status<500)practiceKey.current=undefined;throw e;}
  }
  async function importFile(file:File){
    if(!compatible)throw new Error("Open the shared workspace to continue this assignment with its original simulation version.");
    if(!workspace)return;if(file.size>8*1024*1024)throw new Error('Choose a saved JSON workspace up to 8 MiB, or a .netforge archive up to 6 MiB.');
    let imported:Workspace['content'];
    if(file.name.toLowerCase().endsWith('.json'))imported=JSON.parse(await file.text()) as Workspace['content'];
    else{if(file.size>6*1024*1024)throw new Error('Choose a .netforge archive no larger than 6 MiB.');const bytes=new Uint8Array(await file.arrayBuffer());let raw='';for(let i=0;i<bytes.length;i+=32768)raw+=String.fromCharCode(...bytes.subarray(i,i+32768));const value=await schoolRequest<{topology:Topology}>(path('/topologies/import'),{method:'POST',body:{archive:btoa(raw)}});imported={topology:value.topology,responses};}
    const saved=await schoolRequest<Workspace>(path('/workspaces/'+workspace.id),{method:'PUT',revision:workspace.revision,body:imported});received(saved);active=undefined;setNotice('Imported work validated and saved. Open the saved workspace to continue. Runtime-only checks may require recorded actions from the initial state.');
  }
  return <section className="school-section" aria-busy={busy}><h3>Your workspace</h3>{error&&<p role="alert" className="school-error">{error}</p>}{notice&&<p role="status" className="school-notice">{notice}</p>}
    <ClassAnnouncements school={school} assignment={assignment.id}/>
    {available.length>1&&<label>Choose workspace<select aria-label="Choose workspace" value={workspace?.id??''} disabled={busy} onChange={e=>{const id=e.target.value;void work(async()=>{received(await schoolRequest<Workspace>(path('/workspaces/'+id)));setPractice(null);setHints({});submitKey.current=undefined;practiceKey.current=undefined;});}}>{available.map(w=><option key={w.id} value={w.id}>{w.owner_id===user?'Your workspace':w.display_name+'’s team'}</option>)}</select></label>}
    {!compatible&&<p className="school-notice">This assignment uses an earlier simulation version. Open its shared workspace to continue with the original engine and your saved work.</p>}
    {workspace?<><p>{workspace.frozen?'Your instructor has frozen this workspace.':closed?'This assignment is closed.':expired?'The timed session has ended.':current?'Your assignment is open in the simulator. Save it here before leaving.':'Your saved workspace is ready to reopen.'}</p>
      <p className="dim">Last saved {new Date(workspace.updated_at).toLocaleString()} · revision {workspace.revision}{expires!==null?` · ${expired?'Time limit reached':Math.ceil((expires-now)/60_000)+' minutes remaining'}`:''}</p>
      <div className="studio-actions"><button className="btn" disabled={busy||locked} onClick={()=>void work(()=>current?Promise.resolve(navigateClassroom(false)):load(workspace))}>{current?'Return to simulator':'Open saved workspace'}</button><button className="btn" disabled={busy||locked||!!submitKey.current} onClick={()=>void work(async()=>{await save();setNotice('Workspace and responses saved.');})}>Save current work</button>
        <button className="btn" disabled={busy} onClick={()=>void work(()=>joinShared(workspace))}>{inShared?'Return to shared workspace':'Open shared workspace'}</button>
        <button className="btn btn-primary" disabled={busy||(locked&&!submitKey.current)} onClick={()=>void work(submit)}>{submitKey.current?'Retry saved submission':'Save and submit attempt'}</button>
        <button className="btn" disabled={busy} onClick={()=>void work(async()=>{received(await schoolRequest<Workspace>(path('/workspaces/'+workspace.id)));setNotice('Loaded the saved record. Open it in the simulator to replace any local edits.');})}>Reload saved record</button>
        <button className="btn" onClick={()=>downloadSchoolFile(`workspace-${workspace.id}.json`,workspace.content)}>Download saved work</button></div>
      {assignment.policy.liveFeedback&&<section className="assessment-practice"><h4>Practice feedback</h4><p className="dim">Check the automatic tasks without using a submission attempt. Written responses are scored by your instructor after submission.</p>
        <button className="btn" disabled={busy||checking||(locked&&!practiceKey.current)} onClick={()=>void work(checkPractice)}>{practiceKey.current?'Retry practice check':'Save and check practice'}</button>
        {practice&&<><p role="status">{checking?'Practice check is running.':practice.grade?`Practice automatic points: ${practice.grade.score} / ${practice.grade.total}${practice.grade.review?' · Some checks need review.':''}`:'The practice check could not finish. Your saved work is unchanged.'}</p>
          <p className="dim">Checked saved revision {practice.workspace_revision}{practice.workspace_revision!==workspace.revision?' · You have saved newer work since this check.':''}</p>
          {practice.grade?.results.map(task=><div className="assessment-task-result" key={task.task}><strong>{content.tasks.find(t=>t.id===task.task)?.title??task.task} · {task.status?'Review':task.pass?'Passed':'Unfinished'}</strong>{task.assertions.filter(a=>!a.pass).map(a=><p key={a.index}>{a.detail}</p>)}</div>)}
        </>}
      </section>}
      <details><summary>Restart or import configuration</summary><p>Restarting replaces the personal simulator canvas with this assignment’s initial state. Saving then replaces the workspace. For a shared simulation, restore a named checkpoint in workspace history or ask the instructor to send a replacement topology. Submitted attempts stay in history.</p><button className="btn" disabled={busy||locked||!compatible||inShared||workspace.shared_runtime||content.sharedRequired} onClick={()=>void work(()=>load(workspace,true))}>Load initial state</button><label>Import a .netforge configuration or saved JSON workspace<input type="file" accept=".netforge,.json" disabled={busy||locked||!compatible||inShared||workspace.shared_runtime||content.sharedRequired} onChange={e=>{const file=e.target.files?.[0];if(file)void work(()=>importFile(file));e.target.value='';}}/></label></details>
      {content.manualRubric.length>0&&<fieldset className="assessment-fields" disabled={busy||locked}><legend>Written responses</legend>{content.manualRubric.map(r=><label key={r.id}>{r.title} · {r.points} points<span className="dim">{r.description}</span><textarea maxLength={12000} value={responses[r.id]??''} onChange={e=>setResponses(old=>({...old,[r.id]:e.target.value}))}/></label>)}</fieldset>}
      {assignment.policy.hintsEnabled&&content.hints.length>0&&<details><summary>Hints and point charges</summary><ul className="assessment-hints">{content.hints.map((hint,index)=><li key={hint.id}><button className="btn" disabled={busy||locked} onClick={()=>void work(async()=>{const value=await schoolRequest<{text:string}>(path(`/workspaces/${workspace.id}/hints`),{method:'POST',body:{id:hint.id}});setHints(old=>({...old,[hint.id]:value.text}));setWorkspace(old=>old?{...old,hints:[...old.hints.filter(h=>h.hint_id!==hint.id),{hint_id:hint.id,penalty:hint.penalty}]}:old);})}>Hint {index+1} · {hint.penalty} point{hint.penalty===1?'':'s'}{workspace.hints.some(h=>h.hint_id===hint.id)?' · already charged':''}</button>{hints[hint.id]&&<p>{hints[hint.id]}</p>}</li>)}</ul></details>}
      <WorkspaceHistory key={workspace.id} school={school} workspace={workspace} locked={locked} onChanged={value=>{active=undefined;submitKey.current=undefined;practiceKey.current=undefined;received(value);}}/>
    </>:<><p>{assignment.policy.timeLimitMinutes?`Starting opens a timed session of ${assignment.policy.timeLimitMinutes} minutes.`:'Start your own workspace for this assignment.'} You may submit up to {assignment.policy.attemptLimit} attempt{assignment.policy.attemptLimit===1?'':'s'}.</p><div className="studio-actions"><button className="btn btn-primary" disabled={busy||closed} onClick={()=>void work(start)}>Start assignment</button><button className="btn" disabled={busy||closed} onClick={()=>void work(startShared)}>Start shared workspace</button></div></>}
    <details open><summary>Instructions and tasks</summary><div className="assessment-instructions"><Markdown blocks={parseMarkdown(content.instructions)}/></div><ol>{content.tasks.map(task=><li key={task.id}><strong>{task.title} · {task.points} points</strong><p>{task.description}</p></li>)}</ol>{content.attachments.map((a,index)=><p key={index}><a href={a.url} target="_blank" rel="noreferrer">{a.title}</a> · {a.alternative}</p>)}</details>
  </section>;
}
