import { useRef,useState } from 'react';
import { requestKey,schoolPath,schoolRequest } from './client';
import { downloadSchoolFile } from './assessment-types';

interface Preview {id:string;blocked:boolean;expiresAt:string;changes:{userId:string;name:string;role:string;externalId:string|null;action:string;blocked?:string}[]}
export function RosterCsv({school,classId,archived,onChanged}:{school:string;classId:string;archived:boolean;onChanged:()=>Promise<void>}){
  const [csv,setCsv]=useState(''),[preview,setPreview]=useState<Preview>(),[removeMissing,setRemoveMissing]=useState(false);
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
  const retry=useRef<{signature:string;key:string}>(),path=(tail:string)=>schoolPath(school,`/classes/${classId}/roster-${tail}`);
  async function work(action:()=>Promise<void>){setBusy(true);setError('');setNotice('');try{await action();}catch(error){setError(error instanceof Error?error.message:'The roster operation could not finish.');}finally{setBusy(false);}}
  function changed(value:string){setCsv(value);setPreview(undefined);setRemoveMissing(false);retry.current=undefined;}
  async function apply(){
    if(!preview)return;const signature=preview.id+':'+removeMissing;if(retry.current?.signature!==signature)retry.current={signature,key:requestKey()};
    const result=await schoolRequest<{saved:number;removed:number}>(path('apply'),{method:'POST',key:retry.current.key,body:{previewId:preview.id,removeMissing}});
    setPreview(undefined);retry.current=undefined;await onChanged();setNotice(`CSV roster applied: ${result.saved} memberships added or updated, ${result.removed} removed.`);
  }
  return <details className="school-section"><summary>Import or export a CSV roster</summary>
    <p>Import existing school accounts using their stable user IDs. Names are for reference; importing does not rename accounts or grant school roles. Existing external identifiers are preserved.</p>
    {error&&<p className="school-error" role="alert">{error}</p>}{notice&&<p className="school-notice" role="status">{notice}</p>}
    <button className="btn" disabled={busy} onClick={()=>void work(async()=>{const result=await schoolRequest<{csv:string}>(path('export'));downloadSchoolFile('class-roster-'+classId+'.csv',result.csv,'text/csv;charset=utf-8');setNotice('Active class roster downloaded.');})}>Download active roster CSV</button>
    {!archived&&<><p>Headers: <code>user_id,external_id,role,display_name</code>. Use student or instructor as the class role. Limit: 1,000 members and 1 MiB. Empty external IDs retain any existing mapping.</p>
      <form className="school-form" onSubmit={event=>{event.preventDefault();void work(async()=>{setPreview(await schoolRequest<Preview>(path('preview'),{method:'POST',body:{csv}}));setRemoveMissing(false);retry.current=undefined;});}}>
        <label>Choose roster CSV<input type="file" accept=".csv,text/csv" disabled={busy} onChange={event=>{const file=event.target.files?.[0];event.target.value='';if(file)void work(async()=>{if(file.size>1024*1024)throw new Error('The roster file exceeds 1 MiB.');changed(new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer()));});}}/></label>
        <label>Roster CSV<textarea aria-label="Roster CSV" spellCheck={false} value={csv} maxLength={1024*1024} disabled={busy} onChange={event=>changed(event.target.value)} placeholder="user_id,external_id,role,display_name"/></label>
        <button className="btn" disabled={busy||!csv} type="submit">Preview CSV roster</button>
      </form>
      {preview&&<section className="school-section" aria-label="CSV roster preview"><h3>Review roster changes</h3><p>This preview expires at {new Date(preview.expiresAt).toLocaleTimeString()}. No memberships have changed.</p>
        {preview.blocked&&<p className="school-error" role="alert">Resolve the blocked rows, then preview the corrected CSV.</p>}
        <div className="school-table-scroll" tabIndex={0} role="region" aria-label="Proposed roster changes"><table><thead><tr><th scope="col">Member</th><th scope="col">Class role</th><th scope="col">External ID</th><th scope="col">Change</th></tr></thead><tbody>{preview.changes.map(change=><tr key={change.userId}><th scope="row">{change.name}</th><td>{change.role}</td><td>{change.externalId??'None'}</td><td>{{add:'Add',restore:'Restore',update:'Update',keep:'Unchanged',remove:'Remove if selected',preserve:'Preserve owner or LMS enrollment'}[change.action]??change.action}{change.blocked&&<p className="school-error">{change.blocked}</p>}</td></tr>)}</tbody></table></div>
        {preview.changes.some(change=>change.action==='remove')&&<label className="school-checkbox"><input type="checkbox" checked={removeMissing} disabled={busy} onChange={event=>setRemoveMissing(event.target.checked)}/>Remove absent class members, preserving the owner and LMS-managed enrollments</label>}
        <div className="studio-actions"><button className="btn btn-primary" disabled={busy||preview.blocked} onClick={()=>void work(apply)}>Apply reviewed CSV roster</button><button className="btn" disabled={busy} onClick={()=>setPreview(undefined)}>Discard preview</button></div>
      </section>}
    </>}
  </details>;
}
