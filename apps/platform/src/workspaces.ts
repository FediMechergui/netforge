import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { audit,type Transaction,type TenantIdentity } from './db.ts';
import { ApiError,assertFound } from './errors.ts';
import { expectedRevision,idempotent,parse } from './http.ts';
import { assessmentTime,workspaceSaveSchema } from './assessment-schema.ts';
import { assignmentAccess,assertAssignmentOpen,assertGraderBuild,revisionContent,type AssignmentRow } from './assignments.ts';
import { readArtifact,storeArtifact } from './artifacts.ts';
import { runEngine } from './engine-service.ts';
import type { PlatformConfig } from './config.ts';
import { refuseActiveRoomOverwrite } from './workspace-runtime.ts';
import {recordLearningEvent} from './analytics/capture.ts';

export interface WorkspaceRow {id:string;assignment_id:string;lab_revision_id:string;owner_id:string;engine_build:string;content_digest:string;runtime_digest:string|null;runtime_generation:number;server_required:boolean;revision:number;frozen:boolean;created_at:string;updated_at:string}
export async function workspaceAccess(tx:Transaction,actor:TenantIdentity,id:string,edit=false,lock=false):Promise<{workspace:WorkspaceRow;assignment:AssignmentRow;canEdit:boolean}>{
  const workspace=assertFound((await tx.query<WorkspaceRow>(`SELECT id,assignment_id,lab_revision_id,owner_id,engine_build,content_digest,runtime_digest,runtime_generation,server_required,revision,frozen,created_at,updated_at FROM workspaces WHERE tenant_id=$1 AND id=$2${lock?' FOR UPDATE':''}`,[actor.tenantId,id])).rows[0]);
  const assignment=await assignmentAccess(tx,actor,workspace.assignment_id);
  const member=(await tx.query<{role:string}>('SELECT role FROM workspace_members WHERE tenant_id=$1 AND workspace_id=$2 AND user_id=$3',[actor.tenantId,id,actor.userId])).rows[0];
  const owner=workspace.owner_id===actor.userId,canEdit=assignment.can_manage||owner||member?.role==='editor';
  if(!assignment.can_manage&&!owner&&!member)throw new ApiError(404,'not_found','This workspace is unavailable.');
  if(edit){
    if(!canEdit)throw new ApiError(403,'workspace_read_only','Your role in this workspace is read-only.');
    assertWritable(workspace,assignment);
  }
  return {workspace,assignment,canEdit};
}
export function assertWritable(workspace:WorkspaceRow,assignment:AssignmentRow,now=Date.now()){
  assertAssignmentOpen(assignment,now);
  if(workspace.lab_revision_id!==assignment.lab_revision_id)throw new ApiError(409,'assignment_revision_changed','Your instructor selected a new lab revision. Open the current assignment; this saved workspace remains available for review.');
  if(workspace.frozen)throw new ApiError(423,'workspace_frozen','Your instructor has frozen this workspace.');
  if(assignment.policy.timeLimitMinutes&&now>=assessmentTime(workspace.created_at)+assignment.policy.timeLimitMinutes*60_000)throw new ApiError(409,'time_limit','The time limit for this workspace has ended.');
}
export async function getWorkspace(tx:Transaction,actor:TenantIdentity,config:PlatformConfig,id:string){
  const {workspace,assignment,canEdit}=await workspaceAccess(tx,actor,id);
  await recordLearningEvent(tx,actor,{workspace,assignment},'workspace-opened','open:'+id);
  const {content_digest,runtime_digest,runtime_generation,server_required,...metadata}=workspace;
  const hints=(await tx.query<{hint_id:string;penalty:number}>('SELECT hint_id,penalty FROM hint_receipts WHERE tenant_id=$1 AND workspace_id=$2 ORDER BY created_at',[actor.tenantId,id])).rows;
  return {...metadata,assignment,can_edit:canEdit,shared_runtime:server_required||!!runtime_digest,content:await readArtifact(config,actor.tenantId,content_digest),hints};
}
export async function createWorkspace(tx:Transaction,actor:TenantIdentity,request:IncomingMessage,config:PlatformConfig,assignmentId:string,ownerId=actor.userId){
  const assignment=await assignmentAccess(tx,actor,assignmentId);
  if(ownerId!==actor.userId){
    if(!assignment.can_manage)throw new ApiError(403,'instructor_required','An instructor must create another learner’s workspace.');
    if(!(await tx.query("SELECT 1 FROM enrollments e JOIN memberships m ON m.tenant_id=e.tenant_id AND m.user_id=e.user_id WHERE e.tenant_id=$1 AND e.class_id=$2 AND e.user_id=$3 AND e.role='student' AND e.state='active' AND m.state='active'",[actor.tenantId,assignment.class_id,ownerId])).rowCount)throw new ApiError(400,'learner_required','Choose an active learner enrolled in this class.');
  }
  return idempotent(tx,actor,request,`assignments.${assignmentId}.workspace`,{revision:assignment.lab_revision_id,ownerId},201,async()=>{
    // A stable owner/revision lock prevents duplicate workspaces under concurrent retry keys.
    await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`${actor.tenantId}:${assignmentId}:${ownerId}:${assignment.lab_revision_id}`]);
    const old=(await tx.query<{id:string}>('SELECT id FROM workspaces WHERE tenant_id=$1 AND assignment_id=$2 AND owner_id=$3 AND lab_revision_id=$4',[actor.tenantId,assignmentId,ownerId,assignment.lab_revision_id])).rows[0];
    if(old)return getWorkspace(tx,actor,config,old.id);
    assertAssignmentOpen(assignment);
    await assertGraderBuild(tx,assignment.engine_build);
    const record=assertFound((await tx.query<{public_digest:string}>('SELECT public_digest FROM lab_revisions WHERE tenant_id=$1 AND id=$2',[actor.tenantId,assignment.lab_revision_id])).rows[0]);
    const content=await readArtifact(config,actor.tenantId,record.public_digest) as {initial:unknown};
    const digest=await storeArtifact(tx,actor,config,{topology:content.initial}),id=randomUUID();
    await tx.query('INSERT INTO workspaces(tenant_id,id,assignment_id,lab_revision_id,owner_id,engine_build,content_digest) VALUES($1,$2,$3,$4,$5,$6,$7)',[actor.tenantId,id,assignmentId,assignment.lab_revision_id,ownerId,assignment.engine_build,digest]);
    await audit(tx,actor,'workspace.created',id,{assignmentId});return getWorkspace(tx,actor,config,id);
  });
}
export async function saveWorkspace(tx:Transaction,actor:TenantIdentity,request:IncomingMessage,config:PlatformConfig,id:string,input:unknown){
  const {workspace,assignment}=await workspaceAccess(tx,actor,id,true,true);
  if(workspace.revision!==expectedRevision(request))throw new ApiError(409,'revision_conflict','This workspace changed. Reload the shared state before saving your edits.');
  await refuseActiveRoomOverwrite(tx,actor,id);
  if(workspace.server_required&&!assignment.can_manage)throw new ApiError(409,'shared_execution_required','Reopen the shared workspace to continue its recorded work. Ask the instructor to import a replacement topology.');
  const body=parse(workspaceSaveSchema,input),validated=await runEngine<{topology:unknown;evidence?:unknown}>('workspace',body);
  const previous=await readArtifact(config,actor.tenantId,workspace.content_digest) as {responses?:Record<string,string>};
  const responses=body.responses??previous.responses??{},lab=await revisionContent(tx,actor,config,workspace.lab_revision_id);
  if(Object.keys(responses).some(id=>!lab.manualRubric.some(r=>r.id===id)))throw new ApiError(400,'rubric_response','Respond only to this lab’s rubric criteria.');
  const content={...validated,responses};
  const digest=await storeArtifact(tx,actor,config,content);
  await tx.query('UPDATE workspaces SET content_digest=$3,runtime_digest=NULL,server_required=false,runtime_generation=runtime_generation+1,revision=revision+1,updated_at=now() WHERE tenant_id=$1 AND id=$2',[actor.tenantId,id,digest]);
  await audit(tx,actor,'workspace.saved',id,{revision:workspace.revision+1});return getWorkspace(tx,actor,config,id);
}
export async function listWorkspaces(tx:Transaction,actor:TenantIdentity,assignmentId:string,limit:number,after?:string){
  const assignment=await assignmentAccess(tx,actor,assignmentId);
  const rows=await tx.query<{id:string}>(`SELECT w.id,w.owner_id,u.display_name,w.lab_revision_id,w.revision,w.frozen,w.updated_at,w.created_at,
    CASE WHEN r.lease_until>now() THEN r.connections ELSE 0 END AS connections,
    CASE WHEN ($4 OR $7) AND r.base_generation=w.runtime_generation THEN r.feedback ELSE NULL END AS progress
    FROM workspaces w JOIN users u ON u.id=w.owner_id LEFT JOIN collaboration_rooms r ON r.tenant_id=w.tenant_id AND r.workspace_id=w.id
    WHERE w.tenant_id=$1 AND w.assignment_id=$2 AND ($3::uuid IS NULL OR w.id>$3) AND ($4 OR w.owner_id=$5 OR EXISTS(SELECT 1 FROM workspace_members m WHERE m.tenant_id=w.tenant_id AND m.workspace_id=w.id AND m.user_id=$5)) ORDER BY w.id LIMIT $6`,[actor.tenantId,assignmentId,after??null,assignment.can_manage,actor.userId,limit+1,assignment.policy.liveFeedback]);
  const items=rows.rows.slice(0,limit);return {items,next:rows.rows.length>limit?items.at(-1)!.id:null};
}
export async function requestHint(tx:Transaction,actor:TenantIdentity,config:PlatformConfig,id:string,hintId:string){
  const {workspace,assignment}=await workspaceAccess(tx,actor,id,true,true);
  if(!assignment.policy.hintsEnabled)throw new ApiError(403,'hints_disabled','Hints are disabled for this assignment.');
  const content=await revisionContent(tx,actor,config,workspace.lab_revision_id),hint=content.hints.find(h=>h.id===hintId);
  if(!hint)throw new ApiError(404,'not_found','This hint is unavailable.');
  const created=await tx.query('INSERT INTO hint_receipts(tenant_id,workspace_id,hint_id,requested_by,penalty) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING hint_id',[actor.tenantId,id,hintId,actor.userId,hint.penalty]);
  if(created.rowCount)await recordLearningEvent(tx,actor,{workspace,assignment},'hint','hint:'+id+':'+hintId,hint.task);
  if(created.rowCount)await audit(tx,actor,'hint.requested',id,{hintId,penalty:hint.penalty});
  return hint;
}
