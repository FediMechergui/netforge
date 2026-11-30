import { useEffect,useRef,useState } from 'react';
import { schoolPath,schoolRequest,type Page } from './client';
import { assessmentMessage,type Assignment,type StudentLab,type SubmissionSummary } from './assessment-types';
import { AssignmentEditor } from './AssignmentEditor';
import { AssignmentWorkspace } from './AssignmentWorkspace';
import { SubmissionResult } from './SubmissionResult';
import { Gradebook } from './Gradebook';
import { ClassroomWorkspaces } from './ClassroomWorkspaces';
import { ScormExport } from './ScormExport';

export function Assignments({school,user,classId,canManage}:{school:string;user:string;classId:string;canManage:boolean}){
  const [items,setItems]=useState<Assignment[]>([]),[next,setNext]=useState<string|null>(null),[selected,setSelected]=useState<Assignment>(),[content,setContent]=useState<StudentLab>();
  const [editing,setEditing]=useState(false),[creating,setCreating]=useState(false),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  const [submissions,setSubmissions]=useState<SubmissionSummary[]>([]),[nextSubmissions,setNextSubmissions]=useState<string|null>(null),[resultId,setResultId]=useState(''),[gradebookRevision,setGradebookRevision]=useState(0);
  const remembered=`netforge.assignment.selection.${school}:${user}:${classId}`,path=(tail:string)=>schoolPath(school,tail);
  const selection=useRef(0),selectedId=useRef<string>();
  async function work(action:()=>Promise<void>){setBusy(true);setError('');try{await action();}catch(e){setError(assessmentMessage(e));}finally{setBusy(false);}}
  async function load(after?:string){const page=await schoolRequest<Page<Assignment>>(path(`/classes/${classId}/assignments`+(after?'?after='+after:'')));setItems(old=>after?[...old,...page.items]:page.items);setNext(page.next);}
  async function attempts(id:string,after?:string){const page=await schoolRequest<Page<SubmissionSummary>>(path(`/assignments/${id}/submissions`+(after?'?after='+after:'')));if(selectedId.current!==id)return;setSubmissions(old=>after?[...old,...page.items]:page.items);setNextSubmissions(page.next);}
  async function open(id:string){
    const request=++selection.current;selectedId.current=id;
    try{
      const [assignment,attempts,value]=await Promise.all([schoolRequest<Assignment>(path('/assignments/'+id)),schoolRequest<Page<SubmissionSummary>>(path(`/assignments/${id}/submissions`)),schoolRequest<{content:StudentLab}>(path(`/assignments/${id}/content`))]);
      if(request!==selection.current)return;if(assignment.class_id!==classId)throw new Error('Choose an assignment from this class.');
      setSelected(assignment);setContent(value.content);setSubmissions(attempts.items);setNextSubmissions(attempts.next);setCreating(false);setEditing(false);setResultId('');sessionStorage.setItem(remembered,id);
    }catch(error){if(request===selection.current)throw error;}
  }
  useEffect(()=>{let mounted=true;void work(async()=>{await load();const previous=sessionStorage.getItem(remembered);if(previous&&mounted)await open(previous);});return()=>{mounted=false;selection.current++;selectedId.current=undefined;};},[school,user,classId]);
  function saved(value:Assignment){setCreating(false);setEditing(false);void work(async()=>{await load();await open(value.id);});}
  return <section className="school-section assessments" aria-busy={busy}><div className="assessment-heading"><h2>Assignments</h2>{canManage&&<button className="btn btn-primary" disabled={busy} onClick={()=>{setCreating(true);setEditing(false);setSelected(undefined);setContent(undefined);setResultId('');}}>Assign a lab</button>}</div>
    {error&&<p role="alert" className="school-error">{error}</p>}
    <ul className="school-classes">{items.map(item=><li key={item.id}><div><h3><button className="school-text-button" aria-current={selected?.id===item.id?'true':undefined} onClick={()=>void work(()=>open(item.id))}>{item.title}</button></h3><p>{item.policy.dueAt?'Due '+new Date(item.policy.dueAt).toLocaleString():'No due date'} · {item.policy.attemptLimit} attempt{item.policy.attemptLimit===1?'':'s'}{item.policy.timeLimitMinutes?` · ${item.policy.timeLimitMinutes} minutes`:''}</p></div><span className="chip">{item.archived?'Archived':item.policy.opensAt&&Date.now()<Date.parse(item.policy.opensAt)?'Upcoming':item.policy.closesAt&&Date.now()>=Date.parse(item.policy.closesAt)?'Closed':'Open'}</span></li>)}</ul>
    {!items.length&&!busy&&<p>{canManage?'Publish a lab in the studio, then assign it here.':'Your instructor has not assigned a lab to this class yet.'}</p>}{next&&<button className="btn" disabled={busy} onClick={()=>void work(()=>load(next))}>More assignments</button>}
    {creating&&<AssignmentEditor key="new" school={school} classId={classId} onSaved={saved} onCancel={()=>setCreating(false)}/>}
    {selected&&<div className="assessment-detail"><h2>{selected.title}</h2>
      {selected.can_manage&&<div className="studio-actions"><button className="btn" onClick={()=>setEditing(!editing)}>{editing?'Close settings':'Edit assignment settings'}</button><button className="btn" disabled={busy} onClick={()=>void work(async()=>{await attempts(selected.id);setGradebookRevision(n=>n+1);})}>Refresh submissions</button></div>}
      {editing&&<AssignmentEditor key={'editor:'+selected.id+':'+selected.revision} school={school} classId={classId} assignment={selected} onSaved={saved} onCancel={()=>setEditing(false)}/>}
      {!selected.can_manage&&content&&<AssignmentWorkspace key={'learner:'+selected.id+':'+selected.lab_revision_id} school={school} user={user} assignment={selected} content={content} onSubmitted={id=>{setResultId(id);void work(()=>attempts(selected.id));}}/>}
      {selected.can_manage&&<Gradebook key={'gradebook:'+selected.id+':'+gradebookRevision} school={school} assignment={selected.id} onOpen={setResultId}/>}
      {selected.can_manage&&<ClassroomWorkspaces key={'workspaces:'+selected.id+':'+selected.revision} school={school} assignment={selected}/>}
      {selected.can_manage&&<ScormExport key={'scorm:'+selected.id} school={school} assignment={selected.id}/>}
      <section className="school-section"><h3>{selected.can_manage?'All submitted attempts':'Your submitted attempts'}</h3><ul className="school-roster">{submissions.map(s=><li key={s.id}><span>{selected.can_manage?s.display_name+' · ':''}Attempt {s.attempt} · {new Date(s.submitted_at).toLocaleString()} · {s.status==='leased'?'grading':s.status}</span><button className="btn" onClick={()=>setResultId(s.id)}>View attempt {s.attempt}{selected.can_manage?' by '+s.display_name:''}</button></li>)}</ul>{submissions.length===0&&<p>No submissions yet.</p>}
        {nextSubmissions&&<button className="btn" disabled={busy} onClick={()=>void work(()=>attempts(selected.id,nextSubmissions))}>More submissions</button>}
      </section>
      {resultId&&<SubmissionResult key={resultId} school={school} id={resultId} onChanged={()=>setGradebookRevision(n=>n+1)}/>}
    </div>}
  </section>;
}
