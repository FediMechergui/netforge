import type { Transaction,TenantIdentity } from './db.ts';
import type { PlatformConfig } from './config.ts';
import { readArtifact } from './artifacts.ts';
import { ApiError } from './errors.ts';
import type { Evidence } from './engine/evidence.ts';
import type { Topology } from '../../../packages/engine/src/contracts/topology.js';

export interface PrivateRuntime {evidence:Evidence;instructorFaults?:{index:number;entry:unknown}[];authorizedOrigin?:Topology;sharedDocument?:string}
/** Internal only: never return this object from a learner-facing route or a downloadable checkpoint. */
export async function gradingWorkspace(config:PlatformConfig,tenant:string,contentDigest:string,runtimeDigest:string|null|undefined){
  const publicWork=await readArtifact(config,tenant,contentDigest) as {topology:unknown;evidence?:unknown};
  if(!runtimeDigest)return publicWork;
  const runtime=await readArtifact(config,tenant,runtimeDigest) as PrivateRuntime;
  return {topology:runtime.evidence.topology,evidence:runtime.evidence,instructorFaults:runtime.instructorFaults??[],...(runtime.authorizedOrigin?{authorizedOrigin:runtime.authorizedOrigin}:{})};
}
export async function requireSavedRoom(tx:Transaction,actor:TenantIdentity,id:string){
  if((await tx.query(`SELECT 1 FROM collaboration_rooms r JOIN workspaces w ON w.tenant_id=r.tenant_id AND w.id=r.workspace_id
    WHERE r.tenant_id=$1 AND r.workspace_id=$2 AND r.sequence>r.persisted_sequence
    AND r.base_digest=w.content_digest AND r.base_generation=w.runtime_generation AND r.base_runtime_digest IS NOT DISTINCT FROM w.runtime_digest`,[actor.tenantId,id])).rowCount)throw new ApiError(409,'save_shared_workspace','Pause and save the shared workspace before checking, submitting or naming a checkpoint.');
}
export async function refuseActiveRoomOverwrite(tx:Transaction,actor:TenantIdentity,id:string){
  if((await tx.query('SELECT 1 FROM collaboration_rooms WHERE tenant_id=$1 AND workspace_id=$2 AND lease_until>now()',[actor.tenantId,id])).rowCount)throw new ApiError(409,'shared_workspace_active','This workspace has an active shared session. Save through that session, or leave it before importing local work.');
}
