import type { Transaction,TenantIdentity } from '../db.ts';
import { ApiError,assertFound } from '../errors.ts';
import { workspaceAccess,type WorkspaceRow } from '../workspaces.ts';
import { assignmentAccess } from '../assignments.ts';

/** Spotlight grants live observation only. Saved content, submissions, comments and history keep their own ACL. */
export async function roomAccess(tx:Transaction,actor:TenantIdentity,id:string,edit=false,lock=false):ReturnType<typeof workspaceAccess>{
  try{return await workspaceAccess(tx,actor,id,edit,lock);}
  catch(error){if(edit||!(error instanceof ApiError)||error.status!==404)throw error;}
  const workspace=assertFound((await tx.query<WorkspaceRow>(`SELECT w.* FROM workspaces w JOIN class_spotlights s ON s.tenant_id=w.tenant_id AND s.workspace_id=w.id
    JOIN assignments a ON a.tenant_id=w.tenant_id AND a.id=w.assignment_id AND a.class_id=s.class_id
    WHERE w.tenant_id=$1 AND w.id=$2 AND s.expires_at>now()${lock?' FOR UPDATE OF w':''}`,[actor.tenantId,id])).rows[0]);
  const assignment=await assignmentAccess(tx,actor,workspace.assignment_id);
  if(assignment.archived||assignment.class_archived)throw new ApiError(404,'not_found','This live spotlight is unavailable.');
  return {workspace,assignment,canEdit:false};
}
