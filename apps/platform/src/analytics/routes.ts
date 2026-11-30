import {z} from 'zod';
import type {Context,Route} from '../server.ts';
import type {Transaction,TenantIdentity} from '../db.ts';
import {audit,requireRole} from '../db.ts';
import type {PlatformConfig} from '../config.ts';
import {parse,uuidSchema} from '../http.ts';
import {workspaceAccess} from '../workspaces.ts';
import {recordActiveTime,recordLearningEvent} from './capture.ts';
import {commandLabels} from './commands.ts';
import {ApiError} from '../errors.ts';
import {schoolSettings,schoolSettingsSchema,updateSchoolSettings,preference,updatePreference} from './settings.ts';
import {reportSchema,learnerReport,classReport,labReport,commandSequence} from './reports.ts';
import {analyticsGraphql,analyticsGraphqlBody,analyticsSchema,commandCursor} from './graphql.ts';
import {printSchema} from 'graphql';

export function registerAnalyticsRoutes(add:(route:Route)=>void,school:<T>(ctx:Context,action:(tx:Transaction,actor:TenantIdentity)=>Promise<T>)=>Promise<T>,config:PlatformConfig){
  const id=(ctx:Context,key='id')=>parse(uuidSchema,ctx.params[key]);
  const report=(ctx:Context,fields:readonly ('classId'|'assignmentId'|'revisionId'|'after')[]=[])=>parse(reportSchema.pick({days:true,...Object.fromEntries(fields.map(field=>[field,true]))}),Object.fromEntries(ctx.url.searchParams));
  add({method:'POST',path:'/api/v1/schools/:tenant/analytics/graphql',operation:'learningAnalyticsGraphql',body:analyticsGraphqlBody,handler:ctx=>school(ctx,(tx,a)=>analyticsGraphql(tx,a,config,ctx.body))});
  add({method:'GET',path:'/api/v1/schools/:tenant/analytics/schema',operation:'learningAnalyticsSchema',handler:ctx=>school(ctx,async()=>({schema:printSchema(analyticsSchema),limits:{operations:1,reports:3,fields:250,depth:10,tokens:4000}}))});
  add({method:'GET',path:'/api/v1/schools/:tenant/settings',operation:'schoolSettings',handler:ctx=>school(ctx,(tx,a)=>{requireRole(a,['administrator']);return schoolSettings(tx,a);})});
  add({method:'PUT',path:'/api/v1/schools/:tenant/settings',operation:'updateSchoolSettings',body:schoolSettingsSchema,handler:ctx=>school(ctx,(tx,a)=>updateSchoolSettings(tx,a,ctx.request,ctx.body))});
  add({method:'GET',path:'/api/v1/schools/:tenant/analytics/preferences',operation:'learningPreference',handler:ctx=>school(ctx,preference)});
  add({method:'DELETE',path:'/api/v1/schools/:tenant/analytics/me',operation:'eraseLearningAnalytics',body:z.object({confirm:z.literal(true)}).strict(),handler:ctx=>school(ctx,async(tx,a)=>{
    const next=await updatePreference(tx,a,ctx.request,{enabled:false});
    await tx.query('DELETE FROM learning_subjects WHERE tenant_id=$1 AND user_id=$2',[a.tenantId,a.userId]);
    await audit(tx,a,'learning.history_erased',a.userId);return next;
  })});
  add({method:'PUT',path:'/api/v1/schools/:tenant/analytics/preferences',operation:'updateLearningPreference',body:z.object({enabled:z.boolean()}).strict(),handler:ctx=>school(ctx,(tx,a)=>updatePreference(tx,a,ctx.request,ctx.body))});
  add({method:'POST',path:'/api/v1/schools/:tenant/workspaces/:id/analytics/pulse',operation:'learningActivityPulse',body:z.object({}).strict(),handler:ctx=>school(ctx,async(tx,a)=>{const scope=await workspaceAccess(tx,a,id(ctx));if(!scope.canEdit)return {collected:false,seconds:0};return recordActiveTime(tx,a,scope);})});
  const commands=z.object({events:z.array(z.object({id:uuidSchema,label:z.string().max(160).refine(label=>commandLabels.includes(label),'Use a supported command family.'),error:z.enum(['syntax','incomplete','ambiguous','permission','execution']).nullable()}).strict()).min(1).max(100)}).strict();
  add({method:'POST',path:'/api/v1/schools/:tenant/workspaces/:id/analytics/commands',operation:'localLearningCommands',body:commands,handler:ctx=>school(ctx,async(tx,a)=>{
    const scope=await workspaceAccess(tx,a,id(ctx),true);
    if(scope.workspace.server_required||scope.workspace.runtime_digest)throw new ApiError(409,'shared_commands','Shared workspaces collect their commands on the server.');
    let collected=0;for(const event of (ctx.body as z.infer<typeof commands>).events)if(await recordLearningEvent(tx,a,scope,'command','local:'+event.id,event.label,event.error))collected++;
    return {collected};
  })});
  add({method:'GET',path:'/api/v1/schools/:tenant/analytics/me',operation:'learnerAnalytics',handler:ctx=>school(ctx,(tx,a)=>learnerReport(tx,a,config,report(ctx,['classId','assignmentId'])))});
  add({method:'GET',path:'/api/v1/schools/:tenant/classes/:id/analytics',operation:'classAnalytics',handler:ctx=>school(ctx,(tx,a)=>classReport(tx,a,config,id(ctx),report(ctx,['assignmentId','after'])))});
  add({method:'GET',path:'/api/v1/schools/:tenant/labs/:id/analytics',operation:'labCalibration',handler:ctx=>school(ctx,(tx,a)=>labReport(tx,a,config,id(ctx),report(ctx,['revisionId'])))});
  add({method:'GET',path:'/api/v1/schools/:tenant/classes/:id/analytics/commands/:user',operation:'learnerCommandSequence',handler:ctx=>school(ctx,(tx,a)=>{
    const query=Object.fromEntries(ctx.url.searchParams),before=parse(commandCursor,query.before);delete query.before;
    return commandSequence(tx,a,id(ctx),id(ctx,'user'),parse(reportSchema.pick({days:true,assignmentId:true}),query),before);
  })});
}
