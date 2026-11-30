import { useEffect,useState,type FormEvent } from 'react';
import { requestKey,schoolPath,schoolRequest,type ClassInfo,type Member,type Page } from './client';
import { ScormSettings } from './ScormSettings';

interface Connection {id:string;name:string;issuer:string;client_id:string;deployment_id:string;authorization_url:string;jwks_url:string;token_url:string;service_origins:string[];provision_instructors:boolean;enabled:boolean;revision:number}
function ConnectionForm({connection,onSave,busy}:{connection?:Connection;onSave:(body:unknown)=>void;busy:boolean}){
  function submit(event:FormEvent<HTMLFormElement>){event.preventDefault();const data=new FormData(event.currentTarget);onSave({name:String(data.get('name')),issuer:String(data.get('issuer')),clientId:String(data.get('client')),deploymentId:String(data.get('deployment')),authorizationUrl:String(data.get('authorization')),jwksUrl:String(data.get('keys')),tokenUrl:String(data.get('token')),serviceOrigins:String(data.get('origins')).split(/\s+/).filter(Boolean),provisionInstructors:data.has('instructors'),enabled:data.has('enabled')});}
  return <form className="school-form" onSubmit={submit}><fieldset disabled={busy}><legend>{connection?'Edit connection':'Register an LMS'}</legend>
    <label>Connection name<input name="name" required maxLength={160} defaultValue={connection?.name}/></label>
    <label>LMS issuer<input name="issuer" required type="url" maxLength={2048} readOnly={!!connection} defaultValue={connection?.issuer}/></label>
    <label>Client ID<input name="client" required maxLength={255} readOnly={!!connection} defaultValue={connection?.client_id}/></label>
    <label>Deployment ID<input name="deployment" required maxLength={255} readOnly={!!connection} defaultValue={connection?.deployment_id}/></label>
    <label>Authorization endpoint<input name="authorization" required type="url" maxLength={2048} defaultValue={connection?.authorization_url}/></label>
    <label>LMS public keys URL<input name="keys" required type="url" maxLength={2048} defaultValue={connection?.jwks_url}/></label>
    <label>OAuth token endpoint<input name="token" required type="url" maxLength={2048} defaultValue={connection?.token_url}/></label>
    <label>Approved LMS service origins<textarea name="origins" required maxLength={20000} defaultValue={connection?.service_origins.join('\n')} placeholder="https://moodle.school.example"/><span className="dim">One origin per line. Include the LMS deep-link return, roster and grade-service origins.</span></label>
    <label className="school-checkbox"><input name="instructors" type="checkbox" defaultChecked={connection?.provision_instructors??false}/>Allow this LMS to create instructor accounts</label>
    <p className="dim">Existing learner accounts require an administrator’s approval before becoming instructors. With provisioning off, link instructor identities below before their first launch.</p>
    <label className="school-checkbox"><input name="enabled" type="checkbox" defaultChecked={connection?.enabled??true}/>Connection enabled</label>
    <button type="submit" className="btn btn-primary">{connection?'Save LMS connection':'Register LMS connection'}</button>
  </fieldset></form>;
}
export function LtiConnections({school}:{school:string}){
  const [items,setItems]=useState<Connection[]>([]),[selected,setSelected]=useState<Connection>(),[members,setMembers]=useState<Member[]>([]),[classes,setClasses]=useState<ClassInfo[]>([]);
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');const path=(tail:string)=>schoolPath(school,tail);
  async function load(){setItems((await schoolRequest<{items:Connection[]}>(path('/lms/connections'))).items);}
  async function work(action:()=>Promise<void>){setBusy(true);setError('');setNotice('');try{await action();}catch(error){setError(error instanceof Error?error.message:'The LMS connection could not be saved.');}finally{setBusy(false);}}
  useEffect(()=>{const controller=new AbortController();void(async()=>{
    try{
      const connections=await schoolRequest<{items:Connection[]}>(path('/lms/connections'),{signal:controller.signal});if(!controller.signal.aborted)setItems(connections.items);
      async function all<T>(route:string){let after:string|null=null;const values:T[]=[];do{const page:Page<T>=await schoolRequest(path(route+'?limit=100'+(after?'&after='+after:'')),{signal:controller.signal});values.push(...page.items);after=page.next;}while(after);return values;}
      const [people,courses]=await Promise.all([all<Member>('/members'),all<ClassInfo>('/classes')]);if(!controller.signal.aborted){setMembers(people);setClasses(courses);}
    }catch(error){if(!controller.signal.aborted)setError(String(error));}
  })();return()=>controller.abort();},[school]);
  return <section className="school-section" aria-label="LMS connections" aria-busy={busy}><h2>LMS connections</h2><p>Register LTI 1.3 credentials from your school’s LMS. Configure its NetForge links to open in a new window.</p>
    {error&&<p role="alert" className="school-error">{error}</p>}{notice&&<p role="status" className="school-notice">{notice}</p>}
    <div className="studio-actions"><label>Connection<select aria-label="LMS connection" value={selected?.id??''} disabled={busy} onChange={event=>{setSelected(items.find(item=>item.id===event.target.value));setNotice('');setError('');}}><option value="">Register a new LMS</option>{items.map(item=><option key={item.id} value={item.id}>{item.name}{item.enabled?'':' (disabled)'}</option>)}</select></label></div>
    <ConnectionForm key={selected?.id+':'+selected?.revision} connection={selected} busy={busy} onSave={body=>void work(async()=>{const value=await schoolRequest<Connection>(path('/lms/connections'+(selected?'/'+selected.id:'')),{method:selected?'PUT':'POST',body,revision:selected?.revision,key:requestKey()});setSelected(value);await load();setNotice('LMS connection saved.');})}/>
    {selected&&<><section className="school-section"><h3>NetForge endpoints for the LMS</h3>
      <label>Login initiation URL<input readOnly value={window.location.origin+'/api/v1/lti/'+selected.id+'/login'}/></label>
      <label>Launch and redirect URL<input readOnly value={window.location.origin+'/api/v1/lti/'+selected.id+'/launch'}/></label>
      <label>NetForge public keys URL<input readOnly value={window.location.origin+'/api/v1/lti/keys'}/></label>
    </section>
    <details><summary>Link an existing school account</summary><p>Use the stable subject identifier from the LMS. Matching names or email addresses does not link accounts.</p><form className="school-form" onSubmit={event=>{event.preventDefault();const data=new FormData(event.currentTarget);void work(async()=>{await schoolRequest(path(`/lms/connections/${selected.id}/identities`),{method:'POST',key:requestKey(),body:{subject:String(data.get('subject')),userId:String(data.get('user'))}});setNotice('LMS identity linked to the selected school account.');});}}><label>LMS subject identifier<input name="subject" required maxLength={255}/></label><label>Existing school account<select aria-label="Existing school account" name="user" required defaultValue=""><option value="" disabled>Choose a member</option>{members.filter(member=>member.state==='active').map(member=><option value={member.user_id} key={member.user_id}>{member.display_name} ({member.role})</option>)}</select></label><button type="submit" className="btn" disabled={busy}>Link LMS identity</button></form></details>
    <details><summary>Connect an existing class</summary><p>Map the LMS course’s stable context ID before its first instructor launch. Otherwise an approved instructor’s first launch creates a class automatically.</p><form className="school-form" onSubmit={event=>{event.preventDefault();const data=new FormData(event.currentTarget);void work(async()=>{await schoolRequest(path('/lms/contexts'),{method:'POST',key:requestKey(),body:{registrationId:selected.id,externalId:String(data.get('context')),classId:String(data.get('class'))}});setNotice('Class connected to the LMS course.');});}}><label>LMS context identifier<input name="context" required maxLength={255}/></label><label>Existing NetForge class<select aria-label="Existing NetForge class" name="class" required defaultValue=""><option value="" disabled>Choose a class</option>{classes.filter(item=>!item.archived).map(item=><option value={item.id} key={item.id}>{item.name}</option>)}</select></label><button type="submit" className="btn" disabled={busy}>Connect class</button></form></details></>}
    <ScormSettings school={school}/>
  </section>;
}
