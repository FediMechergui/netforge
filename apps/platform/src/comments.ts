import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { z } from 'zod';
import { audit,type Transaction,type TenantIdentity } from './db.ts';
import type { PlatformConfig } from './config.ts';
import { ApiError,assertFound } from './errors.ts';
import { expectedRevision,idempotent,parse,uuidSchema } from './http.ts';
import { workspaceAccess } from './workspaces.ts';
import { readArtifact } from './artifacts.ts';

export const commentAnchor=z.discriminatedUnion('kind',[
  z.object({kind:z.literal('workspace')}).strict(),
  z.object({kind:z.literal('device'),id:z.string().min(1).max(1000)}).strict(),
  z.object({kind:z.literal('link'),id:z.string().min(1).max(1000)}).strict(),
  z.object({kind:z.literal('time'),now:z.number().int().min(0).max(86_400e9)}).strict(),
  z.object({kind:z.literal('checkpoint'),id:uuidSchema}).strict(),
]);
export const commentCreate=z.object({body:z.string().trim().min(1).max(4000),anchor:commentAnchor.default({kind:'workspace'}),parentId:uuidSchema.optional()}).strict();
export const commentUpdate=z.object({body:z.string().trim().min(1).max(4000),resolved:z.boolean().default(false),deleted:z.boolean().default(false)}).strict();
type Anchor=z.infer<typeof commentAnchor>;
type AnchorContent={topology:{devices:{id:string}[];links:{id:string}[]};evidence?:{at:{now:number}}};
interface Comment {id:string;workspace_id:string;author_id:string;parent_id:string|null;anchor:Anchor;body:string;resolved:boolean;revision:number;deleted_at:string|null;created_at:string;updated_at:string}
async function commentRow(tx:Transaction,actor:TenantIdentity,id:string,lock=false){return assertFound((await tx.query<Comment>(`SELECT * FROM workspace_comments WHERE tenant_id=$1 AND id=$2${lock?' FOR UPDATE':''}`,[actor.tenantId,id])).rows[0]);}
async function anchorAvailable(tx:Transaction,actor:TenantIdentity,config:PlatformConfig,workspaceId:string,digest:string,anchor:Anchor,cache?:{content?:AnchorContent;checkpoints?:Set<string>}):Promise<boolean>{
  if(anchor.kind==='workspace')return true;
  if(anchor.kind==='checkpoint'){
    if(cache?.checkpoints)return cache.checkpoints.has(anchor.id);
    const ids=new Set((await tx.query<{id:string}>('SELECT id FROM workspace_checkpoints WHERE tenant_id=$1 AND workspace_id=$2',[actor.tenantId,workspaceId])).rows.map(row=>row.id));
    if(cache)cache.checkpoints=ids;return ids.has(anchor.id);
  }
  const content=cache?.content??await readArtifact(config,actor.tenantId,digest) as AnchorContent;if(cache)cache.content=content;
  if(anchor.kind==='time')return !!content.evidence&&anchor.now<=content.evidence.at.now;
  return (anchor.kind==='device'?content.topology.devices:content.topology.links).some(item=>item.id===anchor.id);
}
export async function listComments(tx:Transaction,actor:TenantIdentity,config:PlatformConfig,workspaceId:string,limit:number,after?:string){
  const {workspace,assignment}=await workspaceAccess(tx,actor,workspaceId);
  const result=await tx.query<Comment & {display_name:string}>(`SELECT c.*,u.display_name FROM workspace_comments c JOIN users u ON u.id=c.author_id
    WHERE c.tenant_id=$1 AND c.workspace_id=$2 AND ($3::uuid IS NULL OR c.id>$3) ORDER BY c.id LIMIT $4`,[actor.tenantId,workspaceId,after??null,limit+1]);
  const items=[],cache:{content?:AnchorContent;checkpoints?:Set<string>}={};
  for(const row of result.rows.slice(0,limit)){const {tenant_id:_,...visible}=row as typeof row & {tenant_id:string};items.push({...visible,can_edit:row.author_id===actor.userId||assignment.can_manage,anchor_archived:!await anchorAvailable(tx,actor,config,workspaceId,workspace.content_digest,row.anchor,cache)});}
  return {items,next:result.rows.length>limit?items.at(-1)!.id:null};
}
export async function createComment(tx:Transaction,actor:TenantIdentity,request:IncomingMessage,config:PlatformConfig,workspaceId:string,input:unknown){
  await workspaceAccess(tx,actor,workspaceId);const body=parse(commentCreate,input);
  return idempotent(tx,actor,request,`workspaces.${workspaceId}.comment`,body,201,async()=>{
    const {workspace}=await workspaceAccess(tx,actor,workspaceId,false,true);
    // Discussions remain usable while an instructor freezes configuration edits.
    let anchor=body.anchor;
    if(body.parentId){const parent=await commentRow(tx,actor,body.parentId);if(parent.workspace_id!==workspaceId)throw new ApiError(404,'not_found','This discussion is unavailable.');if(parent.parent_id)throw new ApiError(400,'reply_depth','Reply to the thread’s first comment.');anchor=parent.anchor;}
    else if(!await anchorAvailable(tx,actor,config,workspaceId,workspace.content_digest,anchor))throw new ApiError(400,'comment_anchor','Save the workspace first and choose an existing device, link, checkpoint or recorded time.');
    const count=Number((await tx.query<{n:number}>('SELECT count(*) AS n FROM workspace_comments WHERE tenant_id=$1 AND workspace_id=$2',[actor.tenantId,workspaceId])).rows[0]!.n);
    if(count>=2000)throw new ApiError(409,'comment_limit','This workspace has reached its discussion limit.');
    const id=randomUUID();await tx.query('INSERT INTO workspace_comments(tenant_id,id,workspace_id,author_id,parent_id,anchor,body) VALUES($1,$2,$3,$4,$5,$6,$7)',[actor.tenantId,id,workspaceId,actor.userId,body.parentId??null,anchor,body.body]);
    await audit(tx,actor,'comment.created',id,{workspaceId});return commentRow(tx,actor,id);
  });
}
export async function updateComment(tx:Transaction,actor:TenantIdentity,request:IncomingMessage,id:string,input:unknown){
  const comment=await commentRow(tx,actor,id),{assignment}=await workspaceAccess(tx,actor,comment.workspace_id);
  if(comment.author_id!==actor.userId&&!assignment.can_manage)throw new ApiError(403,'comment_author','Only the author or instructor can edit this comment.');
  const current=await commentRow(tx,actor,id,true),body=parse(commentUpdate,input);
  if(current.revision!==expectedRevision(request))throw new ApiError(409,'revision_conflict','This comment changed. Reload the discussion before editing.');
  if(current.deleted_at)throw new ApiError(409,'comment_deleted','This comment was deleted. Start a new thread or reply.');
  if(current.parent_id&&body.resolved)throw new ApiError(400,'thread_resolution','Resolve the thread using its first comment.');
  await tx.query(`UPDATE workspace_comments SET body=$3,resolved=$4,deleted_at=CASE WHEN $5 THEN now() ELSE NULL END,revision=revision+1,updated_at=now() WHERE tenant_id=$1 AND id=$2`,[actor.tenantId,id,body.deleted?'':body.body,body.resolved,body.deleted]);
  await audit(tx,actor,body.deleted?'comment.deleted':body.resolved?'comment.resolved':'comment.updated',id,{workspaceId:current.workspace_id});return commentRow(tx,actor,id);
}
