import { useEffect,useState } from 'react';
import { schoolPath,schoolRequest } from './client';

export function ScormSettings({school}:{school:string}){
  const [value,setValue]=useState(''),[revision,setRevision]=useState(1),[busy,setBusy]=useState(true),[error,setError]=useState(''),[notice,setNotice]=useState('');
  const path=schoolPath(school,'/scorm/settings');
  async function load(signal?:AbortSignal){const result=await schoolRequest<{origins:string[];revision:number}>(path,{signal});if(!signal?.aborted){setValue(result.origins.join('\n'));setRevision(result.revision);}}
  useEffect(()=>{const controller=new AbortController();setBusy(true);void load(controller.signal).catch(error=>{if(!controller.signal.aborted)setError(String(error));}).finally(()=>{if(!controller.signal.aborted)setBusy(false);});return()=>controller.abort();},[school]);
  async function work(action:()=>Promise<void>){setBusy(true);setError('');setNotice('');try{await action();}catch(error){setError(error instanceof Error?error.message:'SCORM settings could not be saved.');}finally{setBusy(false);}}
  return <details className="school-section"><summary>Legacy SCORM settings</summary><p>Approve the LMS origins that may receive learner completion and scores from exported SCORM 1.2 packages. Removing an origin stops future launches and grade returns for that LMS.</p>
    {error&&<p className="school-error" role="alert">{error}</p>}{notice&&<p className="school-notice" role="status">{notice}</p>}
    <form className="school-form" onSubmit={event=>{event.preventDefault();void work(async()=>{const result=await schoolRequest<{origins:string[];revision:number}>(path,{method:'PUT',revision,body:{origins:value.split(/\s+/).filter(Boolean)}});setValue(result.origins.join('\n'));setRevision(result.revision);setNotice('Approved SCORM origins saved.');});}}>
      <label>Approved SCORM LMS origins<textarea aria-label="Approved SCORM LMS origins" value={value} maxLength={40000} disabled={busy} onChange={event=>setValue(event.target.value)} placeholder="https://lms.school.example"/></label>
      <p className="dim">One origin per line, without a path. Production requires HTTPS. Leave this empty to disable SCORM connections. The legacy package requires school sign-in and enrollment; it does not link LMS identities automatically.</p>
      <div className="studio-actions"><button className="btn btn-primary" disabled={busy}>Save SCORM settings</button><button className="btn" type="button" disabled={busy} onClick={()=>void work(()=>load())}>Refresh SCORM settings</button></div>
    </form>
  </details>;
}
