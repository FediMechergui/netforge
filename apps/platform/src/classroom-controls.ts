import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { z } from 'zod';
import { audit,type TenantIdentity,type Transaction } from './db.ts';
import { classAccess } from './classes.ts';
import { assignmentAccess } from './assignments.ts';
import { workspaceAccess } from './workspaces.ts';
import { ApiError } from './errors.ts';
import { idempotent,parse,uuidSchema,paginationSchema } from './http.ts';
import { runEngine } from './engine-service.ts';
import type { Route,Context } from './server.ts';
import type { PlatformConfig } from './config.ts';

export const spotlightSchema=z.object({workspaceId:uuidSchema.nullable(),minutes:z.number().int().min(1).max(120).default(30),reason:z.string().trim().min(1).max(2000)}).strict();
const base={reason:z.string().trim().min(1).max(2000),targets:z.array(uuidSchema).min(1).max(200).optional()};
export const classActionSchema=z.discriminatedUnion('kind',[
  z.object({...base,kind:z.literal('message'),text:z.string().trim().min(1).max(4000)}).strict(),
  z.object({...base,kind:z.literal('freeze'),frozen:z.boolean()}).strict(),
  z.object({...base,kind:z.literal('step'),seconds:z.number().finite().min(.001).max(90)}).strict(),
  z.object({...base,kind:z.literal('fault'),delay:z.number().finite().min(0).max(3600).default(0),fault:z.record(z.string(),z.unknown())}).strict(),
  z.object({...base,kind:z.literal('topology'),topology:z.unknown()}).strict(),
]);
export type ClassAction=z.infer<typeof classActionSchema>;
export async function getSpotlight(tx:Transaction,actor:TenantIdentity,id:string){
  await classAccess(tx,actor,id);
  return {spotlight:(await tx.query(`SELECT s.workspace_id,s.expires_at,s.revision,s.updated_at,u.display_name AS instructor,a.title
    FROM class_spotlights s JOIN users u ON u.id=s.updated_by JOIN workspaces w ON w.tenant_id=s.tenant_id AND w.id=s.workspace_id
    JOIN assignments a ON a.tenant_id=w.tenant_id AND a.id=w.assignment_id WHERE s.tenant_id=$1 AND s.class_id=$2 AND s.expires_at>now() AND NOT a.archived`,[actor.tenantId,id])).rows[0]??null};
}
export async function setSpotlight(tx:Transaction,actor:TenantIdentity,request:IncomingMessage,id:string,input:unknown){
  await classAccess(tx,actor,id,true);const body=parse(spotlightSchema,input);
  return idempotent(tx,actor,request,'classes.'+id+'.spotlight',body,200,async()=>{
    await tx.query('SELECT id FROM classes WHERE tenant_id=$1 AND id=$2 FOR UPDATE',[actor.tenantId,id]);
    if(body.workspaceId){const access=await workspaceAccess(tx,actor,body.workspaceId);if(access.assignment.class_id!==id||access.assignment.archived||access.assignment.class_archived)throw new ApiError(400,'spotlight_workspace','Choose an active workspace from this class.');}
    await tx.query(`INSERT INTO class_spotlights(tenant_id,class_id,workspace_id,expires_at,updated_by,reason) VALUES($1,$2,$3,now()+($4*interval '1 minute'),$5,$6)
      ON CONFLICT(tenant_id,class_id) DO UPDATE SET workspace_id=excluded.workspace_id,expires_at=excluded.expires_at,updated_by=excluded.updated_by,reason=excluded.reason,revision=class_spotlights.revision+1,updated_at=now()`,[actor.tenantId,id,body.workspaceId,body.minutes,actor.userId,body.reason]);
    await audit(tx,actor,body.workspaceId?'classroom.spotlight_started':'classroom.spotlight_ended',id,{workspace:body.workspaceId,reason:body.reason,minutes:body.minutes});return getSpotlight(tx,actor,id);
  });
}
export async function listClassActions(tx:Transaction,actor:TenantIdentity,assignmentId:string,limit:number,after?:string){
  const assignment=await assignmentAccess(tx,actor,assignmentId);if(!assignment.can_manage)throw new ApiError(403,'instructor_required','Only instructors may inspect classroom action delivery.');
  const rows=(await tx.query<{id:string}>(`SELECT a.id,a.kind,a.reason,a.created_at,u.display_name AS instructor,
    (SELECT json_agg(json_build_object('workspaceId',t.workspace_id,'status',t.status,'result',t.result) ORDER BY t.workspace_id) FROM classroom_action_targets t WHERE t.tenant_id=a.tenant_id AND t.action_id=a.id) AS targets
    FROM classroom_actions a JOIN users u ON u.id=a.created_by WHERE a.tenant_id=$1 AND a.assignment_id=$2 AND ($3::uuid IS NULL OR a.id>$3) ORDER BY a.id LIMIT $4`,[actor.tenantId,assignmentId,after??null,limit+1])).rows;
  const items=rows.slice(0,limit);return {items,next:rows.length>limit?items.at(-1)!.id:null};
}
export async function classAnnouncements(tx:Transaction,actor:TenantIdentity,assignmentId:string){
  const assignment=await assignmentAccess(tx,actor,assignmentId);
  return {items:(await tx.query(`SELECT a.id,a.payload->>'text' AS text,a.created_at,u.display_name AS instructor
    FROM classroom_actions a JOIN users u ON u.id=a.created_by WHERE a.tenant_id=$1 AND a.assignment_id=$2 AND a.kind='message'
    AND ($3 OR EXISTS(SELECT 1 FROM classroom_action_targets t JOIN workspaces w ON w.tenant_id=t.tenant_id AND w.id=t.workspace_id
      WHERE t.tenant_id=a.tenant_id AND t.action_id=a.id AND (w.owner_id=$4 OR EXISTS(SELECT 1 FROM workspace_members m WHERE m.tenant_id=w.tenant_id AND m.workspace_id=w.id AND m.user_id=$4))))
    ORDER BY a.created_at DESC,a.id DESC LIMIT 20`,[actor.tenantId,assignmentId,assignment.can_manage,actor.userId])).rows};
}
export async function getClassAction(tx:Transaction,actor:TenantIdentity,assignmentId:string,id:string){
  const assignment=await assignmentAccess(tx,actor,assignmentId);if(!assignment.can_manage)throw new ApiError(403,'instructor_required','Only instructors may inspect classroom action delivery.');
  const action=(await tx.query('SELECT id,kind,reason,created_at FROM classroom_actions WHERE tenant_id=$1 AND assignment_id=$2 AND id=$3',[actor.tenantId,assignmentId,id])).rows[0];
  if(!action)throw new ApiError(404,'not_found','This classroom action is unavailable.');
  return {...action,targets:(await tx.query('SELECT workspace_id AS "workspaceId",status,result FROM classroom_action_targets WHERE tenant_id=$1 AND action_id=$2 ORDER BY workspace_id',[actor.tenantId,id])).rows};
}
export async function queueClassAction(tx:Transaction,actor:TenantIdentity,request:IncomingMessage,config:PlatformConfig,assignmentId:string,input:unknown){
  const assignment=await assignmentAccess(tx,actor,assignmentId);if(!assignment.can_manage)throw new ApiError(403,'instructor_required','Only instructors may direct class workspaces.');
  const body=parse(classActionSchema,input);
  return idempotent(tx,actor,request,'assignments.'+assignmentId+'.classroom-actions',body,202,async()=>{
    await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['classroom-actions:'+actor.tenantId]);
    const backlog=Number((await tx.query<{count:string}>("SELECT count(*) FROM classroom_action_targets WHERE tenant_id=$1 AND status IN ('queued','leased')",[actor.tenantId])).rows[0]!.count);
    if(body.kind!=='freeze'&&backlog>=1000)throw new ApiError(429,'classroom_action_backlog','Wait for queued classroom actions to finish.');
    if((await tx.query("SELECT 1 FROM classroom_actions WHERE tenant_id=$1 AND created_by=$2 AND created_at>now()-interval '1 minute' OFFSET 9 LIMIT 1",[actor.tenantId,actor.userId])).rowCount)throw new ApiError(429,'classroom_action_rate','Send at most ten classroom actions per minute.');
    if(assignment.archived||assignment.class_archived)throw new ApiError(409,'class_archived','Resume this class and assignment before sending classroom actions.');
    const targets=(await tx.query<{id:string;revision:number;content_digest:string}>(`SELECT w.id,w.revision,w.content_digest FROM workspaces w JOIN enrollments e ON e.tenant_id=w.tenant_id AND e.user_id=w.owner_id AND e.class_id=$3
      JOIN memberships m ON m.tenant_id=e.tenant_id AND m.user_id=e.user_id WHERE w.tenant_id=$1 AND w.assignment_id=$2 AND w.lab_revision_id=$4 AND e.state='active' AND m.state='active'
      AND ($5::uuid[] IS NULL OR w.id=ANY($5::uuid[])) ORDER BY w.id LIMIT 201 FOR UPDATE OF w`,[actor.tenantId,assignmentId,assignment.class_id,assignment.lab_revision_id,body.targets??null])).rows;
    if(targets.length>200||body.kind!=='freeze'&&backlog+targets.length>1000)throw new ApiError(400,'classroom_target_limit','Select at most 200 workspaces for one classroom action.');
    if(body.targets&&new Set(body.targets).size!==targets.length)throw new ApiError(400,'classroom_target','Choose distinct active workspaces from the current assignment revision.');
    if(!targets.length)throw new ApiError(400,'classroom_target','Start at least one learner workspace before sending a class action.');
    const id=randomUUID();let payload:unknown=body;
    if(body.kind==='topology')payload={...body,topology:await runEngine('topology',body.topology)};
    if(body.kind==='fault'){
      // Validate shape once; each room checks targets against its current, possibly edited network.
      payload={...body,fault:await runEngine('fault',body.fault)};
    }
    await tx.query('INSERT INTO classroom_actions(tenant_id,id,class_id,assignment_id,created_by,session_hash,kind,reason,payload) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',[actor.tenantId,id,assignment.class_id,assignmentId,actor.userId,actor.sessionHash,body.kind,body.reason,payload]);
    for(const target of targets){
      if(body.kind==='freeze')await tx.query('UPDATE workspaces SET frozen=$3,revision=revision+1,updated_at=now() WHERE tenant_id=$1 AND id=$2',[actor.tenantId,target.id,body.frozen]);
      await tx.query('INSERT INTO classroom_action_targets(tenant_id,id,action_id,workspace_id,status,result) VALUES($1,$2,$3,$4,$5,$6)',[actor.tenantId,randomUUID(),id,target.id,body.kind==='freeze'?'complete':'queued',body.kind==='freeze'?{frozen:body.frozen,revision:target.revision+1}:null]);
    }
    await audit(tx,actor,'classroom.'+body.kind,assignmentId,{action:id,targets:targets.length,reason:body.reason});return {id,kind:body.kind,targets:targets.length,status:body.kind==='freeze'?'complete':'queued'};
  });
}

