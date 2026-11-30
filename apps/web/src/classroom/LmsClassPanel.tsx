import { useEffect,useState } from 'react';
import { requestKey,schoolPath,schoolRequest } from './client';
import { LmsGradeDelivery,type LmsResource } from './LmsGradeDelivery';

interface ClassLms {context:{id:string;registration_id:string;name:string;enabled:boolean;names_url:string|null}|null;resources:LmsResource[]}
interface Preview {id:string;blocked:boolean;expiresAt:string;changes:{subject:string;name:string;action:string;role:string;blocked?:string}[]}
export function LmsClassPanel({school,classId,onChanged}:{school:string;classId:string;onChanged:()=>Promise<void>}){
  const [connection,setConnection]=useState<ClassLms>(),[preview,setPreview]=useState<Preview>(),[remove,setRemove]=useState(false);
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');const path=(tail='')=>schoolPath(school,`/classes/${classId}/lms${tail}`);
  useEffect(()=>{const controller=new AbortController();void schoolRequest<ClassLms>(path(),{signal:controller.signal}).then(setConnection).catch(error=>{if(!controller.signal.aborted)setError(error instanceof Error?error.message:'The LMS connection could not be loaded.');});return()=>controller.abort();},[school,classId]);
  async function work(action:()=>Promise<void>){setBusy(true);setError('');setNotice('');try{await action();}catch(error){setError(error instanceof Error?error.message:'The LMS action could not finish.');}finally{setBusy(false);}}
  if(!connection?.context&&!error)return null;
  return <section className="school-section" aria-label="Class LMS tools" aria-busy={busy}><h2>LMS roster</h2>
    {error&&<p role="alert" className="school-error">{error}</p>}{notice&&<p role="status" className="school-notice">{notice}</p>}
    {connection?.context&&<><p>{connection.context.name}{connection.context.enabled?'':' · disabled'}</p><p>Preview the LMS roster before applying changes. Manually enrolled members and the class owner are preserved when removing absent LMS members.</p>
      <button className="btn" disabled={busy} onClick={()=>void work(async()=>{setConnection(await schoolRequest<ClassLms>(path()));setNotice('LMS connection and grade links refreshed.');})}>Refresh LMS connection</button>
      <button className="btn" disabled={busy||!connection.context.enabled||!connection.context.names_url} onClick={()=>void work(async()=>{setPreview(await schoolRequest<Preview>(path('/roster-preview'),{method:'POST',body:{}}));setRemove(false);})}>Preview LMS roster</button>
      {!connection.context.names_url&&<p className="dim">Open this course from your LMS with roster access enabled to make synchronization available.</p>}
      {preview&&<><p>{preview.changes.filter(change=>change.action==='add').length} additions · {preview.changes.filter(change=>change.action==='restore'||change.action==='role').length} changes · {preview.changes.filter(change=>change.action==='remove').length} possible removals. Preview expires {new Date(preview.expiresAt).toLocaleTimeString()}.</p>
        <div className="school-table-scroll"><table><thead><tr><th scope="col">Member</th><th scope="col">Role</th><th scope="col">Change</th></tr></thead><tbody>{preview.changes.map(change=><tr key={change.subject}><th scope="row">{change.name}</th><td>{change.role}</td><td>{change.blocked??({add:'Add',restore:'Restore enrollment',role:'Change class role',keep:'Keep',remove:'Remove if selected below'}[change.action]??change.action)}</td></tr>)}</tbody></table></div>
        {preview.blocked&&<p role="alert">A school administrator must resolve the listed account restrictions before this roster can be applied.</p>}
        <label className="school-checkbox"><input type="checkbox" checked={remove} disabled={busy} onChange={event=>setRemove(event.target.checked)}/>Remove LMS-managed members who are missing or inactive in the LMS</label>
        <button className="btn btn-primary" disabled={busy||preview.blocked} onClick={()=>void work(async()=>{const result=await schoolRequest<{enrolled:number;removed:number}>(path('/roster-apply'),{method:'POST',key:requestKey(),body:{previewId:preview.id,removeMissing:remove}});setPreview(undefined);await onChanged();setNotice(`Roster synchronized: ${result.enrolled} active memberships, ${result.removed} removed.`);})}>Apply reviewed LMS roster</button>
      </>}
    </>}
    {connection?.context&&connection.resources.map(resource=><LmsGradeDelivery key={resource.id} school={school} resource={resource} enabled={connection.context!.enabled}/>)}
  </section>;
}
