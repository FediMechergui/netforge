import { useEffect,useRef,useState,type FormEvent } from 'react';
import { schoolPath,schoolRequest,requestKey,type Page } from './client';
import type { LabSummary,PublishedLab } from './content-types';
import { assessmentMessage,defaultPolicy,type Assignment,type AssignmentPolicy } from './assessment-types';

const localTime=(value:string|null)=>{if(!value)return '';const date=new Date(value);return new Date(date.getTime()-date.getTimezoneOffset()*60_000).toISOString().slice(0,16);};
export function AssignmentEditor({school,classId,assignment,onSaved,onCancel}:{school:string;classId:string;assignment?:Assignment;onSaved:(value:Assignment)=>void;onCancel:()=>void}){
  const [policy,setPolicy]=useState<AssignmentPolicy>(assignment?.policy??{...defaultPolicy}),[labs,setLabs]=useState<LabSummary[]>([]),[lab,setLab]=useState('');
  const [nextLabs,setNextLabs]=useState<string|null>(null),[versions,setVersions]=useState<PublishedLab[]>([]),[nextVersions,setNextVersions]=useState<string|null>(null);
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const retry=useRef<{body:string;key:string}>(),versionRequest=useRef(0);
  const path=(tail:string)=>schoolPath(school,tail);
  async function loadLabs(after?:string){const p=await schoolRequest<Page<LabSummary>>(path('/labs?limit=100'+(after?'&after='+after:'')));setLabs(old=>after?[...old,...p.items]:p.items);setNextLabs(p.next);}
  async function loadVersions(id:string,after?:string){const request=++versionRequest.current,p=await schoolRequest<Page<PublishedLab>>(path(`/labs/${id}/revisions?limit=100`+(after?'&after='+after:'')));if(request!==versionRequest.current)return;setVersions(old=>after?[...old,...p.items]:p.items);setNextVersions(p.next);}
  useEffect(()=>{void loadLabs().catch(e=>setError(assessmentMessage(e)));},[school]);
  async function save(event:FormEvent){event.preventDefault();setBusy(true);setError('');try{
    const serialized=JSON.stringify(policy);if(retry.current?.body!==serialized)retry.current={body:serialized,key:requestKey()};
    const saved=await schoolRequest<Assignment>(path(assignment?'/assignments/'+assignment.id:`/classes/${classId}/assignments`),{method:assignment?'PUT':'POST',body:policy,...(assignment?{revision:assignment.revision}:{key:retry.current.key})});onSaved(saved);
  }catch(e){setError(assessmentMessage(e));}finally{setBusy(false);}}
  const patch=(value:Partial<AssignmentPolicy>)=>setPolicy(old=>({...old,...value}));
  return <section className="school-section"><h3>{assignment?'Assignment settings':'Assign a published lab'}</h3>{error&&<p role="alert" className="school-error">{error}</p>}
    <form className="school-form" onSubmit={event=>void save(event)}><fieldset disabled={busy} className="assessment-fields">
      <label>Assignment title<input required maxLength={160} value={policy.title} onChange={e=>patch({title:e.target.value})}/></label>
      <div className="studio-fields"><label>Published lab<select aria-label="Published lab" value={lab} onChange={e=>{const id=e.target.value;setLab(id);setVersions([]);setNextVersions(null);patch({labRevisionId:id?'':assignment?.lab_revision_id??''});versionRequest.current++;if(id)void loadVersions(id).catch(error=>setError(assessmentMessage(error)));}}><option value="">{assignment?'Keep the assigned lab':'Choose a lab'}</option>{labs.filter(l=>l.published_revisions>0).map(l=><option key={l.id} value={l.id}>{l.title}</option>)}</select></label>
        <label>Published revision<select aria-label="Published revision" required value={policy.labRevisionId} onChange={e=>patch({labRevisionId:e.target.value})}><option value="" disabled>Choose a revision</option>{assignment&&!versions.some(v=>v.id===assignment.lab_revision_id)&&<option value={assignment.lab_revision_id}>Current assigned revision</option>}{versions.map(v=><option key={v.id} value={v.id}>Version {v.number} · {new Date(v.published_at).toLocaleDateString()}</option>)}</select></label></div>
      {(nextLabs||nextVersions)&&<div className="studio-actions">{nextLabs&&<button type="button" className="btn" onClick={()=>void loadLabs(nextLabs).catch(e=>setError(assessmentMessage(e)))}>More labs</button>}{nextVersions&&<button type="button" className="btn" onClick={()=>void loadVersions(lab,nextVersions).catch(e=>setError(assessmentMessage(e)))}>More revisions</button>}</div>}
      {assignment&&policy.labRevisionId!==assignment.lab_revision_id&&<p className="school-notice">Learners will start a workspace for this revision. Their earlier submissions and saved work remain in history.</p>}
      <div className="studio-fields">{(['opensAt','dueAt','closesAt'] as const).map((field,index)=><label key={field}>{['Opens','Due','Closes'][index]} (your local time)<input type="datetime-local" value={localTime(policy[field])} onChange={e=>patch({[field]:e.target.value?new Date(e.target.value).toISOString():null})}/></label>)}</div>
      <div className="studio-fields"><label>Attempts allowed<input type="number" required min={1} max={100} value={policy.attemptLimit} onChange={e=>patch({attemptLimit:Number(e.target.value)})}/></label>
        <label>Time limit (minutes, empty for untimed)<input type="number" min={1} max={1440} value={policy.timeLimitMinutes??''} onChange={e=>patch({timeLimitMinutes:e.target.value?Number(e.target.value):null})}/></label>
        <label>Gradebook uses<select aria-label="Gradebook uses" value={policy.scoreSelection} onChange={e=>patch({scoreSelection:e.target.value as AssignmentPolicy['scoreSelection']})}><option value="highest">Highest assessed score</option><option value="latest">Latest submitted attempt</option></select></label></div>
      <div className="studio-fields"><label>Feedback release<select aria-label="Feedback release" value={policy.feedback} onChange={e=>patch({feedback:e.target.value as AssignmentPolicy['feedback']})}><option value="immediate">After grading</option><option value="after-close">After the close time</option><option value="manual">When I release it</option></select></label>
        {(['hintsEnabled','liveFeedback','partialCredit','feedbackReleased','archived'] as const).map((field,index)=><label className="school-checkbox" key={field}><input type="checkbox" checked={policy[field]} onChange={e=>patch({[field]:e.target.checked})}/>{['Enable hints','Allow practice feedback','Partial credit per assertion','Release feedback now','Archive assignment'][index]}</label>)}</div>
      <details><summary>Penalties and time bonus</summary><div className="studio-fields">{(['attemptPenaltyPercent','latePenaltyPercent','timeBonusPercent'] as const).map((field,index)=><label key={field}>{['Penalty per extra attempt (%)','Late submission penalty (%)','Maximum early completion bonus (%)'][index]}<input type="number" required min={0} max={field==='timeBonusPercent'?20:100} step="0.1" value={policy[field]} onChange={e=>patch({[field]:Number(e.target.value)})}/></label>)}</div><p className="dim">Penalties use total available points. The time bonus decreases with elapsed time and requires a time limit. A hint is charged once per workspace.</p></details>
      <p className="dim">Challenge exams require one attempt, a time limit, and both hints and practice feedback disabled. The timer starts when the learner first opens a workspace.</p>
      <div className="studio-actions"><button className="btn btn-primary" type="submit">{assignment?'Save assignment':'Create assignment'}</button><button className="btn" type="button" onClick={onCancel}>Cancel</button></div>
    </fieldset></form>
  </section>;
}
