import {useEffect,useSyncExternalStore} from 'react';
import {store,useStore} from '../store/store';
import {observeLocalCommands} from '../bridge/client';
import {commandObservations,pendingCliInput,type CommandError} from '../../../shared/learning-commands.mjs';
import {schoolPath,schoolRequest,SchoolError} from './client';
import {getSharedRoom,useSharedRoom} from './room-state';

interface LearningWorkspace {school:string;user:string;workspace:string;epoch?:number}
let personal:LearningWorkspace|undefined,reading:LearningWorkspace|undefined,version=0;
const listeners=new Set<()=>void>();
function changed(){version++;for(const listener of listeners)listener();}
export function setPersonalLearningWorkspace(value?:LearningWorkspace){personal=value;changed();}
export function setReadingLearningWorkspace(value?:LearningWorkspace){reading=value;changed();}
export function clearLearningWorkspaces(){personal=undefined;reading=undefined;changed();}
const subscribe=(listener:()=>void)=>{listeners.add(listener);return()=>{listeners.delete(listener);};};
const snapshot=()=>version;

/** This reports permitted browser activity, never attention or a trusted assessment result. */
export function LearningActivity({simulatorVisible}:{simulatorVisible:boolean}){
  useSyncExternalStore(subscribe,snapshot,snapshot);const epoch=useStore(s=>s.epoch),room=useSharedRoom();
  const shared=room.status==='connected'&&room.state?.policy.canEdit&&!room.state.policy.frozen&&!room.state.policy.closed&&room.client;
  const scope=simulatorVisible?(shared?{school:shared.school,user:shared.user,workspace:shared.workspace}:!room.client&&personal?.epoch===epoch?personal:undefined):reading;
  const source=scope?.school+':'+scope?.user+':'+scope?.workspace;
  useEffect(()=>{
    if(!scope)return;const current=scope;let closed=false,allowed=false,pulseBusy=false,commandsBusy=false,lastAction=Date.now();
    let queue:Array<{id:string;label:string;error:CommandError|null}>=[];const pendingInputs=new Map<string,boolean>();
    const controller=new AbortController(),path=(suffix:string)=>schoolPath(current.school,`/workspaces/${current.workspace}/analytics/${suffix}`);
    async function permission(){try{const [session,pref]=await Promise.all([schoolRequest<{user:{id:string}}>('/session',{signal:controller.signal}),schoolRequest<{enabled:boolean;schoolEnabled:boolean;events:string[]}>(schoolPath(current.school,'/analytics/preferences'),{signal:controller.signal})]);if(!closed){allowed=session.user.id===current.user&&pref.enabled&&pref.schoolEnabled;if(!allowed)queue=[];}}catch{allowed=false;queue=[];}}
    const active=()=>document.visibilityState==='visible'&&document.hasFocus()&&Date.now()-lastAction<90000;
    const interact=(event:Event)=>{if(event.isTrusted)lastAction=Date.now();};
    const preferenceChanged=()=>{allowed=false;queue=[];void permission();};
    async function pulse(){if(!allowed||closed||pulseBusy||!active())return;pulseBusy=true;try{await schoolRequest(path('pulse'),{method:'POST',body:{},signal:controller.signal});}catch(error){if(error instanceof SchoolError&&[401,403,404].includes(error.status))allowed=false;}finally{pulseBusy=false;}}
    async function flush(){if(!allowed||closed||commandsBusy||!queue.length)return;commandsBusy=true;const events=queue.splice(0,100);try{await schoolRequest(path('commands'),{method:'POST',body:{events},signal:controller.signal});}catch(error){
      // Only a transient transport error retries an identical bounded batch. Lost responses deduplicate by event ID.
      if(error instanceof SchoolError&&error.status===0&&!closed)queue=[...events,...queue].slice(0,200);
    }finally{commandsBusy=false;}}
    const unobserve=observeLocalCommands((method,args)=>{
      if(!simulatorVisible||closed||getSharedRoom().client||personal?.workspace!==current.workspace||personal?.epoch!==store.getState().epoch)return;
      const session=String(args[0]),eligible=allowed&&active(),pending=method==='cliExec'&&(pendingInputs.has(session)?pendingInputs.get(session)!:pendingCliInput(store.getState().snapshot?.sessions??[],session));
      return result=>{
        if(method==='cliExec'){if(pendingInputs.size>=200)pendingInputs.clear();pendingInputs.set(session,!!(result as {input?:unknown})?.input);}
        if(!closed&&allowed&&eligible)for(const event of commandObservations(method,args,result,pending)){if(queue.length>=200)break;queue.push({id:crypto.randomUUID(),...event});}void flush();
      };
    });
    for(const event of ['pointerdown','keydown','wheel','touchstart'])window.addEventListener(event,interact,{passive:true});
    window.addEventListener('netforge:learning-preference',preferenceChanged);
    const timer=setInterval(()=>{void pulse();void flush();},20000);void permission().then(pulse);
    return()=>{closed=true;allowed=false;queue=[];controller.abort();unobserve();clearInterval(timer);window.removeEventListener('netforge:learning-preference',preferenceChanged);for(const event of ['pointerdown','keydown','wheel','touchstart'])window.removeEventListener(event,interact);};
  },[source,simulatorVisible,epoch]);
  return null;
}
