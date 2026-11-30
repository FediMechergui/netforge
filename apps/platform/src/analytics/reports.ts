import {z} from 'zod';
import type {Transaction,TenantIdentity} from '../db.ts';
import type {PlatformConfig} from '../config.ts';
import type {LabContent} from '../content-schema.ts';
import type {AssignmentPolicy,AutomaticGrade} from '../assessment-schema.ts';
import type {LabDocument} from '../../../../packages/engine/src/contracts/lab-document.ts';
import {readArtifact} from '../artifacts.ts';
import {classAccess} from '../classes.ts';
import {labAccess} from '../labs.ts';
import {projectAssessment,type ProjectedReview} from '../assessment-projection.ts';
import {schoolSettings} from './settings.ts';
import {bkt,DEFAULT_BKT,discrimination,quantiles} from './model.ts';

export const reportSchema=z.object({days:z.coerce.number().int().min(1).max(3650).default(90),classId:z.string().uuid().optional(),assignmentId:z.string().uuid().optional(),revisionId:z.string().uuid().optional(),after:z.string().uuid().optional()}).strict();
export type ReportQuery=z.infer<typeof reportSchema>;
interface Filters {classId?:string;assignmentId?:string;labId?:string;revisionId?:string;userIds?:string[];managedOnly?:boolean}
interface RawAttempt {
  id:string;user_id:string;display_name:string;subject_id:string;shared:boolean;submitted_at:string;started_at:string;hint_penalty:number;attempt:number;policy:AssignmentPolicy;
  assignment_id:string;assignment_policy:AssignmentPolicy;assignment_title:string;workspace_id:string;class_id:string;can_manage:boolean;
  lab_revision_id:string;lab_id:string;revision_title:string;revision_number:number;private_digest:string;status:string;result:AutomaticGrade|null;static_result:AutomaticGrade|null;needs_review:boolean|null;manual_scores:ProjectedReview['manual_scores']|null;override_percent:string|null;
}
type Observation=Omit<RawAttempt,'result'|'static_result'|'private_digest'|'manual_scores'|'override_percent'|'policy'|'assignment_policy'>&ReturnType<typeof projectAssessment>&{visible:boolean;misconceptions:string[];estimatedMinutes:number};
const MAX_ATTEMPTS=1000;
const MAX_REVISIONS=32,MAX_GROUPS=200;
// Every query independently limits records to managed classes or the caller's own enrolled classes.
const managed=`($2='administrator' OR ($2='instructor' AND (c.owner_id=$3 OR EXISTS(SELECT 1 FROM enrollments ce WHERE ce.tenant_id=c.tenant_id AND ce.class_id=c.id AND ce.user_id=$3 AND ce.role='instructor' AND ce.state='active'))))`;
const accessible=`(${managed} OR (p.user_id=$3 AND EXISTS(SELECT 1 FROM enrollments se WHERE se.tenant_id=c.tenant_id AND se.class_id=c.id AND se.user_id=$3 AND se.state='active' AND se.role='student')))`;
function parameters(actor:TenantIdentity,since:Date,filters:Filters){return [actor.tenantId,actor.role,actor.userId,since,filters.classId??null,filters.assignmentId??null,filters.labId??null,filters.revisionId??null,filters.userIds??null];}
const filterSql=`c.tenant_id=$1 AND ${accessible} AND ($5::uuid IS NULL OR c.id=$5) AND ($6::uuid IS NULL OR a.id=$6) AND ($7::uuid IS NULL OR r.lab_id=$7) AND ($8::uuid IS NULL OR r.id=$8) AND ($9::uuid[] IS NULL OR p.user_id=ANY($9))`;
async function observationWindow(tx:Transaction,actor:TenantIdentity,config:PlatformConfig,query:ReportQuery,filters:Filters){
  const settings=await schoolSettings(tx,actor),days=Math.min(settings.retentionDays,query.days),since=new Date(Date.now()-days*86400_000);
  const raw=(await tx.query<RawAttempt>(`SELECT s.id,p.user_id,u.display_name,p.id AS subject_id,l.shared,s.submitted_at,s.started_at,s.hint_penalty,s.attempt,s.policy,
    a.id AS assignment_id,a.policy AS assignment_policy,a.title AS assignment_title,s.workspace_id,c.id AS class_id,${managed} AS can_manage,
    r.id AS lab_revision_id,r.lab_id,r.title AS revision_title,r.number AS revision_number,r.private_digest,j.status,g.result-'evidence' AS result,j.static_result-'evidence' AS static_result,g.needs_review,
    review.manual_scores,review.override_percent
    FROM learning_attempts l JOIN learning_subjects p ON p.tenant_id=l.tenant_id AND p.id=l.subject_id JOIN users u ON u.id=p.user_id
    JOIN submissions s ON s.tenant_id=l.tenant_id AND s.id=l.submission_id JOIN assignments a ON a.tenant_id=s.tenant_id AND a.id=s.assignment_id
    JOIN classes c ON c.tenant_id=a.tenant_id AND c.id=a.class_id JOIN grading_jobs j ON j.tenant_id=s.tenant_id AND j.submission_id=s.id
    JOIN lab_revisions r ON r.tenant_id=j.tenant_id AND r.id=j.lab_revision_id
    LEFT JOIN grade_results g ON g.tenant_id=j.tenant_id AND g.job_id=j.id AND g.generation=j.generation
    LEFT JOIN LATERAL (SELECT manual_scores,override_percent FROM grade_reviews WHERE tenant_id=s.tenant_id AND submission_id=s.id AND grade_generation=j.generation AND j.status IN ('complete','review') ORDER BY revision DESC LIMIT 1) review ON true
    WHERE ${filterSql} ${filters.managedOnly?'AND '+managed:''} AND l.collected_at>=$4 ORDER BY s.submitted_at DESC,s.id DESC,p.id DESC LIMIT ${MAX_ATTEMPTS+1}`,parameters(actor,since,filters))).rows;
  const cache=new Map<string,Pick<LabContent,'document'|'objectives'|'taskObjectives'|'manualRubric'|'estimatedMinutes'>>(),observations:Observation[]=[];
  let skipped=0;
  for(const row of raw.slice(0,MAX_ATTEMPTS).reverse()){
    const {result,static_result,private_digest,manual_scores,override_percent,policy,assignment_policy,...metadata}=row;
    const visible=row.can_manage||assignment_policy.feedback==='immediate'||assignment_policy.feedbackReleased||(assignment_policy.feedback==='after-close'&&!!assignment_policy.closesAt&&Date.now()>=Date.parse(assignment_policy.closesAt));
    // Withheld results are never read into a learner's mastery model, task report or misconception summary.
    if(!visible){observations.push({...metadata,visible:false,score:{automaticPoints:0,manualPoints:0,totalPoints:0,hintPenalty:0,attemptPenalty:0,latePenalty:0,timeBonus:0,percent:null,needsReview:true},tasks:[],objectives:[],misconceptions:[],estimatedMinutes:0});continue;}
    let content=cache.get(private_digest);if(!content){
      if(cache.size>=MAX_REVISIONS){skipped++;continue;}
      const full=await readArtifact(config,actor.tenantId,private_digest) as LabContent;
      // Cache grading metadata only; large topologies, solutions and action journals are discarded.
      content={document:{tasks:(full.document as LabDocument).tasks},objectives:full.objectives,taskObjectives:full.taskObjectives,manualRubric:full.manualRubric,estimatedMinutes:full.estimatedMinutes};cache.set(private_digest,content);
    }
    const grade=result?{...result,review:row.needs_review??false}:row.status==='review'&&static_result?{...static_result,review:true}:null;
    const details=projectAssessment(content,row,grade,manual_scores?{manual_scores,override_percent}:undefined);
    observations.push({...metadata,...details,visible:true,estimatedMinutes:content.estimatedMinutes,misconceptions:row.can_manage?grade?.results.filter(task=>!task.pass&&!task.status&&task.misconception).map(task=>task.misconception!)??[]:[]});
  }
  return {observations,since,settings,window:{days,requestedDays:query.days,from:since.toISOString(),through:new Date().toISOString(),limited:raw.length>MAX_ATTEMPTS||skipped>0,attemptLimit:MAX_ATTEMPTS,revisionLimit:MAX_REVISIONS,skippedRevisions:skipped>0,activityLimited:false,workspaceLimit:5000,collectionEnabled:settings.analytics}};
}
async function activity(tx:Transaction,actor:TenantIdentity,since:Date,filters:Filters){
  const from=`FROM learning_events e JOIN learning_subjects p ON p.tenant_id=e.tenant_id AND p.id=e.subject_id JOIN assignments a ON a.tenant_id=e.tenant_id AND a.id=e.assignment_id JOIN classes c ON c.tenant_id=a.tenant_id AND c.id=a.class_id JOIN lab_revisions r ON r.tenant_id=e.tenant_id AND r.id=e.lab_revision_id WHERE ${filterSql} ${filters.managedOnly?'AND '+managed:''} AND e.occurred_at>=$4`;
  const values=parameters(actor,since,filters);
  const totals=(await tx.query<{kind:string;amount:number;events:number}>(`SELECT e.kind,sum(e.amount)::float8 AS amount,count(*)::float8 AS events ${from} GROUP BY e.kind`,values)).rows;
  const commands=(await tx.query<{label:string;count:number;errors:number}>(`SELECT e.label,count(*)::float8 AS count,count(*) FILTER(WHERE e.error_code IS NOT NULL)::float8 AS errors ${from} AND e.kind='command' GROUP BY e.label ORDER BY errors DESC,count(*) DESC,e.label LIMIT 200`,values)).rows;
  const workspaces=(await tx.query<{workspace_id:string;user_id:string;lab_revision_id:string;seconds:number;opened:boolean}>(`SELECT e.workspace_id,p.user_id,e.lab_revision_id,coalesce(sum(e.amount) FILTER(WHERE e.kind='active-time'),0)::integer AS seconds,bool_or(e.kind='workspace-opened') AS opened ${from} GROUP BY e.workspace_id,p.user_id,e.lab_revision_id ORDER BY max(e.occurred_at) DESC,e.workspace_id,p.user_id LIMIT 5001`,values)).rows;
  return {activeSeconds:totals.find(t=>t.kind==='active-time')?.amount??0,hints:totals.find(t=>t.kind==='hint')?.events??0,openedWorkspaces:totals.find(t=>t.kind==='workspace-opened')?.events??0,commands,workspaces:workspaces.slice(0,5000),activityLimited:workspaces.length>5000};
}
function summarize(rows:Observation[]){
  const objectives=new Map<string,{key:string;id:string;description:string;labId:string;labTitle:string;correct:number;shared:number;evidence:boolean[]}>();
  const tasks=new Map<string,{key:string;title:string;labTitle:string;revision:number;attempts:number;missed:number}>(),misconceptions=new Map<string,number>();
  let reviewed=0,pending=0,shared=0;
  for(const row of rows){
    if(row.score.percent===null||row.score.needsReview){pending++;continue;}reviewed++;if(row.shared)shared++;
    for(const objective of row.objectives){
      const key=row.lab_id+':'+objective.id,entry=objectives.get(key)??{key,id:objective.id,description:objective.description,labId:row.lab_id,labTitle:row.revision_title,correct:0,shared:0,evidence:[]};
      if(!objective.pending&&objective.total>0){if(row.shared)entry.shared++;else{const correct=objective.points/objective.total>=.8;entry.correct+=Number(correct);entry.evidence.push(correct);}}
      objectives.set(key,entry);
    }
    for(const task of row.tasks){if(task.pending||task.total<=0)continue;const key=row.lab_revision_id+':'+task.id,entry=tasks.get(key)??{key,title:task.title,labTitle:row.revision_title,revision:row.revision_number,attempts:0,missed:0};entry.attempts++;if(task.points/task.total<.8)entry.missed++;tasks.set(key,entry);}
    for(const tag of new Set(row.misconceptions))misconceptions.set(tag,(misconceptions.get(tag)??0)+1);
  }
  return {attempts:rows.length,reviewed,pending,sharedAttempts:shared,
    objectives:[...objectives.values()].map(({evidence,...entry})=>({...entry,estimate:evidence.length?bkt(evidence).probability:null,observations:evidence.length})).sort((a,b)=>(a.estimate??2)-(b.estimate??2)||a.key.localeCompare(b.key)),
    tasks:[...tasks.values()].sort((a,b)=>b.missed/b.attempts-a.missed/a.attempts||a.key.localeCompare(b.key)),
    misconceptions:[...misconceptions].map(([tag,count])=>({tag,count})).sort((a,b)=>b.count-a.count||a.tag.localeCompare(b.tag)),
  };
}
const model={name:'BKT-4/no-forgetting/v1',parameters:DEFAULT_BKT,calibrated:false,correctThreshold:.8,sharedAttempts:'Excluded from individual mastery estimates.',objectiveIdentity:'Lab family and objective ID; revisions of that lab share the objective identity.',source:'https://doi.org/10.1007/BF01099821'};
function boundedSummary<T extends ReturnType<typeof summarize>>(summary:T){return {...summary,objectives:summary.objectives.slice(0,MAX_GROUPS),tasks:summary.tasks.slice(0,MAX_GROUPS),misconceptions:summary.misconceptions.slice(0,MAX_GROUPS),summaryLimited:summary.objectives.length>MAX_GROUPS||summary.tasks.length>MAX_GROUPS||summary.misconceptions.length>MAX_GROUPS};}
export async function learnerReport(tx:Transaction,actor:TenantIdentity,config:PlatformConfig,query:ReportQuery){
  if(query.classId)await classAccess(tx,actor,query.classId);
  const filters={userIds:[actor.userId],classId:query.classId,assignmentId:query.assignmentId},data=await observationWindow(tx,actor,config,query,filters),usage=await activity(tx,actor,data.since,filters);
  const {workspaces,activityLimited,...totals}=usage;data.window.activityLimited=activityLimited;
  return {window:data.window,model,...boundedSummary(summarize(data.observations)),activity:totals,timeDistribution:quantiles(workspaces.filter(w=>w.seconds>0).map(w=>w.seconds)),notes:['Only data collected while permitted is included.','Active time estimates visible, recently active browser use; it does not measure attention.','Mastery uses reviewed individual objective outcomes; a total-score override does not invent missing objective evidence.']};
}
export async function classReport(tx:Transaction,actor:TenantIdentity,config:PlatformConfig,classId:string,query:ReportQuery){
  const classroom=await classAccess(tx,actor,classId,true);
  const roster=(await tx.query<{user_id:string;display_name:string;state:string}>(`SELECT e.user_id,u.display_name,e.state FROM enrollments e JOIN users u ON u.id=e.user_id WHERE e.tenant_id=$1 AND e.class_id=$2 AND e.role='student' AND u.state<>'deleted' AND ($3::uuid IS NULL OR e.user_id>$3) ORDER BY e.user_id LIMIT 21`,[actor.tenantId,classId,query.after??null])).rows;
  const people=roster.slice(0,20),filters={classId,userIds:people.map(p=>p.user_id),assignmentId:query.assignmentId},data=await observationWindow(tx,actor,config,query,filters),usage=await activity(tx,actor,data.since,filters);
  const students=people.map(person=>({...person,...summarize(data.observations.filter(row=>row.user_id===person.user_id)),activeSeconds:usage.workspaces.filter(w=>w.user_id===person.user_id).reduce((sum,w)=>sum+w.seconds,0)}));
  const summary=summarize(data.observations),{workspaces,activityLimited,...totals}=usage;data.window.activityLimited=activityLimited;
  const cohort=summary.objectives.map(objective=>{const known=students.map(s=>s.objectives.find(o=>o.key===objective.key)).filter(o=>o?.estimate!=null);return {...objective,estimate:known.length?known.reduce((sum,o)=>sum+o!.estimate!,0)/known.length:null,observedStudents:known.length,belowThreshold:known.filter(o=>o!.observations>=3&&o!.estimate!<.7).length};});
  const reteach=cohort.map(({key,description,labTitle,observedStudents,belowThreshold})=>({key,description,labTitle,observedStudents,belowThreshold})).sort((a,b)=>b.belowThreshold-a.belowThreshold||a.key.localeCompare(b.key));
  const selected=cohort.sort((a,b)=>(a.estimate??2)-(b.estimate??2)||a.key.localeCompare(b.key)).slice(0,MAX_GROUPS),keys=new Set(selected.map(o=>o.key)),bounded=boundedSummary(summary);
  return {classroom:{id:classroom.id,name:classroom.name},window:data.window,model:{...model,cohortAggregate:'Mean of individual learner estimates; never a pooled knowledge trace.'},students:students.map(student=>({...boundedSummary(student),objectives:student.objectives.filter(o=>keys.has(o.key))})),activity:totals,objectives:selected,tasks:bounded.tasks,misconceptions:bounded.misconceptions,summaryLimited:bounded.summaryLimited,reteach:reteach.slice(0,MAX_GROUPS),next:roster.length>20?people.at(-1)!.user_id:null,scope:'This roster page. Select a learner page or assignment to narrow the report.'};
}
export async function labReport(tx:Transaction,actor:TenantIdentity,config:PlatformConfig,labId:string,query:ReportQuery){
  const lab=await labAccess(tx,actor,labId),filters={labId,revisionId:query.revisionId,managedOnly:true},data=await observationWindow(tx,actor,config,query,filters),usage=await activity(tx,actor,data.since,filters);
  const summary=summarize(data.observations),independent=data.observations.filter(row=>!row.shared&&row.visible&&row.score.percent!==null&&!row.score.needsReview);
  // One latest reviewed observation per learner/revision prevents repeated attempts inflating the pilot sample.
  const latest=new Map<string,Observation>();for(const row of independent)latest.set(row.user_id+':'+row.lab_revision_id,row);
  const revisions=(await tx.query<{id:string;number:number;title:string}>('SELECT id,number,title FROM lab_revisions WHERE tenant_id=$1 AND lab_id=$2 AND ($3::uuid IS NULL OR id=$3) ORDER BY number DESC LIMIT 100',[actor.tenantId,labId,query.revisionId??null])).rows;
  data.window.activityLimited=usage.activityLimited;
  const pilots=revisions.map(revision=>{
    const rows=[...latest.values()].filter(row=>row.lab_revision_id===revision.id),time=usage.workspaces.filter(w=>w.lab_revision_id===revision.id&&w.seconds>0),started=new Set(usage.workspaces.filter(w=>w.lab_revision_id===revision.id&&w.opened).map(w=>w.user_id)),completed=new Set(data.observations.filter(row=>row.lab_revision_id===revision.id&&row.score.percent!==null&&!row.score.needsReview).map(row=>row.user_id));
    for(const userId of completed)started.add(userId);
    const distribution=quantiles(time.map(w=>w.seconds)),taskMap=new Map<string,{id:string;title:string;rows:{item:number;other:number}[];passed:number;observed:number}>();
    for(const row of rows)for(const task of row.tasks){
      if(task.pending||task.total<=0)continue;const item=taskMap.get(task.id)??{id:task.id,title:task.title,rows:[],passed:0,observed:0},others=row.tasks.filter(t=>t.id!==task.id&&!t.pending&&t.total>0),otherTotal=others.reduce((n,t)=>n+t.total,0);
      item.observed++;if(task.points/task.total>=.8)item.passed++;if(otherTotal>0)item.rows.push({item:task.points/task.total,other:others.reduce((n,t)=>n+t.points,0)/otherTotal});taskMap.set(task.id,item);
    }
    const tasks=[...taskMap.values()].map(({rows,...task})=>({...task,discrimination:discrimination(rows)}));
    const suggestions:string[]=[];
    if(rows.length<5)suggestions.push('Collect at least five independent reviewed learner attempts before revising difficulty.');
    else{
      const pass=rows.filter(row=>row.score.percent!>=80).length/rows.length;
      if(pass<.4)suggestions.push('Review prerequisite instruction and frequently missed tasks before increasing difficulty.');
      if(pass>.95)suggestions.push('Consider a more challenging variation if this lab is intended to distinguish advanced performance.');
      if(tasks.some(t=>t.discrimination.value!==null&&t.discrimination.value<0))suggestions.push('Review negatively discriminating tasks for ambiguous instructions or grading errors.');
      if(distribution.count>=5&&distribution.median!==null&&rows[0]&&distribution.median>rows[0].estimatedMinutes*90)suggestions.push('The observed median exceeds the authored estimate by more than 50%; consider revising the expected duration.');
    }
    return {...revision,independentLearners:rows.length,startedLearners:started.size,completedLearners:completed.size,completionRate:started.size?completed.size/started.size:null,passRate:rows.length?rows.filter(row=>row.score.percent!>=80).length/rows.length:null,timeDistribution:distribution,suggestedMinutes:!usage.activityLimited&&distribution.count>=5&&distribution.median!==null?Math.max(1,Math.ceil(distribution.median/60)):null,tasks,suggestions};
  });
  return {lab:{id:lab.id,title:lab.title},window:data.window,pilots,misconceptions:summary.misconceptions.slice(0,MAX_GROUPS),scope:'Collected attempts in classes you manage. Pilot discrimination is corrected item–total correlation within each lab revision; shared attempts are excluded. Up to 100 lab versions and 200 misconception tags are shown.'};
}
export async function commandSequence(tx:Transaction,actor:TenantIdentity,classId:string,userId:string,query:ReportQuery,before?:string){
  await classAccess(tx,actor,classId,userId!==actor.userId);const settings=await schoolSettings(tx,actor),since=new Date(Date.now()-Math.min(settings.retentionDays,query.days)*86400_000);
  const filters={classId,userIds:[userId],assignmentId:query.assignmentId},rows=(await tx.query<{id:string;label:string;error_code:string|null;occurred_at:string;workspace_id:string}>(`SELECT e.id::text,e.label,e.error_code,e.occurred_at,e.workspace_id FROM learning_events e JOIN learning_subjects p ON p.tenant_id=e.tenant_id AND p.id=e.subject_id JOIN assignments a ON a.tenant_id=e.tenant_id AND a.id=e.assignment_id JOIN classes c ON c.tenant_id=a.tenant_id AND c.id=a.class_id JOIN lab_revisions r ON r.tenant_id=e.tenant_id AND r.id=e.lab_revision_id WHERE ${filterSql} AND e.kind='command' AND e.occurred_at>=$4 AND ($10::bigint IS NULL OR e.id<$10) ORDER BY e.id DESC LIMIT 51`,[...parameters(actor,since,filters),before??null])).rows;
  return {items:rows.slice(0,50).map(row=>({...row,occurred_at:new Date(row.occurred_at).toISOString()})),next:rows.length>50?rows[49]!.id:null,redaction:'Fixed command names only. Arguments, output and interactive answers are not collected. At most 10,000 command events per learner per hour; personal-workspace events are browser reported.'};
}
