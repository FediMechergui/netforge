import type { IncomingMessage } from 'node:http';
import { z } from 'zod';
import { audit,type Transaction,type TenantIdentity } from './db.ts';
import type { PlatformConfig } from './config.ts';
import { ApiError } from './errors.ts';
import { expectedRevision,parse,uuidSchema } from './http.ts';
import { workspaceAccess,getWorkspace } from './workspaces.ts';

export const workspaceTeamSchema=z.object({members:z.array(z.object({userId:uuidSchema,role:z.enum(['editor','viewer'])}).strict()).max(50)}).strict();
export const workspaceFreezeSchema=z.object({frozen:z.boolean(),reason:z.string().trim().min(1).max(2000)}).strict();
export async function workspaceTeam(tx:Transaction,actor:TenantIdentity,id:string){
  const {workspace,assignment}=await workspaceAccess(tx,actor,id);
  const rows=await tx.query<{user_id:string;display_name:string;role:string;active:boolean}>(`SELECT m.user_id,u.display_name,m.role,(e.state='active' AND member.state='active') AS active
    FROM workspace_members m JOIN users u ON u.id=m.user_id JOIN memberships member ON member.tenant_id=m.tenant_id AND member.user_id=m.user_id
    LEFT JOIN enrollments e ON e.tenant_id=m.tenant_id AND e.class_id=$3 AND e.user_id=m.user_id WHERE m.tenant_id=$1 AND m.workspace_id=$2 ORDER BY u.display_name,m.user_id`,[actor.tenantId,id,assignment.class_id]);
  const owner=(await tx.query<{display_name:string}>('SELECT display_name FROM users WHERE id=$1',[workspace.owner_id])).rows[0]!;
  return {owner:{user_id:workspace.owner_id,display_name:owner.display_name},members:rows.rows,revision:workspace.revision,can_manage:assignment.can_manage};
}
export async function updateWorkspaceTeam(tx:Transaction,actor:TenantIdentity,request:IncomingMessage,id:string,input:unknown){
  const {workspace,assignment}=await workspaceAccess(tx,actor,id,false,true),body=parse(workspaceTeamSchema,input);
  if(!assignment.can_manage)throw new ApiError(403,'instructor_required','Only class instructors can change workspace membership.');
  if(workspace.revision!==expectedRevision(request))throw new ApiError(409,'revision_conflict','The workspace changed. Reload before changing its team.');
  const ids=body.members.map(member=>member.userId);
  if(new Set(ids).size!==ids.length||ids.includes(workspace.owner_id))throw new ApiError(400,'team_members','Choose each teammate once. The workspace owner is already an editor.');
  const eligible=await tx.query(`SELECT e.user_id FROM enrollments e JOIN memberships m ON m.tenant_id=e.tenant_id AND m.user_id=e.user_id
    WHERE e.tenant_id=$1 AND e.class_id=$2 AND e.user_id=ANY($3::uuid[]) AND e.role='student' AND e.state='active' AND m.state='active'`,[actor.tenantId,assignment.class_id,ids]);
  if(eligible.rowCount!==ids.length)throw new ApiError(400,'learner_required','Every teammate must be an active learner enrolled in this class.');
  await tx.query('DELETE FROM workspace_members WHERE tenant_id=$1 AND workspace_id=$2',[actor.tenantId,id]);
  for(const member of body.members)await tx.query('INSERT INTO workspace_members(tenant_id,workspace_id,user_id,role) VALUES($1,$2,$3,$4)',[actor.tenantId,id,member.userId,member.role]);
  await tx.query('UPDATE workspaces SET revision=revision+1,updated_at=now() WHERE tenant_id=$1 AND id=$2',[actor.tenantId,id]);
  await audit(tx,actor,'workspace.team_changed',id,{editors:body.members.filter(m=>m.role==='editor').length,viewers:body.members.filter(m=>m.role==='viewer').length});
  return workspaceTeam(tx,actor,id);
}
export async function freezeWorkspace(tx:Transaction,actor:TenantIdentity,request:IncomingMessage,config:PlatformConfig,id:string,input:unknown){
  const {workspace,assignment}=await workspaceAccess(tx,actor,id,false,true),body=parse(workspaceFreezeSchema,input);
  if(!assignment.can_manage)throw new ApiError(403,'instructor_required','Only class instructors can freeze or resume work.');
  if(workspace.revision!==expectedRevision(request))throw new ApiError(409,'revision_conflict','The workspace changed. Reload before applying this control.');
  await tx.query('UPDATE workspaces SET frozen=$3,revision=revision+1,updated_at=now() WHERE tenant_id=$1 AND id=$2',[actor.tenantId,id,body.frozen]);
  await audit(tx,actor,body.frozen?'workspace.frozen':'workspace.resumed',id,{reason:body.reason});return getWorkspace(tx,actor,config,id);
}
