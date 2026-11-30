import { useEffect,useState,type FormEvent } from 'react';
import { requestKey,schoolPath,schoolRequest,type Page } from './client';

interface Invitation {id:string;role:'student'|'instructor';expires_at:string;max_uses:number;uses:number;revoked_at:string|null}
const pendingKey='netforge.classroom.invitation';
export function pendingInvitation():string|undefined{
  const fromUrl=new URLSearchParams(window.location.search).get('invite');
  let token=fromUrl;
  try{
    token??=sessionStorage.getItem(pendingKey);
    if(token&&/^[A-Za-z0-9_-]{43}$/.test(token)){
      sessionStorage.setItem(pendingKey,token);
      if(fromUrl)window.history.replaceState(null,'','/classroom');
    }
  }catch{ /* The URL still carries the invitation when session storage is unavailable. */ }
  return token&&/^[A-Za-z0-9_-]{43}$/.test(token)?token:undefined;
}
export function clearPendingInvitation():void{try{sessionStorage.removeItem(pendingKey);}catch{ /* Storage can be disabled. */ }}

export function JoinInvitation({token,user,onJoined,onDismiss}:{token:string;user:string;onJoined:(tenant:string)=>Promise<void>;onDismiss:()=>void}){
  const [preview,setPreview]=useState<{school:string;className:string;role:string;expiresAt:string}>(),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  useEffect(()=>{const controller=new AbortController();setPreview(undefined);setError('');void schoolRequest<typeof preview>('/invitations/'+token,{signal:controller.signal}).then(setPreview).catch(e=>{if(e instanceof Error&&e.name!=='AbortError')setError(e.message);});return()=>controller.abort();},[token,user]);
  async function join(){setBusy(true);setError('');try{const result=await schoolRequest<{tenantId:string;classId:string}>('/invitations/accept',{method:'POST',body:{token}});await onJoined(result.tenantId);}catch(e){setError(e instanceof Error?e.message:'The class could not be joined.');}finally{setBusy(false);}}
  return <section className="school-notice" aria-label="Class invitation"><h2>Class invitation</h2>
    {error&&<p role="alert">{error}</p>}
    {preview?<><p>Join <strong>{preview.className}</strong> at <strong>{preview.school}</strong> as {preview.role==='instructor'?'an instructor':'a student'}.</p><p>Expires {new Date(preview.expiresAt).toLocaleString()}.</p><button className="btn btn-primary" disabled={busy} onClick={()=>void join()}>Join class</button></>:!error&&<p role="status">Checking the invitation…</p>}
    <button className="btn btn-ghost" disabled={busy} onClick={onDismiss}>Dismiss invitation</button>
  </section>;
}

export function ClassInvitations({school,classId,administrator}:{school:string;classId:string;administrator:boolean}){
  const [items,setItems]=useState<Invitation[]>([]),[next,setNext]=useState<string|null>(null),[error,setError]=useState(''),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false),[link,setLink]=useState('');
  const endpoint=schoolPath(school,`/classes/${classId}/invitations`);
  async function load(after?:string,signal?:AbortSignal){const result=await schoolRequest<Page<Invitation>>(endpoint+(after?'?after='+after:''),{signal});setItems(old=>after?[...old,...result.items]:result.items);setNext(result.next);}
  useEffect(()=>{const controller=new AbortController();setLink('');setNotice('');void load(undefined,controller.signal).catch(e=>{if(e instanceof Error&&e.name!=='AbortError')setError(e.message);});return()=>controller.abort();},[school,classId]);
  async function create(event:FormEvent<HTMLFormElement>){
    event.preventDefault();const data=new FormData(event.currentTarget);setBusy(true);setError('');setNotice('');
    try{
      const result=await schoolRequest<{token:string}>(endpoint,{method:'POST',key:requestKey(),body:{role:String(data.get('role')),maxUses:Number(data.get('maxUses')),validDays:Number(data.get('validDays'))}});
      setLink(`${window.location.origin}/classroom?invite=${result.token}`);await load();setNotice('Invitation created. Share the link with the intended class members.');
    }catch(e){setError(e instanceof Error?e.message:'The invitation could not be created.');}finally{setBusy(false);}
  }
  async function revoke(id:string){setBusy(true);setError('');try{await schoolRequest(endpoint+'/'+id,{method:'DELETE'});await load();setLink('');setNotice('Invitation revoked. Existing class enrollments are unchanged.');}catch(e){setError(e instanceof Error?e.message:'The invitation could not be revoked.');}finally{setBusy(false);}}
  return <section className="school-section" aria-labelledby="class-invitation-title"><h2 id="class-invitation-title">Invite class members</h2>
    <p>Members sign in with a school account before accepting. A revoked school membership cannot be restored with an invitation.</p>
    {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
    <form className="school-inline-form" onSubmit={event=>void create(event)}>
      <label>Invitation role<select aria-label="Invitation role" name="role"><option value="student">Student</option>{administrator&&<option value="instructor">Instructor</option>}</select></label>
      <label>Maximum members<input type="number" name="maxUses" min={1} max={500} defaultValue={1} required/></label>
      <label>Valid for days<input type="number" name="validDays" min={1} max={30} defaultValue={7} required/></label>
      <button className="btn" type="submit" disabled={busy}>Create invitation</button>
    </form>
    {link&&<div className="school-form"><label>Invitation link<input value={link} readOnly onFocus={event=>event.currentTarget.select()}/></label><button className="btn" onClick={()=>{void navigator.clipboard.writeText(link).then(()=>setNotice('Invitation link copied.')).catch(()=>setNotice('Select the invitation link and copy it.'));}}>Copy invitation link</button></div>}
    <ol className="school-invitations">{items.map((item,index)=><li key={item.id}><span>{item.role==='instructor'?'Instructor':'Student'} · {item.uses} of {item.max_uses} joined · expires {new Date(item.expires_at).toLocaleString()}{item.revoked_at?' · revoked':''}</span>{!item.revoked_at&&<button className="btn btn-ghost" disabled={busy} aria-label={`Revoke invitation ${index+1}`} onClick={()=>void revoke(item.id)}>Revoke</button>}</li>)}</ol>
    {next&&<button className="btn" disabled={busy} onClick={()=>{void load(next).catch(e=>setError(e instanceof Error?e.message:'Could not load invitations.'));}}>More invitations</button>}
  </section>;
}
