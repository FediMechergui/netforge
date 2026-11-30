import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { LabDocument } from '../../../packages/engine/src/contracts/lab-document.js';
import { audit,type Transaction,type TenantIdentity } from './db.ts';
import { ApiError,assertFound } from './errors.ts';
import { idempotent,parse,expectedRevision } from './http.ts';
import { assignmentAccess,assertGraderBuild,revisionContent } from './assignments.ts';
import { workspaceAccess } from './workspaces.ts';
import { readArtifact,storeArtifact } from './artifacts.ts';
import { submissionSchema,gradeReviewSchema,regradeSchema,type AssignmentPolicy,type AutomaticGrade } from './assessment-schema.ts';
import type { PlatformConfig } from './config.ts';
import type { LabContent } from './content-schema.ts';
import { learnerFeedback } from './assessment-feedback.ts';
import { gradingWorkspace,requireSavedRoom } from './workspace-runtime.ts';
import {recordLearningAttempt} from './analytics/capture.ts';
import {projectAssessment} from './assessment-projection.ts';

interface SubmissionRow {id:string;assignment_id:string;workspace_id:string;lab_revision_id:string;owner_id:string;submitted_by:string;attempt:number;workspace_digest:string;runtime_digest:string|null;engine_build:string;policy:AssignmentPolicy;hint_penalty:number;started_at:string;submitted_at:string}
export async function submissionAccess(tx:Transaction,actor:TenantIdentity,id:string,manage=false){
  const submission=assertFound((await tx.query<SubmissionRow>('SELECT * FROM submissions WHERE tenant_id=$1 AND id=$2',[actor.tenantId,id])).rows[0]);
  const assignment=await assignmentAccess(tx,actor,submission.assignment_id,manage);
  if(!assignment.can_manage&&!(await tx.query('SELECT 1 FROM submission_participants WHERE tenant_id=$1 AND submission_id=$2 AND user_id=$3',[actor.tenantId,id,actor.userId])).rowCount)throw new ApiError(404,'not_found','This submission is unavailable.');
  return {submission,assignment};
}
export async function submitWorkspace(tx:Transaction,actor:TenantIdentity,request:IncomingMessage,config:PlatformConfig,assignmentId:string,input:unknown){
  const body=parse(submissionSchema,input);
  const access=await workspaceAccess(tx,actor,body.workspaceId);
  if(access.workspace.assignment_id!==assignmentId)throw new ApiError(404,'not_found','This workspace does not belong to the assignment.');
  if(!access.canEdit)throw new ApiError(403,'workspace_read_only','Only workspace editors can submit this work.');
  return idempotent(tx,actor,request,`assignments.${assignmentId}.submit`,body,201,async()=>{
    const {workspace,assignment}=await workspaceAccess(tx,actor,body.workspaceId,true,true);
    if(workspace.revision!==body.workspaceRevision)throw new ApiError(409,'revision_conflict','Save or reload the latest workspace before submitting.');
    await requireSavedRoom(tx,actor,workspace.id);
    const participants=(await tx.query<{user_id:string}>(`SELECT e.user_id FROM enrollments e JOIN memberships m ON m.tenant_id=e.tenant_id AND m.user_id=e.user_id
      WHERE e.tenant_id=$1 AND e.class_id=$2 AND e.role='student' AND e.state='active' AND m.state='active'
      AND (e.user_id=$3 OR EXISTS(SELECT 1 FROM workspace_members w WHERE w.tenant_id=e.tenant_id AND w.workspace_id=$4 AND w.user_id=e.user_id AND w.role='editor'))
      ORDER BY e.user_id`,[actor.tenantId,assignment.class_id,workspace.owner_id,workspace.id])).rows.map(row=>row.user_id);
    // The same learner cannot evade an assignment limit by joining or creating another team.
    if(!participants.length)participants.push(workspace.owner_id);
    for(const userId of participants)await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`${actor.tenantId}:${assignmentId}:attempt:${userId}`]);
    const previous=(await tx.query<{n:number;last:number}>(`SELECT count(*)::integer AS n,coalesce(max(s.attempt),0)::integer AS last FROM submission_participants p
      JOIN submissions s ON s.tenant_id=p.tenant_id AND s.id=p.submission_id WHERE p.tenant_id=$1 AND s.assignment_id=$2 AND s.lab_revision_id=$3 AND p.user_id=ANY($4::uuid[]) GROUP BY p.user_id`,[actor.tenantId,assignmentId,workspace.lab_revision_id,participants])).rows;
    if(previous.some(row=>row.n>=assignment.policy.attemptLimit))throw new ApiError(409,'attempt_limit','A participant has used all permitted attempts for this assignment.');
    const last=Number((await tx.query<{last:number}>('SELECT coalesce(max(attempt),0) AS last FROM submissions WHERE tenant_id=$1 AND workspace_id=$2',[actor.tenantId,workspace.id])).rows[0]!.last);
    const attempt=Math.max(last,...previous.map(row=>row.last),0)+1;
    await assertGraderBuild(tx,workspace.engine_build);
    const content=await revisionContent(tx,actor,config,workspace.lab_revision_id),saved=await gradingWorkspace(config,actor.tenantId,workspace.content_digest,workspace.runtime_digest);
    if((content.document as LabDocument).faults?.length&&!saved.evidence)throw new ApiError(422,'recorded_work_required','This fault scenario needs recorded simulator actions. Submit its current workspace with action history.');
    const digest=await storeArtifact(tx,actor,config,{content,...saved});
    const hints=Number((await tx.query<{penalty:string}>('SELECT coalesce(sum(penalty),0) AS penalty FROM hint_receipts WHERE tenant_id=$1 AND workspace_id=$2',[actor.tenantId,workspace.id])).rows[0]!.penalty);
    const id=randomUUID(),job=randomUUID();
    await tx.query(`INSERT INTO submissions(tenant_id,id,assignment_id,workspace_id,lab_revision_id,owner_id,submitted_by,attempt,workspace_digest,engine_build,policy,hint_penalty,started_at,runtime_digest)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,[actor.tenantId,id,assignmentId,workspace.id,workspace.lab_revision_id,workspace.owner_id,actor.userId,attempt,workspace.content_digest,workspace.engine_build,assignment.policy,hints,workspace.created_at,workspace.runtime_digest]);
    await tx.query('INSERT INTO submission_participants(tenant_id,submission_id,user_id) SELECT $1,$2,unnest($3::uuid[])',[actor.tenantId,id,participants]);
    await tx.query('INSERT INTO grading_jobs(tenant_id,id,submission_id,lab_revision_id,input_digest,engine_build) VALUES($1,$2,$3,$4,$5,$6)',[actor.tenantId,job,id,workspace.lab_revision_id,digest,workspace.engine_build]);
    await tx.query('INSERT INTO assessment_records(tenant_id,submission_id) VALUES($1,$2)',[actor.tenantId,id]);
    await recordLearningAttempt(tx,actor,{workspace,assignment},id,participants);
    await audit(tx,actor,'submission.accepted',id,{assignmentId,workspaceId:workspace.id,attempt});
    return {id,assignment_id:assignmentId,workspace_id:workspace.id,attempt,status:'queued'};
  });
}
export async function getSubmission(tx:Transaction,actor:TenantIdentity,config:PlatformConfig,id:string,options:{summary?:boolean;contentCache?:Map<string,LabContent>}={}){
  const {submission,assignment}=await submissionAccess(tx,actor,id);
  return submissionDetails(tx,actor,config,submission,assignment,options);
}
/** Own data remains exportable after enrollment removal; feedback release still applies even to a teacher's own attempt. */
export async function personalSubmission(tx:Transaction,actor:TenantIdentity,config:PlatformConfig,id:string){
  const row=assertFound((await tx.query<{submission:SubmissionRow;policy:AssignmentPolicy}>(`SELECT to_jsonb(s) AS submission,a.policy FROM submissions s
    JOIN assignments a ON a.tenant_id=s.tenant_id AND a.id=s.assignment_id WHERE s.tenant_id=$1 AND s.id=$2
    AND (s.owner_id=$3 OR s.submitted_by=$3 OR EXISTS(SELECT 1 FROM submission_participants p WHERE p.tenant_id=s.tenant_id AND p.submission_id=s.id AND p.user_id=$3))`,[actor.tenantId,id,actor.userId])).rows[0]);
  const details=await submissionDetails(tx,actor,config,row.submission,{policy:row.policy,can_manage:false});
  return {...details,work:await readArtifact(config,actor.tenantId,row.submission.workspace_digest)};
}
async function submissionDetails(tx:Transaction,actor:TenantIdentity,config:PlatformConfig,submission:SubmissionRow,assignment:{policy:AssignmentPolicy;can_manage:boolean},options:{summary?:boolean;contentCache?:Map<string,LabContent>}={}){
  const id=submission.id;
  const job=assertFound((await tx.query<{id:string;status:string;generation:number;lab_revision_id:string;static_result:AutomaticGrade|null;failure_code:string|null;updated_at:string}>('SELECT id,status,generation,lab_revision_id,static_result,failure_code,updated_at FROM grading_jobs WHERE tenant_id=$1 AND submission_id=$2',[actor.tenantId,id])).rows[0]);
  const record=assertFound((await tx.query<{revision:number}>('SELECT revision FROM assessment_records WHERE tenant_id=$1 AND submission_id=$2',[actor.tenantId,id])).rows[0]);
  const result=(await tx.query<{result:AutomaticGrade;needs_review:boolean;created_at:string}>(`SELECT ${options.summary?"result - 'evidence'":"result"} AS result,needs_review,created_at FROM grade_results WHERE tenant_id=$1 AND submission_id=$2 AND generation=$3 ORDER BY created_at DESC LIMIT 1`,[actor.tenantId,id,job.generation])).rows[0];
  const review=(await tx.query<{manual_scores:{criterion:string;points:number;feedback:string}[];override_percent:string|null;reason:string;created_at:string;grade_generation:number}>('SELECT manual_scores,override_percent,reason,created_at,grade_generation FROM grade_reviews WHERE tenant_id=$1 AND submission_id=$2 ORDER BY revision DESC LIMIT 1',[actor.tenantId,id])).rows[0];
  const content=options.contentCache?.get(job.lab_revision_id)??await revisionContent(tx,actor,config,job.lab_revision_id),document=content.document as LabDocument;
  if(options.contentCache){if(options.contentCache.size>=20)options.contentCache.clear();options.contentCache.set(job.lab_revision_id,content);}
  const grade=result?{...result.result,review:result.needs_review}:job.status==='review'&&job.static_result?{...job.static_result,review:true}:null;
  const activeReview=review&&['complete','review'].includes(job.status)&&review.grade_generation===job.generation?review:undefined;
  const {score,tasks,objectives}=projectAssessment(content,submission,grade,activeReview);
  const visible=assignment.can_manage||assignment.policy.feedback==='immediate'||assignment.policy.feedbackReleased||(assignment.policy.feedback==='after-close'&&!!assignment.policy.closesAt&&Date.now()>=Date.parse(assignment.policy.closesAt));
  const {workspace_digest:_,runtime_digest:__,policy,...metadata}=submission;
  const learnerGrade=grade?learnerFeedback(grade,document):null;
  const saved=options.summary?undefined:await readArtifact(config,actor.tenantId,submission.workspace_digest) as {responses?:Record<string,string>};
  return {...metadata,status:job.status,revision:record.revision,feedback_visible:visible,can_manage:assignment.can_manage,
    ...(!options.summary?{responses:saved?.responses??{}}:{}),
    ...(visible?{score,grade:assignment.can_manage?grade:learnerGrade,manualRubric:content.manualRubric,review:activeReview??null,tasks,objectives}:{}),
    ...(assignment.can_manage?{grading_revision:job.lab_revision_id,failure_code:job.failure_code,policy}:{}),
  };
}
export async function listSubmissions(tx:Transaction,actor:TenantIdentity,assignmentId:string,limit:number,after?:string){
  const assignment=await assignmentAccess(tx,actor,assignmentId);
  const rows=await tx.query<{id:string}>(`SELECT s.id,s.workspace_id,s.owner_id,u.display_name,s.attempt,s.submitted_at,j.status
    FROM submissions s JOIN users u ON u.id=s.owner_id JOIN grading_jobs j ON j.tenant_id=s.tenant_id AND j.submission_id=s.id
    WHERE s.tenant_id=$1 AND s.assignment_id=$2 AND ($3::uuid IS NULL OR s.id>$3) AND ($4 OR EXISTS(SELECT 1 FROM submission_participants p WHERE p.tenant_id=s.tenant_id AND p.submission_id=s.id AND p.user_id=$5)) ORDER BY s.id LIMIT $6`,[actor.tenantId,assignmentId,after??null,assignment.can_manage,actor.userId,limit+1]);
  const items=rows.rows.slice(0,limit);return {items,next:rows.rows.length>limit?items.at(-1)!.id:null};
}
export async function reviewSubmission(tx:Transaction,actor:TenantIdentity,request:IncomingMessage,config:PlatformConfig,id:string,input:unknown){
  await submissionAccess(tx,actor,id,true);const body=parse(gradeReviewSchema,input);
  const record=assertFound((await tx.query<{revision:number}>('SELECT revision FROM assessment_records WHERE tenant_id=$1 AND submission_id=$2 FOR UPDATE',[actor.tenantId,id])).rows[0]);
  if(record.revision!==expectedRevision(request))throw new ApiError(409,'revision_conflict','This assessment changed. Review its latest result before scoring.');
  const job=assertFound((await tx.query<{lab_revision_id:string;status:string;generation:number}>('SELECT lab_revision_id,status,generation FROM grading_jobs WHERE tenant_id=$1 AND submission_id=$2',[actor.tenantId,id])).rows[0]);
  if(job.status==='queued'||job.status==='leased')throw new ApiError(409,'grading_pending','Wait for the current grading attempt before entering an override.');
  const content=await revisionContent(tx,actor,config,job.lab_revision_id),ids=new Set<string>();
  for(const score of body.manualScores){const criterion=content.manualRubric.find(c=>c.id===score.criterion);if(!criterion||score.points>criterion.points||ids.has(score.criterion))throw new ApiError(400,'invalid_rubric_score','Each rubric criterion must be scored once within its available points.');ids.add(score.criterion);}
  const revision=record.revision+1;
  await tx.query('INSERT INTO grade_reviews(tenant_id,id,submission_id,revision,editor_id,reason,manual_scores,override_percent,grade_generation) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',[actor.tenantId,randomUUID(),id,revision,actor.userId,body.reason,JSON.stringify(body.manualScores),body.overridePercent,job.generation]);
  await tx.query('UPDATE assessment_records SET revision=$3 WHERE tenant_id=$1 AND submission_id=$2',[actor.tenantId,id,revision]);
  await audit(tx,actor,'grade.reviewed',id,{revision,override:body.overridePercent!==null});return getSubmission(tx,actor,config,id);
}
export async function regradeSubmission(tx:Transaction,actor:TenantIdentity,request:IncomingMessage,config:PlatformConfig,id:string,input:unknown){
  const {submission}=await submissionAccess(tx,actor,id,true),body=parse(regradeSchema,input);
  return idempotent(tx,actor,request,`submissions.${id}.regrade`,body,202,async()=>{
    const revisionId=body.labRevisionId??submission.lab_revision_id;
    const revision=assertFound((await tx.query<{engine_build:string;lab_id:string}>('SELECT engine_build,lab_id FROM lab_revisions WHERE tenant_id=$1 AND id=$2',[actor.tenantId,revisionId])).rows[0]);
    const original=assertFound((await tx.query<{lab_id:string}>('SELECT lab_id FROM lab_revisions WHERE tenant_id=$1 AND id=$2',[actor.tenantId,submission.lab_revision_id])).rows[0]);
    if(revision.lab_id!==original.lab_id)throw new ApiError(400,'regrade_revision','Choose a revision of the same lab.');
    await assertGraderBuild(tx,revision.engine_build);
    const content=await revisionContent(tx,actor,config,revisionId),saved=await gradingWorkspace(config,actor.tenantId,submission.workspace_digest,submission.runtime_digest);
    const digest=await storeArtifact(tx,actor,config,{content,...saved});
    await tx.query(`UPDATE grading_jobs SET lab_revision_id=$3,engine_build=$4,input_digest=$5,generation=generation+1,status='queued',attempts=0,lease_token=NULL,lease_until=NULL,static_result=NULL,failure_code=NULL,updated_at=now() WHERE tenant_id=$1 AND submission_id=$2`,[actor.tenantId,id,revisionId,revision.engine_build,digest]);
    await tx.query('UPDATE assessment_records SET revision=revision+1 WHERE tenant_id=$1 AND submission_id=$2',[actor.tenantId,id]);
    await audit(tx,actor,'submission.regrade_requested',id,{labRevisionId:revisionId,reason:body.reason});return {id,status:'queued'};
  });
}
