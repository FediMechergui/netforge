import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { audit,requireRole,type Transaction,type TenantIdentity } from './db.ts';
import { classAccess } from './classes.ts';
import { labAccess } from './labs.ts';
import { ApiError,assertFound } from './errors.ts';
import { expectedRevision,idempotent,parse } from './http.ts';
import { assignmentSchema,type AssignmentPolicy } from './assessment-schema.ts';
import { readArtifact } from './artifacts.ts';
import type { PlatformConfig } from './config.ts';
import type { LabContent } from './content-schema.ts';

export interface AssignmentRow {id:string;class_id:string;lab_revision_id:string;title:string;policy:AssignmentPolicy;revision:number;archived:boolean;created_at:string;can_manage:boolean;engine_build:string;class_archived:boolean}
export async function assignmentAccess(tx:Transaction,actor:TenantIdentity,id:string,manage=false,lock=false):Promise<AssignmentRow>{
  const result=await tx.query<AssignmentRow>(`SELECT a.id,a.class_id,a.lab_revision_id,a.title,a.policy,a.revision,a.archived,a.created_at,r.engine_build
    FROM assignments a JOIN lab_revisions r ON r.tenant_id=a.tenant_id AND r.id=a.lab_revision_id WHERE a.tenant_id=$1 AND a.id=$2${lock?' FOR UPDATE OF a':''}`,[actor.tenantId,id]);
  const row=assertFound(result.rows[0]),classroom=await classAccess(tx,actor,row.class_id,manage);
  return {...row,can_manage:classroom.can_manage,class_archived:classroom.archived};
}
export async function revisionContent(tx:Transaction,actor:TenantIdentity,config:PlatformConfig,revisionId:string):Promise<LabContent>{
  // Internal helper: callers must first authorize the referencing draft, assignment or submission.
  const row=assertFound((await tx.query<{private_digest:string}>('SELECT private_digest FROM lab_revisions WHERE tenant_id=$1 AND id=$2',[actor.tenantId,revisionId])).rows[0]);
  return await readArtifact(config,actor.tenantId,row.private_digest) as LabContent;
}
export async function assertGraderBuild(tx:Transaction,build:string){
  if(!(await tx.query('SELECT digest FROM grading_builds WHERE digest=$1',[build])).rowCount)throw new ApiError(409,'grading_build_unavailable','This lab’s grading engine is not installed. Start the school grading dispatcher or publish with the installed build.');
}
async function assignmentRevision(tx:Transaction,actor:TenantIdentity,config:PlatformConfig,policy:AssignmentPolicy,verifyOwnership=true){
  const revision=assertFound((await tx.query<{lab_id:string;engine_build:string}>('SELECT lab_id,engine_build FROM lab_revisions WHERE tenant_id=$1 AND id=$2',[actor.tenantId,policy.labRevisionId])).rows[0]);
  if(verifyOwnership)await labAccess(tx,actor,revision.lab_id);await assertGraderBuild(tx,revision.engine_build);
  const content=await revisionContent(tx,actor,config,policy.labRevisionId);
  if(content.labType==='challenge'&&(policy.attemptLimit!==1||policy.hintsEnabled||policy.liveFeedback||!policy.timeLimitMinutes))throw new ApiError(400,'exam_policy','Challenge exams require one attempt, a time limit, hints disabled and live feedback disabled.');
}
export function assertAssignmentOpen(assignment:AssignmentRow,now=Date.now()){
  if(assignment.archived||assignment.class_archived)throw new ApiError(409,'assignment_archived','This assignment or class is archived.');
  if(assignment.policy.opensAt&&now<Date.parse(assignment.policy.opensAt))throw new ApiError(403,'assignment_not_open','This assignment has not opened yet.');
  if(assignment.policy.closesAt&&now>=Date.parse(assignment.policy.closesAt))throw new ApiError(409,'assignment_closed','This assignment is closed.');
}
export async function listAssignments(tx:Transaction,actor:TenantIdentity,classId:string,limit:number,after?:string){
  const classroom=await classAccess(tx,actor,classId);
  const rows=await tx.query<{id:string}>('SELECT id,class_id,title,lab_revision_id,policy,revision,archived,created_at FROM assignments WHERE tenant_id=$1 AND class_id=$2 AND ($3::uuid IS NULL OR id>$3) ORDER BY id LIMIT $4',[actor.tenantId,classId,after??null,limit+1]);
  const items=rows.rows.slice(0,limit).map(row=>({...row,can_manage:classroom.can_manage}));return {items,next:rows.rows.length>limit?items.at(-1)!.id:null};
}
export async function createAssignment(tx:Transaction,actor:TenantIdentity,request:IncomingMessage,config:PlatformConfig,classId:string,input:unknown){
  requireRole(actor,['instructor','administrator']);const classroom=await classAccess(tx,actor,classId,true),policy=parse(assignmentSchema,input);
  return idempotent(tx,actor,request,`classes.${classId}.assign`,policy,201,async()=>{
    if(classroom.archived)throw new ApiError(409,'class_archived','Restore this class before assigning work.');
    await assignmentRevision(tx,actor,config,policy);const id=randomUUID();
    await tx.query('INSERT INTO assignments(tenant_id,id,class_id,lab_revision_id,title,policy,archived,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',[actor.tenantId,id,classId,policy.labRevisionId,policy.title,policy,policy.archived,actor.userId]);
    await audit(tx,actor,'assignment.created',id,{classId,labRevisionId:policy.labRevisionId});return assignmentAccess(tx,actor,id);
  });
}
export async function updateAssignment(tx:Transaction,actor:TenantIdentity,request:IncomingMessage,config:PlatformConfig,id:string,input:unknown){
  const assignment=await assignmentAccess(tx,actor,id,true,true),policy=parse(assignmentSchema,input);
  if(assignment.revision!==expectedRevision(request))throw new ApiError(409,'revision_conflict','This assignment changed. Reload it before saving.');
  await assignmentRevision(tx,actor,config,policy,policy.labRevisionId!==assignment.lab_revision_id);
  await tx.query('UPDATE assignments SET lab_revision_id=$3,title=$4,policy=$5,archived=$6,revision=revision+1,updated_at=now() WHERE tenant_id=$1 AND id=$2',[actor.tenantId,id,policy.labRevisionId,policy.title,policy,policy.archived]);
  await audit(tx,actor,'assignment.updated',id,{labRevisionId:policy.labRevisionId,replacedRevision:assignment.lab_revision_id!==policy.labRevisionId});return assignmentAccess(tx,actor,id);
}
export async function assignmentPackage(tx:Transaction,actor:TenantIdentity,config:PlatformConfig,id:string){
  const assignment=await assignmentAccess(tx,actor,id);
  if(!assignment.can_manage&&assignment.policy.opensAt&&Date.now()<Date.parse(assignment.policy.opensAt))throw new ApiError(403,'assignment_not_open','This assignment has not opened yet.');
  const row=assertFound((await tx.query<{public_digest:string}>('SELECT public_digest FROM lab_revisions WHERE tenant_id=$1 AND id=$2',[actor.tenantId,assignment.lab_revision_id])).rows[0]);
  return {assignment,content:await readArtifact(config,actor.tenantId,row.public_digest)};
}
