import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { z } from 'zod';
import { audit,type Transaction,type TenantIdentity } from './db.ts';
import type { PlatformConfig } from './config.ts';
import { ApiError,assertFound } from './errors.ts';
import { expectedRevision,idempotent,parse } from './http.ts';
import { getWorkspace,workspaceAccess } from './workspaces.ts';
import { readArtifact } from './artifacts.ts';
import { requireSavedRoom } from './workspace-runtime.ts';

export const checkpointSchema=z.object({name:z.string().trim().min(1).max(120),description:z.string().max(2000).default('')}).strict();
interface Checkpoint {id:string;workspace_id:string;created_by:string;name:string;description:string;lab_revision_id:string;engine_build:string;content_digest:string;runtime_digest:string|null;workspace_revision:number;created_at:string}
async function checkpointAccess(tx:Transaction,actor:TenantIdentity,id:string){
  const row=assertFound((await tx.query<Checkpoint>('SELECT * FROM workspace_checkpoints WHERE tenant_id=$1 AND id=$2',[actor.tenantId,id])).rows[0]);
  await workspaceAccess(tx,actor,row.workspace_id);return row;
}
export async function listCheckpoints(tx:Transaction,actor:TenantIdentity,workspaceId:string,limit:number,after?:string){
  await workspaceAccess(tx,actor,workspaceId);
  const result=await tx.query<{id:string}>(`SELECT c.id,c.name,c.description,c.workspace_revision,c.created_at,c.created_by,u.display_name FROM workspace_checkpoints c JOIN users u ON u.id=c.created_by
    WHERE c.tenant_id=$1 AND c.workspace_id=$2 AND ($3::uuid IS NULL OR c.id>$3) ORDER BY c.id LIMIT $4`,[actor.tenantId,workspaceId,after??null,limit+1]);
  const items=result.rows.slice(0,limit);return {items,next:result.rows.length>limit?items.at(-1)!.id:null};
}
export async function getCheckpoint(tx:Transaction,actor:TenantIdentity,config:PlatformConfig,id:string){
  const {content_digest,runtime_digest,...row}=await checkpointAccess(tx,actor,id);return {...row,shared_runtime:!!runtime_digest,content:await readArtifact(config,actor.tenantId,content_digest)};
}
export async function createCheckpoint(tx:Transaction,actor:TenantIdentity,request:IncomingMessage,config:PlatformConfig,workspaceId:string,input:unknown){
  const access=await workspaceAccess(tx,actor,workspaceId),body=parse(checkpointSchema,input);
  if(!access.canEdit)throw new ApiError(403,'workspace_read_only','Workspace editors can create checkpoints.');
  return idempotent(tx,actor,request,`workspaces.${workspaceId}.checkpoint`,{...body,revision:expectedRevision(request)},201,async()=>{
    const {workspace}=await workspaceAccess(tx,actor,workspaceId,true,true);
    if(workspace.revision!==expectedRevision(request))throw new ApiError(409,'revision_conflict','Save or reload the latest workspace before naming a checkpoint.');
    await requireSavedRoom(tx,actor,workspaceId);
    const count=Number((await tx.query<{n:number}>('SELECT count(*) AS n FROM workspace_checkpoints WHERE tenant_id=$1 AND workspace_id=$2',[actor.tenantId,workspaceId])).rows[0]!.n);
    if(count>=200)throw new ApiError(409,'checkpoint_limit','This workspace has reached its 200-checkpoint limit. Export its history before starting another assignment.');
    const id=randomUUID();await tx.query(`INSERT INTO workspace_checkpoints(tenant_id,id,workspace_id,created_by,name,description,lab_revision_id,engine_build,content_digest,runtime_digest,workspace_revision)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,[actor.tenantId,id,workspaceId,actor.userId,body.name,body.description,workspace.lab_revision_id,workspace.engine_build,workspace.content_digest,workspace.runtime_digest,workspace.revision]);
    await audit(tx,actor,'checkpoint.created',id,{workspaceId,revision:workspace.revision});return getCheckpoint(tx,actor,config,id);
  });
}
export async function restoreCheckpoint(tx:Transaction,actor:TenantIdentity,request:IncomingMessage,config:PlatformConfig,id:string){
  const checkpoint=await checkpointAccess(tx,actor,id),revision=expectedRevision(request);
  const access=await workspaceAccess(tx,actor,checkpoint.workspace_id);if(!access.canEdit)throw new ApiError(403,'workspace_read_only','Workspace editors can restore checkpoints.');
  return idempotent(tx,actor,request,`checkpoints.${id}.restore`,{revision},200,async()=>{
    const {workspace}=await workspaceAccess(tx,actor,checkpoint.workspace_id,true,true);
    if(workspace.revision!==revision)throw new ApiError(409,'revision_conflict','The workspace changed. Review its latest state before restoring.');
    if(workspace.lab_revision_id!==checkpoint.lab_revision_id||workspace.engine_build!==checkpoint.engine_build)throw new ApiError(409,'checkpoint_revision','Open a copy of this checkpoint; it belongs to another assignment revision.');
    await readArtifact(config,actor.tenantId,checkpoint.content_digest);
    await tx.query('UPDATE workspaces SET content_digest=$3,runtime_digest=$4,runtime_generation=runtime_generation+1,revision=revision+1,updated_at=now() WHERE tenant_id=$1 AND id=$2',[actor.tenantId,workspace.id,checkpoint.content_digest,checkpoint.runtime_digest]);
    await audit(tx,actor,'checkpoint.restored',id,{workspaceId:workspace.id,revision:workspace.revision+1});return getWorkspace(tx,actor,config,workspace.id);
  });
}
export async function compareCheckpoint(tx:Transaction,actor:TenantIdentity,config:PlatformConfig,id:string,against?:string){
  const left=await checkpointAccess(tx,actor,id),access=await workspaceAccess(tx,actor,left.workspace_id);
  const right=against?await checkpointAccess(tx,actor,against):access.workspace;
  if(against&&'workspace_id' in right&&right.workspace_id!==left.workspace_id)throw new ApiError(400,'checkpoint_workspace','Compare checkpoints from the same workspace.');
  const a=await readArtifact(config,actor.tenantId,left.content_digest) as {topology:{devices:Record<string,unknown>[];links:Record<string,unknown>[]};responses?:Record<string,string>};
  const b=await readArtifact(config,actor.tenantId,right.content_digest) as typeof a;
  const changes:{kind:string;id:string;field:string;before:unknown;after:unknown}[]=[];
  for(const kind of ['devices','links'] as const){
    const before=new Map(a.topology[kind].map(value=>[String(value.id),value])),after=new Map(b.topology[kind].map(value=>[String(value.id),value]));
    for(const id of new Set([...before.keys(),...after.keys()])){
      const old=before.get(id),current=after.get(id);
      if(!old||!current){changes.push({kind,id,field:old?'removed':'added',before:old??null,after:current??null});continue;}
      for(const field of new Set([...Object.keys(old),...Object.keys(current)]))if(JSON.stringify(old[field])!==JSON.stringify(current[field]))changes.push({kind,id,field,before:old[field]??null,after:current[field]??null});
    }
  }
  for(const field of new Set([...Object.keys(a.topology),...Object.keys(b.topology)])){
    if(field==='devices'||field==='links')continue;
    const before=(a.topology as Record<string,unknown>)[field],after=(b.topology as Record<string,unknown>)[field];
    if(JSON.stringify(before)!==JSON.stringify(after))changes.push({kind:'topology',id:'workspace',field,before:before??null,after:after??null});
  }
  for(const id of new Set([...Object.keys(a.responses??{}),...Object.keys(b.responses??{})]))if(a.responses?.[id]!==b.responses?.[id])changes.push({kind:'response',id,field:'text',before:a.responses?.[id]??'',after:b.responses?.[id]??''});
  return {left:{id:left.id,name:left.name},right:{id:right.id,name:'name' in right?right.name:'Current saved workspace'},changes};
}
