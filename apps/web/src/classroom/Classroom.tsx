import { useEffect,useRef,useState,type FormEvent } from 'react';
import { navigateClassroom } from './navigation';
import { SchoolError,requestKey,schoolPath,schoolRequest,type ClassInfo,type Member,type Page,type RosterMember,type SchoolSession,type SignInOptions } from './client';
import './classroom.css';
import { ClassInvitations,JoinInvitation,clearPendingInvitation,pendingInvitation } from './Invitations';
import { LabStudio } from './LabStudio';
import { Assignments } from './Assignments';
import { getSharedRoom } from './room-state';
import { leaveSharedRoom } from './room-client';
import { ClassSpotlight } from './ClassroomNotices';
import { LtiConnections } from './LtiConnections';
import { LtiLaunchPanel,pendingLtiLaunch } from './LtiLaunch';
import { LmsClassPanel } from './LmsClassPanel';
import { RosterCsv } from './RosterCsv';
import { ScormLaunchPanel,pendingScormLaunch } from './ScormLaunch';
import {clearLearningWorkspaces} from './LearningActivity';
import {LearningProgress,ClassLearningAnalytics} from './LearningAnalytics';
import {SchoolLearningSettings} from './LearningSettings';
import {AccountPrivacy} from './AccountPrivacy';

function MemberEditor({member,school,onSaved}:{member:Member;school:string;onSaved:()=>Promise<void>}){
  const [role,setRole]=useState(member.role),[state,setState]=useState(member.state),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  async function save(event:FormEvent){event.preventDefault();setBusy(true);setError('');try{await schoolRequest(schoolPath(school,`/members/${member.user_id}`),{method:'PUT',body:{role,state},revision:member.revision});await onSaved();}catch(e){setError(e instanceof Error?e.message:'Could not save this member.');}finally{setBusy(false);}}
  return <li className="school-member"><form onSubmit={e=>void save(e)}>
    <strong>{member.display_name}</strong>
    <label>Role<select aria-label="Role" value={role} onChange={e=>setRole(e.target.value as Member['role'])}><option value="student">Student</option><option value="instructor">Instructor</option><option value="administrator">Administrator</option></select></label>
    <label>Membership<select aria-label="Membership" value={state} onChange={e=>setState(e.target.value as Member['state'])}><option value="active">Active</option><option value="removed">Removed</option></select></label>
    <button className="btn" disabled={busy} type="submit">Save {member.display_name}</button>
    {error&&<p role="alert">{error}</p>}
  </form></li>;
}

