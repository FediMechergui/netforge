import { useEffect,useState,type FormEvent } from 'react';
import { schoolPath,schoolRequest,requestKey,type Page } from './client';
import { assessmentMessage,downloadSchoolFile,type Submission } from './assessment-types';

interface History {id:string;generation?:number;revision?:number;needs_review?:boolean;reason?:string;created_at:string;override_percent?:string|null;manual_scores?:{criterion:string;points:number;feedback:string}[]}
interface RegradeVersion {id:string;number:number;available:boolean}
export function SubmissionResult({school,id,onChanged}:{school:string;id:string;onChanged?:()=>void}){
  const [result,setResult]=useState<Submission>(),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  const [history,setHistory]=useState<History[]>([]),[reviews,setReviews]=useState<History[]>([]),[nextHistory,setNextHistory]=useState<string|null>(null),[nextReviews,setNextReviews]=useState<string|null>(null);
  const [versions,setVersions]=useState<RegradeVersion[]>([]),[nextVersions,setNextVersions]=useState<string|null>(null),[version,setVersion]=useState('');
  const path=(tail='')=>schoolPath(school,`/submissions/${id}`+tail);
  const pending=result?.status==='queued'||result?.status==='leased';
  async function refresh(){const value=await schoolRequest<Submission>(path());setResult(value);}
  useEffect(()=>{let active=true;void schoolRequest<Submission>(path()).then(value=>{if(active)setResult(value);}).catch(e=>{if(active)setError(assessmentMessage(e));});return()=>{active=false;};},[school,id]);
  useEffect(()=>{if(!pending)return;const timer=setInterval(()=>void refresh().catch(e=>setError(assessmentMessage(e))),2500);return()=>clearInterval(timer);},[pending,school,id]);
  async function work(action:()=>Promise<void>){setBusy(true);setError('');try{await action();}catch(e){setError(assessmentMessage(e));}finally{setBusy(false);}}
  async function loadHistory(kind:'history'|'reviews',after?:string){const p=await schoolRequest<Page<History>>(path('/'+kind+(after?'?after='+after:'')));if(kind==='history'){setHistory(old=>after?[...old,...p.items]:p.items);setNextHistory(p.next);}else{setReviews(old=>after?[...old,...p.items]:p.items);setNextReviews(p.next);}}
  async function loadVersions(after?:string){const p=await schoolRequest<Page<RegradeVersion>>(path('/regrade-revisions'+(after?'?after='+after:'')));setVersions(old=>after?[...old,...p.items]:p.items);setNextVersions(p.next);}
  async function review(event:FormEvent<HTMLFormElement>){event.preventDefault();if(!result)return;const data=new FormData(event.currentTarget);await work(async()=>{
    const manualScores=(result.manualRubric??[]).flatMap((criterion,index)=>{const value=String(data.get('points-'+index)??'');return value===''?[]:[{criterion:criterion.id,points:Number(value),feedback:String(data.get('feedback-'+index)??'')}];});
    const override=String(data.get('override')??'');setResult(await schoolRequest<Submission>(path('/review'),{method:'PUT',revision:result.revision,body:{reason:String(data.get('reason')),manualScores,overridePercent:override===''?null:Number(override)}}));
    await loadHistory('reviews');onChanged?.();
  });}
  return <section className="school-section assessment-result" aria-busy={busy}>
    <h3>Submission result{result?' · attempt '+result.attempt:''}</h3>{error&&<p className="school-error" role="alert">{error}</p>}
    {!result?<p role="status">Loading this submission…</p>:<>
      <p role="status">{pending?'Your submission is saved. '+(result.status==='queued'?'Waiting for the grader.':'Grading is running.'):result.feedback_visible?result.score?.percent==null?'Awaiting instructor review.':`Score: ${result.score.percent}%`:'Your submission has been graded. Feedback will appear when your instructor releases it.'}</p>
      <p className="dim">Submitted {new Date(result.submitted_at).toLocaleString()}</p>
      {result.score&&<dl className="assessment-score"><div><dt>Automatic points</dt><dd>{result.score.automaticPoints}</dd></div><div><dt>Rubric points</dt><dd>{result.score.manualPoints}</dd></div><div><dt>Available</dt><dd>{result.score.totalPoints}</dd></div><div><dt>Hint charges</dt><dd>{result.score.hintPenalty}</dd></div><div><dt>Attempt penalty</dt><dd>{result.score.attemptPenalty}</dd></div><div><dt>Late penalty</dt><dd>{result.score.latePenalty}</dd></div><div><dt>Time bonus</dt><dd>{Number(result.score.timeBonus.toFixed(2))}</dd></div></dl>}
      {result.tasks?.map(task=><div className="assessment-task-result" key={task.id}><h4>{task.title} <span className="dim">{task.pending?'Needs review':`${task.points} / ${task.total}`}</span></h4>
        {result.responses?.[task.id]&&<p className="assessment-response">Learner response: {result.responses[task.id]}</p>}
        {result.grade?.results.find(r=>r.task===task.id)?.assertions.map(check=><p key={check.index}>{check.status?'Review':check.pass?'Passed':'Unfinished'} · {check.detail??`Check ${check.index+1}`}</p>)}
        {result.review?.manual_scores.filter(s=>s.criterion===task.id).map(s=><p key={s.criterion}>{s.feedback}</p>)}
      </div>)}
      {result.review&&<p className="school-notice">Instructor review: {result.review.reason}{result.review.override_percent!==null?` · Final score overridden to ${result.review.override_percent}%`:''}</p>}
      <div className="studio-actions"><button className="btn" disabled={busy} onClick={()=>void work(refresh)}>Refresh result</button><button className="btn" disabled={busy} onClick={()=>void work(async()=>{const value=await schoolRequest<{artifact:unknown}>(path('/artifact'));downloadSchoolFile(`submission-${id}.json`,value.artifact);})}>Download submitted work</button>
        {result.grade?.evidence!==undefined&&<button className="btn" onClick={()=>downloadSchoolFile(`grade-trace-${id}.json`,result.grade!.evidence)}>Download grading trace</button>}</div>
      {result.can_manage&&<>
        {result.failure_code&&<p className="school-notice">Grading needs review: {result.failure_code.replaceAll('_',' ')}. Available static checks are retained above.</p>}
        <details><summary>Rubric scoring and override</summary><form className="school-form" key={result.revision} onSubmit={e=>void review(e)}><fieldset disabled={busy||pending} className="assessment-fields">
          {(result.manualRubric??[]).map((r,index)=>{const score=result.review?.manual_scores.find(s=>s.criterion===r.id);return <fieldset className="studio-task" key={r.id}><legend>{r.title}</legend><p>{r.description}</p><label>Points for {r.title} (0–{r.points})<input name={'points-'+index} type="number" min={0} max={r.points} step="0.01" defaultValue={score?.points??''}/></label><label>Feedback for {r.title}<textarea name={'feedback-'+index} maxLength={4000} defaultValue={score?.feedback??''}/></label></fieldset>;})}
          <label>Override final score (%)<input name="override" type="number" min={0} max={100} step="0.01" defaultValue={result.review?.override_percent??''}/></label><p className="dim">Leave the override empty to use the calculated score. A zero is a valid override. Unscored rubric criteria remain pending.</p>
          <label>Reason for this review<textarea name="reason" minLength={8} maxLength={4000} required/></label><button className="btn btn-primary" type="submit">Save grade review</button>
        </fieldset></form></details>
        <details onToggle={e=>{if(e.currentTarget.open&&!versions.length)void work(()=>loadVersions());}}><summary>Regrade this submission</summary><form className="school-form" onSubmit={e=>{e.preventDefault();const data=new FormData(e.currentTarget);void work(async()=>{await schoolRequest(path('/regrade'),{method:'POST',key:requestKey(),body:{reason:String(data.get('reason')),...(version?{labRevisionId:version}:{})}});await refresh();onChanged?.();});}}><fieldset className="assessment-fields" disabled={busy||pending}>
          <label>Grading revision<select aria-label="Grading revision" value={version} onChange={e=>setVersion(e.target.value)}><option value="">Original submitted revision</option>{versions.map(v=><option key={v.id} value={v.id} disabled={!v.available}>Version {v.number}{v.available?'':' · engine unavailable'}</option>)}</select></label>
          {nextVersions&&<button className="btn" type="button" onClick={()=>void work(()=>loadVersions(nextVersions))}>More grading revisions</button>}
          <label>Reason for regrading<textarea name="reason" required minLength={8} maxLength={4000}/></label><p className="dim">The submitted work stays unchanged. Earlier grades and reviews remain in history. Review any manual scoring again after the new run.</p><button type="submit" className="btn">Queue regrade</button>
        </fieldset></form></details>
        <details onToggle={e=>{if(e.currentTarget.open)void work(async()=>{await loadHistory('history');await loadHistory('reviews');});}}><summary>Grade and review history</summary>
          <ul>{history.map(h=><li key={h.id}>{new Date(h.created_at).toLocaleString()} · grading run {h.generation} · {h.needs_review?'Needs review':'Automatic grading completed'}</li>)}</ul>{nextHistory&&<button className="btn" disabled={busy} onClick={()=>void work(()=>loadHistory('history',nextHistory))}>More grading history</button>}
          <ul>{reviews.map(r=><li key={r.id}><p>{new Date(r.created_at).toLocaleString()} · {r.reason}{r.override_percent!==null?` · Override ${r.override_percent}%`:''}</p>{r.manual_scores?.map(s=><p key={s.criterion}>{s.criterion}: {s.points} points · {s.feedback}</p>)}</li>)}</ul>{nextReviews&&<button className="btn" disabled={busy} onClick={()=>void work(()=>loadHistory('reviews',nextReviews))}>More review history</button>}
        </details>
      </>}
    </>}
  </section>;
}
