import { useEffect,useState } from 'react';
import { schoolPath,schoolRequest,type Page } from './client';

export interface LmsResource {id:string;title:string;lineitem_url:string|null;scopes:string[];automatic_grades:boolean;sync_error:string|null}
interface Delivery {id:string;display_name:string;status:string;attempts:number;last_error:string|null;score_time:string;payload:{scoreGiven:number}}
const messages:Record<string,string>={lti_authorization_changed:'Instructor access changed. An authorized instructor can retry the current grades.',lti_grades_unavailable:'Review the LMS connection and score-service permission.',grade_withheld_or_replaced:'Feedback is withheld or a newer link replaced this update.',lms_membership_changed:'The learner’s LMS enrollment changed.',retry_limit:'The LMS could not accept this grade after five attempts.'};
const failure=(code:string)=>messages[code]??(code.startsWith('http_')?'The LMS did not accept this delivery. Check its availability and retry current grades.':'Check the LMS connection and retry current grades.');
export function LmsGradeDelivery({school,resource,enabled}:{school:string;resource:LmsResource;enabled:boolean}){
  const [automatic,setAutomatic]=useState(resource.automatic_grades),[busy,setBusy]=useState(false),[notice,setNotice]=useState(''),[error,setError]=useState('');
  const [items,setItems]=useState<Delivery[]>([]),[next,setNext]=useState<string|null>(null),[before,setBefore]=useState<string>(),[refresh,setRefresh]=useState(0);
  const path=(tail:string)=>schoolPath(school,`/lms/resources/${resource.id}${tail}`),available=enabled&&!!resource.lineitem_url&&resource.scopes.includes('https://purl.imsglobal.org/spec/lti-ags/scope/score');
  const pending=items.some(item=>item.status==='queued'||item.status==='leased');
  useEffect(()=>setAutomatic(resource.automatic_grades),[resource.automatic_grades]);
  useEffect(()=>{const controller=new AbortController();void schoolRequest<Page<Delivery>>(path('/deliveries'+(before?'?before='+before:'')),{signal:controller.signal}).then(page=>{setItems(page.items);setNext(page.next);}).catch(error=>{if(!controller.signal.aborted)setError(error instanceof Error?error.message:'Delivery history could not be loaded.');});return()=>controller.abort();},[school,resource.id,before,refresh]);
  useEffect(()=>{if(!pending&&!automatic)return;const timer=setInterval(()=>setRefresh(value=>value+1),pending?2500:5000);return()=>clearInterval(timer);},[pending,automatic]);
  async function work(action:()=>Promise<void>){setBusy(true);setError('');setNotice('');try{await action();setRefresh(value=>value+1);}catch(error){setError(error instanceof Error?error.message:'The LMS grade operation could not finish.');}finally{setBusy(false);}}
  async function send(){let after:string|null=null,queued=0,pending=0,unmapped=0,unchanged=0;do{
    const result: {queued:number;retried:number;pending:number;unmapped:number;unchanged:number;withheld:boolean;next:string|null}=await schoolRequest(path('/grades'),{method:'POST',body:{...(after?{after}:{}),retryFailed:true}});
    if(result.withheld){setNotice('Grades remain internal until this assignment’s feedback is released.');return;}
    queued+=result.queued+result.retried;pending+=result.pending;unmapped+=result.unmapped;unchanged+=result.unchanged;after=result.next;
  }while(after);setBefore(undefined);setNotice(`${queued} queued for delivery · ${unchanged} unchanged · ${pending} awaiting grading · ${unmapped} without an LMS identity.`);}
  return <fieldset className="school-section lms-grade-return" aria-busy={busy}><legend>Grade return · {resource.title}</legend>
    {error&&<p role="alert" className="school-error">{error}</p>}{notice&&<p role="status" className="school-notice">{notice}</p>}
    {resource.sync_error&&<p className="school-notice">{failure(resource.sync_error)}</p>}
    <p>Only released, fully reviewed scores are sent. The assignment’s highest or latest attempt policy applies, including instructor overrides and penalties.</p>
    {!available&&<p className="dim">Enable score return in the LMS, then open this assignment’s LMS resource link to connect its gradebook column.</p>}
    <label className="school-checkbox"><input type="checkbox" checked={automatic} disabled={busy||!available&&!automatic} onChange={event=>{const checked=event.target.checked,previous=automatic;setAutomatic(checked);void work(async()=>{try{await schoolRequest(path('/automatic-grades'),{method:'PUT',body:{enabled:checked}});}catch(error){setAutomatic(previous);throw error;}setNotice(checked?'Released grade changes will be returned automatically.':'Automatic grade return is off.');});}}/>Automatically return released grade changes</label>
    <div className="studio-actions"><button className="btn" disabled={busy||!available} onClick={()=>void work(send)}>Send or retry released grades</button><button className="btn" disabled={busy} onClick={()=>{setBefore(undefined);setRefresh(value=>value+1);}}>Refresh latest deliveries</button></div>
    {items.length?<div className="school-table-scroll" tabIndex={0} role="region" aria-label="LMS grade delivery history"><table className="lms-deliveries"><thead><tr><th scope="col">Learner</th><th scope="col">Grade</th><th scope="col">Delivery</th><th scope="col">Updated</th></tr></thead><tbody>{items.map(item=><tr key={item.id}><th scope="row">{item.display_name}</th><td>{item.payload.scoreGiven}%</td><td>{{queued:'Waiting to send',leased:'Sending',delivered:'Delivered',failed:'Needs attention',superseded:'Replaced or withheld'}[item.status]??item.status}{item.last_error&&<p className="dim">{failure(item.last_error)}</p>}</td><td>{new Date(item.score_time).toLocaleString()}</td></tr>)}</tbody></table></div>:<p>No grades have been returned for this LMS link yet.</p>}
    {next&&<button className="btn" disabled={busy} onClick={()=>setBefore(next)}>Older deliveries</button>}
  </fieldset>;
}
