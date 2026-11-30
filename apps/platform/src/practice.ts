import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { z } from 'zod';
import type { LabDocument } from '../../../packages/engine/src/contracts/lab-document.js';
import { audit,type Transaction,type TenantIdentity } from './db.ts';
import type { PlatformConfig } from './config.ts';
import { ApiError,assertFound } from './errors.ts';
import { idempotent,parse } from './http.ts';
import { workspaceAccess } from './workspaces.ts';
import { assessmentTime,type AutomaticGrade } from './assessment-schema.ts';
import { assertGraderBuild,revisionContent } from './assignments.ts';
import { readArtifact,storeArtifact } from './artifacts.ts';
import { learnerFeedback } from './assessment-feedback.ts';
import { gradingWorkspace,requireSavedRoom } from './workspace-runtime.ts';

export const practiceSchema=z.object({workspaceRevision:z.number().int().positive()}).strict();
export async function personalPracticeResult(tx:Transaction,actor:TenantIdentity,config:PlatformConfig,id:string){
  const check=assertFound((await tx.query<{id:string;workspace_id:string;workspace_revision:number;lab_revision_id:string;created_at:string;input_digest:string;live:boolean}>(`SELECT p.id,p.workspace_id,p.workspace_revision,p.lab_revision_id,p.created_at,p.input_digest,(a.policy->>'liveFeedback')::boolean AS live
    FROM practice_checks p JOIN workspaces w ON w.tenant_id=p.tenant_id AND w.id=p.workspace_id JOIN assignments a ON a.tenant_id=w.tenant_id AND a.id=w.assignment_id
    WHERE p.tenant_id=$1 AND p.id=$2 AND p.requested_by=$3`,[actor.tenantId,id,actor.userId])).rows[0]);
  const job=assertFound((await tx.query<{status:string;generation:number;static_result:AutomaticGrade|null}>('SELECT status,generation,static_result FROM grading_jobs WHERE tenant_id=$1 AND practice_check_id=$2',[actor.tenantId,id])).rows[0]);
  const {input_digest,live,...metadata}=check,saved=await readArtifact(config,actor.tenantId,input_digest) as {responses?:Record<string,string>};
  if(!live)return {...metadata,status:job.status,responses:saved.responses??{},feedback_visible:false};
  const result=(await tx.query<{result:AutomaticGrade;needs_review:boolean}>('SELECT result,needs_review FROM grade_results WHERE tenant_id=$1 AND practice_check_id=$2 AND generation=$3',[actor.tenantId,id,job.generation])).rows[0];
  const grade=result?{...result.result,review:result.needs_review}:job.status==='review'&&job.static_result?{...job.static_result,review:true}:null;
  const content=grade?await revisionContent(tx,actor,config,check.lab_revision_id):undefined;
  return {...metadata,status:job.status,responses:saved.responses??{},feedback_visible:true,grade:grade?learnerFeedback(grade,content!.document as LabDocument):null};
}
export async function practiceResult(tx:Transaction,actor:TenantIdentity,config:PlatformConfig,id:string){
  const check=assertFound((await tx.query<{id:string;workspace_id:string;workspace_revision:number;lab_revision_id:string;created_at:string}>('SELECT id,workspace_id,workspace_revision,lab_revision_id,created_at FROM practice_checks WHERE tenant_id=$1 AND id=$2',[actor.tenantId,id])).rows[0]);
  const {assignment}=await workspaceAccess(tx,actor,check.workspace_id);
  if(!assignment.policy.liveFeedback&&!assignment.can_manage)throw new ApiError(403,'practice_disabled','Practice feedback is disabled for this assignment.');
  const job=assertFound((await tx.query<{status:string;generation:number;static_result:AutomaticGrade|null;failure_code:string|null}>('SELECT status,generation,static_result,failure_code FROM grading_jobs WHERE tenant_id=$1 AND practice_check_id=$2',[actor.tenantId,id])).rows[0]);
  const result=(await tx.query<{result:AutomaticGrade;needs_review:boolean}>('SELECT result,needs_review FROM grade_results WHERE tenant_id=$1 AND practice_check_id=$2 AND generation=$3',[actor.tenantId,id,job.generation])).rows[0];
  const grade=result?{...result.result,review:result.needs_review}:job.status==='review'&&job.static_result?{...job.static_result,review:true}:null;
  const content=grade?await revisionContent(tx,actor,config,check.lab_revision_id):undefined;
  return {...check,status:job.status,grade:grade?(assignment.can_manage?grade:learnerFeedback(grade,content!.document as LabDocument)):null,...(assignment.can_manage?{failure_code:job.failure_code}:{})};
}
export async function latestPractice(tx:Transaction,actor:TenantIdentity,config:PlatformConfig,workspaceId:string){
  const {assignment}=await workspaceAccess(tx,actor,workspaceId);
  if(!assignment.policy.liveFeedback&&!assignment.can_manage)throw new ApiError(403,'practice_disabled','Practice feedback is disabled for this assignment.');
  const row=(await tx.query<{id:string}>('SELECT id FROM practice_checks WHERE tenant_id=$1 AND workspace_id=$2 ORDER BY created_at DESC,id DESC LIMIT 1',[actor.tenantId,workspaceId])).rows[0];
  return {check:row?await practiceResult(tx,actor,config,row.id):null};
}
export async function requestPractice(tx:Transaction,actor:TenantIdentity,request:IncomingMessage,config:PlatformConfig,workspaceId:string,input:unknown){
  const body=parse(practiceSchema,input),access=await workspaceAccess(tx,actor,workspaceId);
  if(!access.canEdit)throw new ApiError(403,'workspace_read_only','Only workspace editors can request practice feedback.');
  if(!access.assignment.policy.liveFeedback)throw new ApiError(403,'practice_disabled','Practice feedback is disabled for this assignment.');
  return idempotent(tx,actor,request,`workspaces.${workspaceId}.practice`,body,202,async()=>{
    const {workspace,assignment}=await workspaceAccess(tx,actor,workspaceId,true,true);
    if(!assignment.policy.liveFeedback)throw new ApiError(403,'practice_disabled','Practice feedback is disabled for this assignment.');
    if(workspace.revision!==body.workspaceRevision)throw new ApiError(409,'revision_conflict','Save or reload the current workspace before checking it.');
    await requireSavedRoom(tx,actor,workspaceId);
    const old=(await tx.query<{id:string}>('SELECT id FROM practice_checks WHERE tenant_id=$1 AND workspace_id=$2 AND workspace_revision=$3',[actor.tenantId,workspaceId,body.workspaceRevision])).rows[0];
    if(old)return practiceResult(tx,actor,config,old.id);
    const latest=(await tx.query<{created_at:string;status:string}>(`SELECT p.created_at,j.status FROM practice_checks p JOIN grading_jobs j ON j.tenant_id=p.tenant_id AND j.practice_check_id=p.id
      WHERE p.tenant_id=$1 AND p.workspace_id=$2 ORDER BY p.created_at DESC,p.id DESC LIMIT 1`,[actor.tenantId,workspaceId])).rows[0];
    if(latest&&(['queued','leased'].includes(latest.status)||Date.now()-assessmentTime(latest.created_at)<15_000))throw new ApiError(429,'practice_pending','Wait for the current practice check and at least 15 seconds before checking again.');
    const count=Number((await tx.query<{n:number}>('SELECT count(*) AS n FROM practice_checks WHERE tenant_id=$1 AND workspace_id=$2',[actor.tenantId,workspaceId])).rows[0]!.n);
    if(count>=1000)throw new ApiError(409,'practice_limit','This workspace has reached its practice-check limit. You can still submit an assessed attempt.');
    await assertGraderBuild(tx,workspace.engine_build);
    const content=await revisionContent(tx,actor,config,workspace.lab_revision_id),saved=await gradingWorkspace(config,actor.tenantId,workspace.content_digest,workspace.runtime_digest);
    if((content.document as LabDocument).faults?.length&&!saved.evidence)throw new ApiError(422,'recorded_work_required','This fault scenario needs its recorded simulator actions.');
    const digest=await storeArtifact(tx,actor,config,{content,...saved}),id=randomUUID();
    await tx.query('INSERT INTO practice_checks(tenant_id,id,workspace_id,workspace_revision,requested_by,lab_revision_id,engine_build,input_digest) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',[actor.tenantId,id,workspaceId,workspace.revision,actor.userId,workspace.lab_revision_id,workspace.engine_build,digest]);
    await tx.query('INSERT INTO grading_jobs(tenant_id,id,practice_check_id,lab_revision_id,engine_build,input_digest) VALUES($1,$2,$3,$4,$5,$6)',[actor.tenantId,randomUUID(),id,workspace.lab_revision_id,workspace.engine_build,digest]);
    await audit(tx,actor,'practice.requested',id,{workspaceId,revision:workspace.revision});return practiceResult(tx,actor,config,id);
  });
}
