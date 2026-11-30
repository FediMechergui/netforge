import { useEffect,useRef,useState } from 'react';
import { requestKey,schoolPath,schoolRequest,type Page } from './client';
import type { Assignment } from './assessment-types';

export function pendingLtiLaunch():{school:string;id:string}|undefined{
  const params=new URLSearchParams(window.location.search),school=params.get('school'),id=params.get('lti');
  return school&&id&&[school,id].every(value=>/^[0-9a-f-]{36}$/i.test(value))?{school,id}:undefined;
}
interface Launch {id:string;class_id:string;assignment_id:string|null;message_type:string;connection_name:string;deep_link:{multiple:boolean}|null}
export function LtiLaunchPanel({school,id,onOpen,onFinished}:{school:string;id:string;onOpen:(classId:string,assignment?:string)=>Promise<void>;onFinished:()=>void}){
  const [launch,setLaunch]=useState<Launch>(),[items,setItems]=useState<Assignment[]>([]),[selected,setSelected]=useState<string[]>([]),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const callbacks=useRef({onOpen,onFinished});callbacks.current={onOpen,onFinished};const retry=useRef<{selection:string;key:string}>();
  const path=(tail:string)=>schoolPath(school,tail);
  async function choices(classId:string,signal?:AbortSignal){const all:Assignment[]=[];let after:string|null=null;do{const page:Page<Assignment>=await schoolRequest(path(`/classes/${classId}/assignments?limit=100`+(after?'&after='+after:'')),{signal});all.push(...page.items.filter(item=>!item.archived));after=page.next;}while(after);return all;}
  useEffect(()=>{const controller=new AbortController();setBusy(true);void(async()=>{
    try{const value=await schoolRequest<Launch>(path('/lms/launches/'+id),{signal:controller.signal});if(controller.signal.aborted)return;setLaunch(value);
      if(value.message_type==='LtiResourceLinkRequest'){await callbacks.current.onOpen(value.class_id,value.assignment_id??undefined);if(!controller.signal.aborted)callbacks.current.onFinished();}
      else{const all=await choices(value.class_id,controller.signal);if(!controller.signal.aborted)setItems(all);}
    }catch(error){if(!controller.signal.aborted)setError(error instanceof Error?error.message:'The LMS launch could not finish.');}finally{if(!controller.signal.aborted)setBusy(false);}
  })();return()=>controller.abort();},[school,id]);
  async function send(ids:string[]){
    setBusy(true);setError('');try{
      const selection=JSON.stringify(ids);if(retry.current?.selection!==selection)retry.current={selection,key:requestKey()};
      const result=await schoolRequest<{url:string;jwt:string}>(path(`/lms/launches/${id}/select`),{method:'POST',key:retry.current.key,body:{assignments:ids}});
      const form=document.createElement('form');form.method='POST';form.action=result.url;form.target='_top';
      const input=document.createElement('input');input.type='hidden';input.name='JWT';input.value=result.jwt;form.append(input);document.body.append(form);form.submit();
    }catch(error){setError(error instanceof Error?error.message:'The LMS selection could not be returned.');setBusy(false);}
  }
  return <section className="school-section" aria-label="LMS assignment selection" aria-busy={busy}><h2>{launch?.message_type==='LtiDeepLinkingRequest'?'Choose assignments for your LMS':'Opening your LMS assignment'}</h2>
    {error&&<p role="alert" className="school-error">{error}</p>}
    {launch?.message_type==='LtiDeepLinkingRequest'&&<><p>{launch.connection_name} · Choose {launch.deep_link?.multiple?'up to 20 assignments':'one assignment'} from this course. Each link opens in a new window.</p>
      <fieldset disabled={busy}><legend>Published course assignments</legend>{items.map(item=><label key={item.id} className="school-checkbox"><input type="checkbox" checked={selected.includes(item.id)} onChange={event=>setSelected(old=>event.target.checked?(launch.deep_link?.multiple?[...old,item.id].slice(0,20):[item.id]):old.filter(id=>id!==item.id))}/>{item.title}</label>)}{!items.length&&<p>Create an assignment in this class, then refresh these choices.</p>}</fieldset>
      <div className="studio-actions"><button className="btn btn-primary" disabled={busy||!selected.length} onClick={()=>void send(selected)}>Add selected assignments to LMS</button><button className="btn" disabled={busy} onClick={()=>void send([])}>Return without a selection</button>
        <button className="btn" disabled={busy} onClick={()=>void callbacks.current.onOpen(launch.class_id).catch(error=>setError(String(error)))}>Manage class assignments</button>
        <button className="btn" disabled={busy} onClick={()=>{setBusy(true);void choices(launch.class_id).then(items=>{setItems(items);setSelected(old=>old.filter(id=>items.some(item=>item.id===id)));}).catch(error=>setError(String(error))).finally(()=>setBusy(false));}}>Refresh choices</button></div>
    </>}
    {error&&<button className="btn" onClick={onFinished}>Continue to classroom</button>}
  </section>;
}