export function registerClassroomControls(add:(route:Route)=>void,school:<T>(ctx:Context,action:(tx:Transaction,actor:TenantIdentity)=>Promise<T>)=>Promise<T>,config:PlatformConfig){
  add({method:'GET',path:'/api/v1/schools/:tenant/classes/:id/spotlight',operation:'classSpotlight',handler:ctx=>school(ctx,(tx,a)=>getSpotlight(tx,a,parse(uuidSchema,ctx.params.id)))});
  add({method:'PUT',path:'/api/v1/schools/:tenant/classes/:id/spotlight',operation:'setClassSpotlight',body:spotlightSchema,handler:ctx=>school(ctx,(tx,a)=>setSpotlight(tx,a,ctx.request,parse(uuidSchema,ctx.params.id),ctx.body))});
  add({method:'POST',path:'/api/v1/schools/:tenant/assignments/:id/classroom-actions',operation:'sendClassroomAction',status:202,body:classActionSchema,handler:ctx=>school(ctx,(tx,a)=>queueClassAction(tx,a,ctx.request,config,parse(uuidSchema,ctx.params.id),ctx.body))});
  add({method:'GET',path:'/api/v1/schools/:tenant/assignments/:id/classroom-actions',operation:'classroomActionDelivery',handler:ctx=>school(ctx,async(tx,a)=>{const p=parse(paginationSchema,Object.fromEntries(ctx.url.searchParams));return listClassActions(tx,a,parse(uuidSchema,ctx.params.id),p.limit,p.after);})});
  add({method:'GET',path:'/api/v1/schools/:tenant/assignments/:id/announcements',operation:'classAnnouncements',handler:ctx=>school(ctx,(tx,a)=>classAnnouncements(tx,a,parse(uuidSchema,ctx.params.id)))});
  add({method:'GET',path:'/api/v1/schools/:tenant/assignments/:id/classroom-actions/:action',operation:'classroomActionStatus',handler:ctx=>school(ctx,(tx,a)=>getClassAction(tx,a,parse(uuidSchema,ctx.params.id),parse(uuidSchema,ctx.params.action)))});
}
