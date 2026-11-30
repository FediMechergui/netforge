import { useEffect,useState } from 'react';
import { schoolPath,schoolRequest } from './client';
import { assessmentMessage,downloadSchoolFile,type GradebookPage,type GradebookRow } from './assessment-types';

/** Quote every field and neutralize spreadsheet formulas, including leading control/space characters. */
export const csvCell=(value:unknown):string=>{const raw=String(value??'');return '"'+(/^[\s\u0000-\u001f]*[=+@-]/.test(raw)?"'"+raw:raw).replaceAll('"','""')+'"';};
export function gradebookCsv(rows:GradebookRow[]):string {
  const lines:unknown[][]=[['Student ID','Student','Enrollment','Attempts','Pending','Selected attempt','Score (%)','Status','Kind','Criterion','Points','Available']];
  for(const row of rows){const selected=row.selected,base=[row.user_id,row.display_name,row.state,row.attempts,row.pending,selected?.attempt,selected?.score.percent,selected?.status??'No submission'];lines.push([...base,'Overall','','','']);
    for(const task of selected?.tasks??[])lines.push([...base,'Task',task.title,task.pending?'Pending':task.points,task.total]);
    for(const objective of selected?.objectives??[])lines.push([...base,'Objective',objective.description,objective.pending?'Pending':objective.points,objective.total]);
  }
  return '\uFEFF'+lines.map(line=>line.map(csvCell).join(',')).join('\r\n')+'\r\n';
}
export function Gradebook({school,assignment,onOpen}:{school:string;assignment:string;onOpen:(id:string)=>void}){
  const [rows,setRows]=useState<GradebookRow[]>([]),[next,setNext]=useState<string|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false),[kind,setKind]=useState<'overall'|'tasks'|'objectives'>('overall');
  const [selection,setSelection]=useState('highest');
  const path=(after?:string)=>schoolPath(school,`/assignments/${assignment}/gradebook`+(after?'?after='+after:''));
  async function load(after?:string){const page=await schoolRequest<GradebookPage>(path(after));setRows(old=>after?[...old,...page.items]:page.items);setNext(page.next);setSelection(page.assignment.scoreSelection);}
  async function work(action:()=>Promise<void>){setBusy(true);setError('');try{await action();}catch(e){setError(assessmentMessage(e));}finally{setBusy(false);}}
  useEffect(()=>{void work(()=>load());},[school,assignment]);
  const columns=kind==='overall'?[]:[...new Map(rows.flatMap(r=>kind==='tasks'?(r.selected?.tasks??[]).map(c=>({id:c.id,title:c.title})):(r.selected?.objectives??[]).map(c=>({id:c.id,title:c.description}))).map(c=>[c.id,c])).values()];
  async function exportCsv(){const all:GradebookRow[]=[];let after:string|null=null;do{const page:GradebookPage=await schoolRequest(path(after??undefined));all.push(...page.items);after=page.next;}while(after);downloadSchoolFile(`gradebook-${assignment}.csv`,gradebookCsv(all),'text/csv;charset=utf-8');}
  return <section className="school-section" aria-busy={busy}><h3>Gradebook</h3>{error&&<p role="alert" className="school-error">{error}</p>}
    <div className="studio-actions"><label>View<select aria-label="View" value={kind} onChange={e=>setKind(e.target.value as typeof kind)}><option value="overall">Overall scores</option><option value="tasks">By task</option><option value="objectives">By objective</option></select></label><button className="btn" disabled={busy} onClick={()=>void work(()=>load())}>Refresh gradebook</button><button className="btn" disabled={busy} onClick={()=>void work(exportCsv)}>Export complete gradebook CSV</button></div>
    <p className="dim">Uses the {selection==='highest'?'highest assessed score':'latest submitted attempt'}. Task and objective points show rubric evidence before overall penalties, bonuses and overrides.</p>
    <div className="school-table-scroll"><table><thead><tr><th scope="col">Learner</th><th scope="col">Attempts</th><th scope="col">Score</th>{columns.map(c=><th scope="col" key={c.id}>{c.title}</th>)}<th scope="col">Selected submission</th></tr></thead>
      <tbody>{rows.map(row=><tr key={row.user_id}><th scope="row">{row.display_name}{row.state!=='active'?' (removed)':''}</th><td>{row.attempts}{row.pending?` · ${row.pending} pending`:''}</td><td>{row.selected?row.selected.score.percent==null?'Pending':row.selected.score.percent+'%':'No submission'}</td>{columns.map(c=>{const cell=(kind==='tasks'?row.selected?.tasks:row.selected?.objectives)?.find(t=>t.id===c.id);return <td key={c.id}>{cell?cell.pending?'Pending':`${Number(cell.points.toFixed(2))} / ${cell.total}`:'—'}</td>;})}<td>{row.selected&&<button className="school-text-button" onClick={()=>onOpen(row.selected!.id)}>Review attempt {row.selected.attempt}</button>}</td></tr>)}</tbody></table></div>
    {!rows.length&&<p>No learners are enrolled in this class yet.</p>}{next&&<button className="btn" disabled={busy} onClick={()=>void work(()=>load(next))}>More learners</button>}
  </section>;
}
