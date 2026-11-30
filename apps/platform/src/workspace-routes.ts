import { z } from 'zod';
import type { Context,Route } from './server.ts';
import type { Transaction,TenantIdentity } from './db.ts';
import type { PlatformConfig } from './config.ts';
import { paginationSchema,parse,uuidSchema } from './http.ts';
import { checkpointSchema,compareCheckpoint,createCheckpoint,getCheckpoint,listCheckpoints,restoreCheckpoint } from './checkpoints.ts';
import { commentCreate,commentUpdate,createComment,listComments,updateComment } from './comments.ts';
import { freezeWorkspace,updateWorkspaceTeam,workspaceFreezeSchema,workspaceTeam,workspaceTeamSchema } from './workspace-management.ts';
import { createWorkspace } from './workspaces.ts';

export function registerWorkspaceRoutes({add,school,config}:{add:(route:Route)=>void;school:<T>(ctx:Context,action:(tx:Transaction,actor:TenantIdentity)=>Promise<T>)=>Promise<T>;config:PlatformConfig}){
  const id=(ctx:Context)=>parse(uuidSchema,ctx.params.id),page=(ctx:Context)=>parse(paginationSchema,Object.fromEntries(ctx.url.searchParams));
  add({method:'POST',path:'/api/v1/schools/:tenant/assignments/:id/learner-workspaces',operation:'startLearnerWorkspace',body:z.object({ownerId:uuidSchema}).strict(),status:201,handler:ctx=>school(ctx,(tx,a)=>createWorkspace(tx,a,ctx.request,config,id(ctx),(ctx.body as {ownerId:string}).ownerId))});
  add({method:'GET',path:'/api/v1/schools/:tenant/workspaces/:id/team',operation:'workspaceTeam',handler:ctx=>school(ctx,(tx,a)=>workspaceTeam(tx,a,id(ctx)))});
  add({method:'PUT',path:'/api/v1/schools/:tenant/workspaces/:id/team',operation:'updateWorkspaceTeam',body:workspaceTeamSchema,handler:ctx=>school(ctx,(tx,a)=>updateWorkspaceTeam(tx,a,ctx.request,id(ctx),ctx.body))});
  add({method:'PUT',path:'/api/v1/schools/:tenant/workspaces/:id/freeze',operation:'freezeWorkspace',body:workspaceFreezeSchema,handler:ctx=>school(ctx,(tx,a)=>freezeWorkspace(tx,a,ctx.request,config,id(ctx),ctx.body))});
  add({method:'GET',path:'/api/v1/schools/:tenant/workspaces/:id/checkpoints',operation:'workspaceCheckpoints',handler:ctx=>school(ctx,(tx,a)=>{const p=page(ctx);return listCheckpoints(tx,a,id(ctx),p.limit,p.after);})});
  add({method:'POST',path:'/api/v1/schools/:tenant/workspaces/:id/checkpoints',operation:'createCheckpoint',body:checkpointSchema,status:201,handler:ctx=>school(ctx,(tx,a)=>createCheckpoint(tx,a,ctx.request,config,id(ctx),ctx.body))});
  add({method:'GET',path:'/api/v1/schools/:tenant/checkpoints/:id',operation:'getCheckpoint',handler:ctx=>school(ctx,(tx,a)=>getCheckpoint(tx,a,config,id(ctx)))});
  add({method:'GET',path:'/api/v1/schools/:tenant/checkpoints/:id/compare',operation:'compareCheckpoint',handler:ctx=>school(ctx,(tx,a)=>{const query=parse(z.object({against:uuidSchema.optional()}).strict(),Object.fromEntries(ctx.url.searchParams));return compareCheckpoint(tx,a,config,id(ctx),query.against);})});
  add({method:'POST',path:'/api/v1/schools/:tenant/checkpoints/:id/restore',operation:'restoreCheckpoint',body:z.object({}).strict(),handler:ctx=>school(ctx,(tx,a)=>restoreCheckpoint(tx,a,ctx.request,config,id(ctx)))});
  add({method:'GET',path:'/api/v1/schools/:tenant/workspaces/:id/comments',operation:'workspaceComments',handler:ctx=>school(ctx,(tx,a)=>{const p=page(ctx);return listComments(tx,a,config,id(ctx),p.limit,p.after);})});
  add({method:'POST',path:'/api/v1/schools/:tenant/workspaces/:id/comments',operation:'createWorkspaceComment',body:commentCreate,status:201,handler:ctx=>school(ctx,(tx,a)=>createComment(tx,a,ctx.request,config,id(ctx),ctx.body))});
  add({method:'PUT',path:'/api/v1/schools/:tenant/comments/:id',operation:'editWorkspaceComment',body:commentUpdate,handler:ctx=>school(ctx,(tx,a)=>updateComment(tx,a,ctx.request,id(ctx),ctx.body))});
}
