import {useEffect,useState,type FormEvent} from 'react';
import {schoolRequest} from './client';

interface PrivacyDetails {
  profile:{id:string;display_name:string;email:string|null;revision:number};
  schools:{id:string;name:string;state:string;role:string;assessmentRetentionDays:number;auditRetentionDays:number;analyticsRetentionDays:number;assessmentRetentionHold:boolean;lastAdministrator:boolean;requiresMfa:boolean}[];
  canDelete:boolean;retained:string;
}
export function AccountPrivacy({onDeleted}:{onDeleted:()=>void}){
  const [open,setOpen]=useState(false);
  return <details className="learning-preferences" open={open} onToggle={e=>setOpen(e.currentTarget.open)}><summary>Account data and privacy</summary>{open&&<PrivacyControls onDeleted={onDeleted}/>}</details>;
}
function PrivacyControls({onDeleted}:{onDeleted:()=>void}){
  const [data,setData]=useState<PrivacyDetails>(),[error,setError]=useState(''),[busy,setBusy]=useState(false),[confirmation,setConfirmation]=useState(''),[understood,setUnderstood]=useState(false);
  async function load(){setBusy(true);setError('');try{setData(await schoolRequest<PrivacyDetails>('/account/privacy'));}catch(error){setError(error instanceof Error?error.message:'Privacy details could not be loaded.');}finally{setBusy(false);}}
  useEffect(()=>{void load();},[]);
  async function remove(event:FormEvent){event.preventDefault();if(!data||!understood||confirmation!=='DELETE MY ACCOUNT')return;setBusy(true);setError('');try{await schoolRequest('/account',{method:'DELETE',revision:data.profile.revision,body:{confirmation}});onDeleted();}catch(error){setError(error instanceof Error?error.message:'The account could not be deleted.');}finally{setBusy(false);}}
  return <section aria-label="Account privacy controls" aria-busy={busy}><h2>Your account data</h2>{error&&<p role="alert" className="school-error">{error} <button className="btn" disabled={busy} onClick={()=>void load()}>Reload privacy details</button></p>}{data&&<>
    <p>Download your profile, school memberships, saved work, comments, learning history and released assessment feedback. The export covers this account across every school on this installation, including removed enrollments.</p>
    <p>Your saved labs may contain passwords you typed in the simulator. Keep the downloaded file private. Downloads and local simulator saves remain on your device after account deletion.</p>
    <a className="btn" href="/api/v1/account/export" download="netforge-personal-data.jsonl">Download my account data</a>
    <p className="dim">The file contains one JSON record per line and a completion record with a checksum. Large exports stream directly to your browser. Feedback still follows each assignment’s release policy.</p>
    <h3>School retention policies</h3><div className="school-table-scroll"><table><thead><tr><th>School</th><th>Archived assessments</th><th>Analytics</th><th>Audit history</th></tr></thead><tbody>{data.schools.map(s=><tr key={s.id}><th scope="row">{s.name}{s.state==='removed'?' (membership removed)':''}</th><td>{s.assessmentRetentionHold?'Retention hold':s.assessmentRetentionDays+' days'}</td><td>{s.analyticsRetentionDays} days</td><td>{s.auditRetentionDays} days</td></tr>)}</tbody></table></div>
    <h3>Delete your account</h3><p>Deletion removes your name, email, sign-in identity, optional analytics and comment text; it revokes all sessions and memberships on this installation.</p><p>{data.retained}</p>
    {!data.canDelete&&<p className="school-notice">{data.schools.some(s=>s.lastAdministrator)?'Assign another active administrator in each school where you are the last administrator.':'Verify multi-factor school sign-in before deleting this staff account.'}</p>}
    <form className="school-form" onSubmit={e=>void remove(e)}><label className="school-checkbox"><input type="checkbox" checked={understood} disabled={busy||!data.canDelete} onChange={e=>setUnderstood(e.target.checked)}/>I understand which school records remain after deletion</label><label>Type DELETE MY ACCOUNT<input autoComplete="off" spellCheck={false} value={confirmation} disabled={busy||!data.canDelete} onChange={e=>setConfirmation(e.target.value)}/></label><button type="submit" className="btn" disabled={busy||!data.canDelete||!understood||confirmation!=='DELETE MY ACCOUNT'}>Delete my account from all schools</button></form>
  </>}</section>;
}
