import { useEffect,useRef,useState } from 'react';
import { schoolPath,schoolRequest } from './client';

interface Pending {school:string;package:string;origin:string;nonce:string;openedAt:number}
interface Connection {id:string;origin:string;classId:string;assignmentId:string;title:string}
interface Score {state:'pending'|'withheld'|'graded';origin:string;score?:number;passed?:boolean}
const storage='netforge.scorm.pending',uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function clearScormLaunch(){sessionStorage.removeItem(storage);}
export function pendingScormLaunch():Pending|undefined{
  try{
    const params=new URLSearchParams(window.location.search);let value:Pending;
    if(params.has('scorm'))value={school:params.get('school')??'',package:params.get('scorm')??'',origin:params.get('scorm_origin')??'',nonce:params.get('scorm_nonce')??'',openedAt:Date.now()};
    else{const saved=sessionStorage.getItem(storage);if(!saved)return;value=JSON.parse(saved) as Pending;}
    if(!uuid.test(value.school)||!uuid.test(value.package)||!uuid.test(value.nonce)||value.origin.length>2048||new URL(value.origin).origin!==value.origin||!Number.isFinite(value.openedAt)||Date.now()-value.openedAt>12*60*60*1000)throw new Error('Invalid LMS launch.');
    sessionStorage.setItem(storage,JSON.stringify(value));return value;
  }catch{clearScormLaunch();return;}
}
export function ScormLaunchPanel({pending,onOpen,onFinished}:{pending:Pending;onOpen:(classId:string,assignmentId:string)=>Promise<void>;onFinished:()=>void}){
  const [connection,setConnection]=useState<Connection>(),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('Connecting the LMS activity…'),[ended,setEnded]=useState(false);
  const active=useRef(true),sending=useRef(false),stopped=useRef(false),open=useRef(onOpen);open.current=onOpen;
  const path=(tail:string)=>schoolPath(pending.school,tail);
  function post(value:Record<string,unknown>){if(!window.opener||window.opener.closed)throw new Error('The LMS activity window is unavailable. Reopen this activity from the LMS to return your grade.');window.opener.postMessage({type:'netforge.scorm',nonce:pending.nonce,...value},pending.origin);}
  async function report(current:Connection){
    if(sending.current||stopped.current||!active.current)return;sending.current=true;setBusy(true);
    try{const result=await schoolRequest<Score>(path('/scorm/launches/'+current.id+'/score'));if(!active.current||stopped.current)return;if(result.origin!==pending.origin)throw new Error('This LMS connection changed. Reopen the activity.');post(result as unknown as Record<string,unknown>);setError('');setNotice(result.state==='graded'?'Returning your reviewed score to the LMS…':result.state==='withheld'?'Your grade remains internal until the instructor releases it.':'Complete the assignment and wait for grading or instructor review.');}
    catch(error){if(active.current)setError(error instanceof Error?error.message:'The LMS connection could not be refreshed.');}finally{sending.current=false;if(active.current)setBusy(false);}
  }
  useEffect(()=>{
    active.current=true;const controller=new AbortController();
    void schoolRequest<Connection>(path('/scorm/packages/'+pending.package+'/launch'),{method:'POST',body:{origin:pending.origin,nonce:pending.nonce},signal:controller.signal}).then(async result=>{
      if(controller.signal.aborted)return;if(result.origin!==pending.origin)throw new Error('This package belongs to another LMS.');setConnection(result);await open.current(result.classId,result.assignmentId);
    }).catch(error=>{if(!controller.signal.aborted)setError(error instanceof Error?error.message:'The LMS activity could not be connected.');});
    return()=>{active.current=false;controller.abort();};
  },[pending.school,pending.package,pending.nonce]);
  useEffect(()=>{
    if(!connection)return;
    const receive=(event:MessageEvent)=>{
      if(event.source!==window.opener||event.origin!==connection.origin||event.data?.nonce!==pending.nonce)return;
      if(event.data.type==='netforge.scorm.receipt'){
        if(event.data.ok===true){setNotice('Your reviewed score was saved in the LMS.');setError('');}
        else if(event.data.ok===false)setError(typeof event.data.message==='string'&&event.data.message.length<=500?event.data.message:'The LMS did not save the grade. Keep its activity page open and retry.');
      }else if(event.data.type==='netforge.scorm.ended'){stopped.current=true;setEnded(true);clearScormLaunch();window.history.replaceState({},'',window.location.pathname);setNotice('The LMS session has finished. Your school workspace remains available.');}
    };
    window.addEventListener('message',receive);void report(connection);const timer=setInterval(()=>{if(document.visibilityState==='visible')void report(connection);},15000);
    return()=>{clearInterval(timer);window.removeEventListener('message',receive);};
  },[connection?.id]);
  return <section className="school-section" aria-label="Legacy LMS activity"><h2>{connection?.title??'LMS activity'}</h2><p>Completion and your released, reviewed score are returned to {pending.origin}. Keep its activity window open while you work.</p>
    {notice&&<p className="school-notice" role="status">{notice}</p>}{error&&<p className="school-error" role="alert">{error}</p>}
    <div className="studio-actions">{connection&&<><button className="btn" disabled={busy} onClick={()=>void open.current(connection.classId,connection.assignmentId).catch(error=>setError(String(error)))}>Open linked assignment</button><button className="btn" disabled={busy||ended} onClick={()=>void report(connection)}>Return current grade to LMS</button></>}
      <button className="btn" onClick={()=>{try{post({state:'disconnected'});}catch{}clearScormLaunch();onFinished();}}>Disconnect this LMS activity</button>
    </div>
  </section>;
}
