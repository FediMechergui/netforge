import { useEffect,useRef,useState } from 'react';
import type { LabTask } from '@netforge/engine';
import { stringifyYaml } from '@netforge/engine/pure';
import type { StudioContent } from './content-types';
import { schoolPath,schoolRequest } from './client';

export function TaskYamlEditor({school,content,onApply}:{school:string;content:StudioContent;onApply:(tasks:LabTask[])=>void}){
  const [text,setText]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false),[notice,setNotice]=useState('');
  const current=useRef(content),request=useRef<AbortController>();current.current=content;
  useEffect(()=>()=>request.current?.abort(),[]);
  async function apply(){setBusy(true);setError('');setNotice('');const base=content,abort=request.current=new AbortController();try{const result=await schoolRequest<{tasks:LabTask[]}>(schoolPath(school,'/authoring/task-yaml'),{method:'POST',body:{text,document:content.document},signal:abort.signal});if(abort.signal.aborted)return;if(current.current!==base)throw new Error('The draft changed during validation. Validate the YAML again against the current draft.');onApply(result.tasks);setNotice('Task YAML validated and applied to this draft. Save the draft to persist it.');}catch(e){if(!abort.signal.aborted)setError(e instanceof Error?e.message:'Task YAML could not be read.');}finally{if(!abort.signal.aborted)setBusy(false);}}
  return <details className="school-section studio-yaml"><summary>Author tasks with YAML</summary>
    <p>Load the current tasks, edit them, then validate and apply the replacement. Both explicit <code>kind</code> fields and short forms such as <code>config: {'{ device: R1, path: hostname, equals: Campus }'}</code> are accepted. Task identifiers preserve objective links and hints.</p>
    <button className="btn" disabled={busy} onClick={()=>{setText(stringifyYaml(JSON.parse(JSON.stringify({tasks:content.document.tasks}))));setError('');setNotice('Current tasks loaded into the YAML editor.');}}>Load current tasks as YAML</button>
    <label>Task YAML<textarea aria-label="Task YAML" spellCheck={false} rows={16} maxLength={262144} value={text} onChange={e=>setText(e.target.value)}/></label>
    <button className="btn" disabled={busy||!text.trim()} onClick={()=>void apply()}>Validate and apply task YAML</button>
    {error&&<p role="alert" className="school-error">{error}</p>}{notice&&<p role="status">{notice}</p>}
    <details><summary>Custom expression reference</summary><p>Use <code>expression: {'{ source: \'config("R1", "hostname").includes("Campus")\' }'}</code>. The result must be true or false. Expressions can read <code>devices</code>, <code>links</code>, simulation <code>now</code> in nanoseconds, <code>device(name)</code>, configuration AST values with <code>config(name, path)</code>, and rows with <code>table(name, table)</code>.</p>
      <p>Use <code>endpoint(name)</code> for an endpoint snapshot and <code>range()</code> for the assigned learner’s exercise activity. A check such as <code>range().scopeAccepted === true</code> uses the recorded simulation evidence in a school submission.</p>
      <p>Supported operations include arithmetic, strict comparisons, Boolean operators, conditionals, array <code>some</code>, <code>every</code>, <code>find</code>, <code>filter</code>, <code>map</code>, <code>includes</code> and <code>at</code>, string comparisons, and deterministic Math functions. Arrow callbacks accept a value and optional index. State is read-only; expressions cannot call host APIs, mutate the simulation or run statements.</p>
      <p>Limits: 8,192 source characters, 1,024 expression nodes, 10,000 values per collection, and 50,000 evaluation operations. Failed or over-budget checks do not pass. Recorded submissions retain the state used for assessment.</p>
    </details>
  </details>;
}
