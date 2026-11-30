import { useEffect,useRef,useState } from 'react';
import { requestKey,schoolPath,schoolRequest,type Page } from './client';

interface Package {id:string;lms_origin:string;mastery:number;enabled:boolean;outdated:boolean;revision:number;created_at:string}
function download(result:{filename:string;zip:string}){
  const bytes=Uint8Array.from(atob(result.zip),char=>char.charCodeAt(0)),url=URL.createObjectURL(new Blob([bytes],{type:'application/zip'})),link=document.createElement('a');link.href=url;link.download=result.filename;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
export function ScormExport({school,assignment}:{school:string;assignment:string}){
  const [expanded,setExpanded]=useState(false),[origins,setOrigins]=useState<string[]>([]),[origin,setOrigin]=useState(''),[mastery,setMastery]=useState(70);
  const [items,setItems]=useState<Package[]>([]),[next,setNext]=useState<string|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
  const retry=useRef<{signature:string;key:string}>(),path=(tail:string)=>schoolPath(school,tail);
  async function load(after?:string,signal?:AbortSignal){const result=await schoolRequest<Page<Package>>(path(`/assignments/${assignment}/scorm`+(after?'?after='+after:'')),{signal});if(!signal?.aborted){setItems(old=>after?[...old,...result.items]:result.items);setNext(result.next);}}
  useEffect(()=>{if(!expanded)return;const controller=new AbortController();void Promise.all([load(undefined,controller.signal),schoolRequest<{origins:string[]}>(path('/scorm/settings'),{signal:controller.signal}).then(result=>{if(!controller.signal.aborted){setOrigins(result.origins);setOrigin(old=>result.origins.includes(old)?old:result.origins[0]??'');}})]).catch(error=>{if(!controller.signal.aborted)setError(String(error));});return()=>controller.abort();},[school,assignment,expanded]);
  async function work(action:()=>Promise<void>){setBusy(true);setError('');setNotice('');try{await action();}catch(error){setError(error instanceof Error?error.message:'The SCORM package could not be saved.');}finally{setBusy(false);}}
  async function exportPackage(){
    const signature=JSON.stringify([assignment,origin,mastery]);if(retry.current?.signature!==signature)retry.current={signature,key:requestKey()};
    const result=await schoolRequest<{filename:string;zip:string}>(path(`/assignments/${assignment}/scorm`),{method:'POST',body:{origin,mastery},key:retry.current.key});
    download(result);
    await load();retry.current=undefined;setNotice('SCORM 1.2 package downloaded. Import it into the approved LMS.');
  }
  return <details className="school-section" onToggle={event=>setExpanded(event.currentTarget.open)}><summary>Export for a legacy LMS</summary>
    <p>Export a SCORM 1.2 package that opens this hosted assignment and returns completion and the reviewed score. Learners need a school account, class enrollment, network access and a new window. Workspaces and collaboration remain on the school server; the package does not provide an offline simulator or automatic LMS identity mapping.</p>
    {error&&<p className="school-error" role="alert">{error}</p>}{notice&&<p className="school-notice" role="status">{notice}</p>}
    {!origins.length?<p>A school administrator must approve an LMS origin in LMS connections → Legacy SCORM settings.</p>:<form className="school-inline-form" onSubmit={event=>{event.preventDefault();void work(exportPackage);}}>
      <label>LMS origin<select aria-label="SCORM LMS origin" value={origin} disabled={busy} onChange={event=>setOrigin(event.target.value)}>{origins.map(value=><option key={value}>{value}</option>)}</select></label>
      <label>Passing score (%)<input aria-label="SCORM passing score" type="number" min={0} max={100} required value={mastery} disabled={busy} onChange={event=>setMastery(Number(event.target.value))}/></label>
      <button className="btn" disabled={busy||!origin}>Download SCORM 1.2 package</button>
    </form>}
    <ul className="school-roster">{items.map(item=><li key={item.id}><span>{item.lms_origin} · pass at {item.mastery}% · {new Date(item.created_at).toLocaleString()} · package {item.id.slice(0,8)} · {item.outdated?'Needs a new export':item.enabled?'Enabled':'Disabled'}</span><div className="studio-actions"><button className="btn" disabled={busy} onClick={()=>void work(async()=>download(await schoolRequest<{filename:string;zip:string}>(path('/scorm/packages/'+item.id+'/download'))))}>Download package {item.id.slice(0,8)}</button><button className="btn" disabled={busy||!item.enabled&&item.outdated} onClick={()=>void work(async()=>{await schoolRequest(path('/scorm/packages/'+item.id),{method:'PUT',revision:item.revision,body:{enabled:!item.enabled}});await load();setNotice(item.enabled?'SCORM package disabled.':'SCORM package enabled.');})}>{item.enabled?'Disable':'Enable'} package {item.id.slice(0,8)}</button></div></li>)}</ul>
    {next&&<button className="btn" disabled={busy} onClick={()=>void work(()=>load(next))}>More SCORM packages</button>}
  </details>;
}
