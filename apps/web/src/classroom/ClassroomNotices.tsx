import { useEffect,useState } from 'react';
import { schoolPath,schoolRequest } from './client';
import { openSharedRoom } from './room-client';
import { store } from '../store/store';
import { navigateClassroom } from './navigation';

export function ClassSpotlight({school,classId}:{school:string;classId:string}){
  const [value,setValue]=useState<{workspace_id:string;title:string;instructor:string;expires_at:string}|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  useEffect(()=>{const abort=new AbortController(),refresh=()=>void schoolRequest<{spotlight:typeof value}>(schoolPath(school,`/classes/${classId}/spotlight`),{signal:abort.signal}).then(data=>{if(!abort.signal.aborted){setValue(data.spotlight);setError('');}}).catch(e=>{if(!abort.signal.aborted)setError(e instanceof Error?e.message:'The spotlight could not be checked.');});refresh();const timer=setInterval(refresh,5000);return()=>{abort.abort();clearInterval(timer);};},[school,classId]);
  if(!value&&!error)return null;
  return <section className="school-notice">{error&&<p role="alert">{error}</p>}{value&&<><strong>{value.instructor} is spotlighting {value.title}</strong><p>Observe the live network with your class. Your own workspace remains saved.</p><button className="btn" disabled={busy} onClick={()=>{setBusy(true);void openSharedRoom(school,value.workspace_id,'Spotlight · '+value.title).then(()=>{store.getState().setView('topology');navigateClassroom(false);}).catch(e=>setError(e instanceof Error?e.message:'The spotlight could not open.')).finally(()=>setBusy(false));}}>View live spotlight</button></>}</section>;
}
export function ClassAnnouncements({school,assignment}:{school:string;assignment:string}){
  const [items,setItems]=useState<{id:string;text:string;instructor:string;created_at:string}[]>([]),[error,setError]=useState('');
  useEffect(()=>{const abort=new AbortController(),refresh=()=>void schoolRequest<{items:typeof items}>(schoolPath(school,`/assignments/${assignment}/announcements`),{signal:abort.signal}).then(value=>{if(!abort.signal.aborted){setItems(value.items);setError('');}}).catch(e=>{if(!abort.signal.aborted)setError(e instanceof Error?e.message:'Class instructions could not be checked.');});refresh();const timer=setInterval(refresh,10_000);return()=>{abort.abort();clearInterval(timer);};},[school,assignment]);
  return items.length||error?<details className="classroom-announcements" open><summary>Instructor announcements</summary>{error&&<p role="alert">{error}</p>}{items.map(item=><div key={item.id}><strong>{item.instructor} · {new Date(item.created_at).toLocaleString()}</strong><p style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{item.text}</p></div>)}</details>:null;
}