export function Classroom(){
  const [invitation,setInvitation]=useState(pendingInvitation),[lti,setLti]=useState(pendingLtiLaunch);
  const [scorm,setScorm]=useState(pendingScormLaunch);
  const [options,setOptions]=useState<SignInOptions>(),[session,setSession]=useState<SchoolSession|null>(),[schoolId,setSchoolId]=useState('');
  const [classes,setClasses]=useState<ClassInfo[]>([]),[nextClasses,setNextClasses]=useState<string|null>(null),[current,setCurrent]=useState<ClassInfo>();
  const [roster,setRoster]=useState<RosterMember[]>([]),[members,setMembers]=useState<Member[]>([]),[nextMembers,setNextMembers]=useState<string|null>(null);
  const [screen,setScreen]=useState<'classes'|'class'|'members'|'audit'|'studio'|'lms'|'progress'|'settings'>('classes'),[audit,setAudit]=useState<{id:string;action:string;target:string;created_at:string}[]>([]),[nextAudit,setNextAudit]=useState<string|null>(null);
  const [error,setError]=useState(''),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false);
  const heading=useRef<HTMLHeadingElement>(null);
  const scope=schoolId+':'+(session?.user.id??''),scopeRef=useRef(scope),openRequest=useRef(0);scopeRef.current=scope;
  const school=session?.memberships.find(s=>s.id===schoolId),canTeach=school?.role==='instructor'||school?.role==='administrator';
  const route=(path:string)=>schoolPath(schoolId,path);
  function navigateView(next:typeof screen){openRequest.current++;sessionStorage.setItem('netforge.classroom.view',next);setScreen(next);}
  const message=(e:unknown)=>e instanceof Error?e.message:'The request could not be completed.';
  async function work(action:()=>Promise<void>){setBusy(true);setError('');setNotice('');try{await action();}catch(e){setError(message(e));if(e instanceof SchoolError && e.status===401)setSession(null);}finally{setBusy(false);}}
  async function refreshAccount(signal?:AbortSignal){
    const methods=await schoolRequest<SignInOptions>('/session/options',{signal});setOptions(methods);
    try{
      const account=await schoolRequest<SchoolSession>('/session',{signal});if(session&&session.user.id!==account.user.id)clearLearningWorkspaces();setSession(account);
      const requestedSchool=lti?.school??scorm?.school;
      setSchoolId(old=>requestedSchool&&account.memberships.some(s=>s.id===requestedSchool)?requestedSchool:account.memberships.some(s=>s.id===old)?old:account.memberships[0]?.id??'');
    }catch(e){if(e instanceof SchoolError && e.status===401){clearLearningWorkspaces();setSession(null);}else throw e;}
  }
  useEffect(()=>{const controller=new AbortController();void refreshAccount(controller.signal).catch(e=>{if(e instanceof Error&&e.name!=='AbortError')setError(message(e));});return()=>controller.abort();},[]);
  useEffect(()=>{heading.current?.focus();},[screen,current?.id,session?.user.id,schoolId]);
  useEffect(()=>{const room=getSharedRoom().client;if(session!==undefined&&room&&(session===null||room.user!==session.user.id||schoolId&&room.school!==schoolId))void leaveSharedRoom();},[session?.user.id,schoolId]);
  useEffect(()=>{
    if(!schoolId || !session)return;
    const controller=new AbortController(),restoringRequest=++openRequest.current;
    const member=session.memberships.find(s=>s.id===schoolId);
    setScreen(sessionStorage.getItem('netforge.classroom.view')==='studio'&&member?.role!=='student'?'studio':'classes');setCurrent(undefined);setError('');setClasses([]);
    void schoolRequest<Page<ClassInfo>>(schoolPath(schoolId,'/classes'),{signal:controller.signal}).then(async p=>{setClasses(p.items);setNextClasses(p.next);const last=sessionStorage.getItem(`netforge.classroom.class.${schoolId}:${session.user.id}`);if(last&&openRequest.current===restoringRequest&&sessionStorage.getItem('netforge.classroom.view')==='class')await openClass(last);}).catch(e=>{if(e instanceof Error&&e.name!=='AbortError')setError(message(e));});
    return()=>controller.abort();
  },[schoolId,session?.user.id]);
  useEffect(()=>{
    if(!session)return;
    const timer=setInterval(()=>{void schoolRequest<{csrf:string;expiresAt:string}>('/session/rotate',{method:'POST',body:{}}).then(result=>setSession(old=>old?{...old,...result}:old)).catch(e=>{setError(message(e));if(e instanceof SchoolError&&e.status===401)setSession(null);});},60*60*1000);
    return()=>clearInterval(timer);
  },[session?.user.id]);
  async function loadClasses(after?:string){const p=await schoolRequest<Page<ClassInfo>>(route('/classes'+(after?'?after='+after:'')));setClasses(old=>after?[...old,...p.items]:p.items);setNextClasses(p.next);}
  async function loadMembers(after?:string){const p=await schoolRequest<Page<Member>>(route('/members'+(after?'?after='+after:'')));if(scopeRef.current!==scope)return;setMembers(old=>after?[...old,...p.items]:p.items);setNextMembers(p.next);}
  async function openClass(id:string){
    const request=++openRequest.current,currentRequest=()=>scopeRef.current===scope&&openRequest.current===request;
    const detail=await schoolRequest<ClassInfo>(route('/classes/'+id));if(!currentRequest())return;setCurrent(detail);setScreen('class');setRoster([]);
    sessionStorage.setItem('netforge.classroom.view','class');sessionStorage.setItem(`netforge.classroom.class.${schoolId}:${session?.user.id}`,id);
    if(detail.can_manage){
      const records:RosterMember[]=[];let after:string|null=null;
      do{const p:Page<RosterMember>=await schoolRequest(route(`/classes/${id}/roster?limit=100`+(after?'&after='+after:'')));if(!currentRequest())return;records.push(...p.items);after=p.next;}while(after);
      if(!currentRequest())return;setRoster(records);await loadMembers();
    }
  }
  async function loadAudit(after?:string){const p=await schoolRequest<Page<typeof audit[number]>>(route('/audit'+(after?'?after='+after:'')));setAudit(old=>after?[...old,...p.items]:p.items);setNextAudit(p.next);}
  async function joinedClass(tenant:string){
    await refreshAccount();setSchoolId(tenant);
    const updated=await schoolRequest<Page<ClassInfo>>(schoolPath(tenant,'/classes'));
    setClasses(updated.items);setNextClasses(updated.next);setCurrent(undefined);setScreen('classes');
    clearPendingInvitation();setInvitation(undefined);setNotice('You joined the class.');
  }
  return <div className="school-shell">
    <header className="school-bar"><a href="/" onClick={e=>{e.preventDefault();navigateClassroom(false);}}>NetForge / Learning</a><span>School classroom</span>{session&&<><span className="school-account">{session.user.name}</span><button className="btn btn-ghost" disabled={busy} onClick={()=>void work(async()=>{await schoolRequest('/session/logout',{method:'POST',body:{}});clearLearningWorkspaces();setSession(null);setSchoolId('');setClasses([]);})}>Sign out</button></>}</header>
    <main className="school-main" aria-busy={busy}>
      {error&&<div className="school-error" role="alert"><p>{error}</p><button className="btn" disabled={busy} onClick={()=>void work(()=>refreshAccount())}>Refresh account</button></div>}
      {notice&&<p role="status" className="school-notice">{notice}</p>}
      {session===undefined&&!error&&<p role="status">Connecting to your school…</p>}
      {session===null&&<section aria-labelledby="school-sign-in"><h1 id="school-sign-in">Sign in to your classroom</h1><p>Join your classes, work on assignments and keep your school progress together.</p>
        {invitation&&<p>Sign in to review your class invitation.</p>}
        {options?.mode==='development'?<><p className="dim">Local development accounts</p><div className="school-account-choices">{options.accounts?.map(account=><button key={account.id} className="btn" disabled={busy} onClick={()=>void work(async()=>{await schoolRequest('/session/development',{method:'POST',body:{account:account.id}});await refreshAccount();})}>{account.name}<span>{account.role}</span></button>)}</div></>:<a className="btn btn-primary" href={options?.login??'/api/v1/session/login'}>Continue with school sign-in</a>}
        <p><a href="/" onClick={e=>{e.preventDefault();navigateClassroom(false);}}>Return to courses and the browser simulator</a></p>
      </section>}
      {session&&<>
        {school?.require_mfa&&canTeach&&!session.mfa&&options?.mode==='oidc'&&<p className="school-notice" role="status">This school requires a verified authenticator for staff access. After setting up your authenticator, <a href="/api/v1/session/login?reauthenticate=1">verify school sign-in again</a>.</p>}
        {invitation&&<JoinInvitation token={invitation} user={session.user.id} onDismiss={()=>{clearPendingInvitation();setInvitation(undefined);}} onJoined={joinedClass}/>}
        <div className="school-heading"><div><p className="school-eyebrow">{school?.role??'School account'}</p><h1 tabIndex={-1} ref={heading}>{screen==='class'?current?.name:screen==='members'?'School members':screen==='audit'?'School activity':screen==='studio'?'Lab studio':screen==='lms'?'LMS connections':screen==='progress'?'Learning progress':screen==='settings'?'School settings':'Your classes'}</h1></div>
          {session.memberships.length>0&&<label>School<select aria-label="School" value={schoolId} onChange={e=>setSchoolId(e.target.value)}>{session.memberships.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}</select></label>}
        </div>
        <AccountPrivacy key={session.user.id} onDeleted={()=>{clearLearningWorkspaces();setSession(null);setSchoolId('');setClasses([]);setNotice('Your account was deleted and all school sessions were ended. Retained school records follow their published policies.');}}/>
        {session.memberships.length===0?<p>Your account is signed in. A school administrator can add your account to a school.</p>:<>
          <nav className="school-nav" aria-label="Classroom"><button className="btn" aria-current={screen==='classes'?'page':undefined} onClick={()=>void work(async()=>{navigateView('classes');await loadClasses();})}>Classes</button>
            {canTeach&&<button className="btn" aria-current={screen==='studio'?'page':undefined} onClick={()=>{navigateView('studio');}}>Lab studio</button>}
            {school?.role==='administrator'&&<><button className="btn" aria-current={screen==='lms'?'page':undefined} onClick={()=>navigateView('lms')}>LMS connections</button><button className="btn" aria-current={screen==='members'?'page':undefined} onClick={()=>void work(async()=>{await loadMembers();setScreen('members');})}>Members</button><button className="btn" aria-current={screen==='audit'?'page':undefined} onClick={()=>void work(async()=>{await loadAudit();setScreen('audit');})}>Activity</button></>}
            <button className="btn" aria-current={screen==='progress'?'page':undefined} onClick={()=>navigateView('progress')}>Learning progress</button>
            {school?.role==='administrator'&&<button className="btn" aria-current={screen==='settings'?'page':undefined} onClick={()=>navigateView('settings')}>School settings</button>}
          </nav>
          {screen==='progress'&&<LearningProgress key={schoolId+':'+session.user.id} school={schoolId} user={session.user.id} classes={classes}/>}
          {screen==='settings'&&school?.role==='administrator'&&<SchoolLearningSettings key={schoolId} school={schoolId} mfa={session.mfa}/>}
          {lti&&lti.school===schoolId&&<LtiLaunchPanel key={lti.id} school={schoolId} id={lti.id} onOpen={async(classId,assignment)=>{if(assignment)sessionStorage.setItem(`netforge.assignment.selection.${schoolId}:${session.user.id}:${classId}`,assignment);await openClass(classId);}} onFinished={()=>{setLti(undefined);window.history.replaceState({},'',window.location.pathname);}}/>}
          {scorm&&scorm.school===schoolId&&<ScormLaunchPanel key={scorm.package+':'+session.user.id} pending={scorm} onOpen={async(classId,assignment)=>{sessionStorage.setItem(`netforge.assignment.selection.${schoolId}:${session.user.id}:${classId}`,assignment);await openClass(classId);}} onFinished={()=>{setScorm(undefined);window.history.replaceState({},'',window.location.pathname);}}/>}
          {screen==='lms'&&school?.role==='administrator'&&<LtiConnections key={schoolId} school={schoolId}/>}
          {canTeach&&<div hidden={screen!=='studio'}><LabStudio key={schoolId+':'+session.user.id} school={schoolId}/></div>}
          {screen==='classes'&&<>
            <ul className="school-classes">{classes.map(item=><li key={item.id}><div><h2><button className="school-text-button" onClick={()=>void work(()=>openClass(item.id))}>{item.name}</button></h2><p>{item.description||'A classroom for network practice.'}</p></div><span className="chip">{item.archived?'Archived':'Active'}</span></li>)}</ul>
            {classes.length===0&&<p>{canTeach?'Create a class to bring your learners together.':'Your enrolled classes will appear here.'}</p>}
            {nextClasses&&<button className="btn" disabled={busy} onClick={()=>void work(()=>loadClasses(nextClasses))}>More classes</button>}
            {canTeach&&<section className="school-section"><h2>Create a class</h2><form className="school-form" onSubmit={event=>{event.preventDefault();const form=event.currentTarget,data=new FormData(form);void work(async()=>{await schoolRequest(route('/classes'),{method:'POST',body:{name:String(data.get('name')),description:String(data.get('description'))},key:requestKey()});form.reset();await loadClasses();setNotice('Class created.');});}}><label>Class name<input name="name" required maxLength={160}/></label><label>Description<textarea name="description" maxLength={4000}/></label><button type="submit" className="btn btn-primary" disabled={busy}>Create class</button></form></section>}
          </>}
          {screen==='class'&&current&&<><p>{current.description}</p>{current.archived&&<p className="school-notice">This class is archived.</p>}<ClassSpotlight school={schoolId} classId={current.id}/>{current.can_manage&&<LmsClassPanel key={schoolId+':'+current.id} school={schoolId} classId={current.id} onChanged={()=>openClass(current.id)}/>}
            <Assignments key={schoolId+':'+session.user.id+':'+current.id} school={schoolId} user={session.user.id} classId={current.id} canManage={current.can_manage}/>
            {current.can_manage&&<>
              <ClassLearningAnalytics key={schoolId+':'+current.id} school={schoolId} classId={current.id}/>
              <section className="school-section"><h2>Class settings</h2><form className="school-form" key={current.id+':'+current.revision} onSubmit={event=>{event.preventDefault();const data=new FormData(event.currentTarget);void work(async()=>{const saved=await schoolRequest<ClassInfo>(route('/classes/'+current.id),{method:'PUT',body:{name:String(data.get('name')),description:String(data.get('description')),archived:data.has('archived')},revision:current.revision});setCurrent(saved);setNotice('Class settings saved.');});}}><label>Class name<input name="name" required maxLength={160} defaultValue={current.name}/></label><label>Description<textarea name="description" maxLength={4000} defaultValue={current.description}/></label><label className="school-checkbox"><input type="checkbox" name="archived" defaultChecked={current.archived}/>Archive class</label><button type="submit" className="btn" disabled={busy}>Save class settings</button></form></section>
              <section className="school-section"><h2>Class roster</h2><ul className="school-roster">{roster.map(member=><li key={member.user_id}><span><strong>{member.display_name}</strong> · {member.role} · {member.state}</span>{member.user_id!==current.owner_id&&member.state==='active'&&<button className="btn btn-ghost" disabled={busy} onClick={()=>void work(async()=>{await schoolRequest(route(`/classes/${current.id}/roster/${member.user_id}`),{method:'DELETE',revision:member.revision});await openClass(current.id);setNotice(`${member.display_name} was removed from this class.`);})}>Remove {member.display_name}</button>}</li>)}</ul>
                {!current.archived&&<form className="school-inline-form" onSubmit={event=>{event.preventDefault();const data=new FormData(event.currentTarget);void work(async()=>{await schoolRequest(route('/classes/'+current.id+'/roster'),{method:'POST',body:{userId:String(data.get('user')),role:String(data.get('role'))},key:requestKey()});await openClass(current.id);setNotice('Class enrollment saved.');});}}><label>School member<select aria-label="School member" required name="user" defaultValue=""><option value="" disabled>Choose a member</option>{members.filter(m=>m.state==='active').map(m=><option key={m.user_id} value={m.user_id}>{m.display_name} ({m.role})</option>)}</select></label><label>Class role<select aria-label="Class role" name="role"><option value="student">Student</option><option value="instructor">Co-instructor</option></select></label><button type="submit" className="btn btn-primary" disabled={busy}>Enroll member</button></form>}
                {nextMembers&&<button className="btn" disabled={busy} onClick={()=>void work(()=>loadMembers(nextMembers))}>Load more school members</button>}
              </section>
              <RosterCsv key={'csv:'+schoolId+':'+current.id} school={schoolId} classId={current.id} archived={current.archived} onChanged={()=>openClass(current.id)}/>
              {!current.archived&&<ClassInvitations key={current.id} school={schoolId} classId={current.id} administrator={school?.role==='administrator'}/>}
            </>}
          </>}
          {screen==='members'&&<><ul className="school-members">{members.map(member=><MemberEditor key={member.user_id+':'+member.revision} member={member} school={schoolId} onSaved={()=>loadMembers()}/>)}</ul>{nextMembers&&<button className="btn" disabled={busy} onClick={()=>void work(()=>loadMembers(nextMembers))}>More members</button>}</>}
          {screen==='audit'&&<><div className="school-table-scroll"><table><thead><tr><th scope="col">Time</th><th scope="col">Action</th><th scope="col">Record</th></tr></thead><tbody>{audit.map(entry=><tr key={entry.id}><td>{new Date(entry.created_at).toLocaleString()}</td><td>{entry.action.replaceAll('.',' ')}</td><td>{entry.target}</td></tr>)}</tbody></table></div>{nextAudit&&<button className="btn" disabled={busy} onClick={()=>void work(()=>loadAudit(nextAudit))}>More activity</button>}</>}
        </>}
      </>}
    </main>
  </div>;
}
