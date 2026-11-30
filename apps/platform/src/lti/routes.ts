import type pg from 'pg';
import { z } from 'zod';
import type { Route,Context } from '../server.ts';
import type { PlatformConfig } from '../config.ts';
import { audit,requireRole,type Transaction,type TenantIdentity } from '../db.ts';
import { idempotent,parse,uuidSchema } from '../http.ts';
import { ApiError,assertFound } from '../errors.ts';
import { classAccess } from '../classes.ts';
import { createLtiLaunch,deepLinkResponse,launchAccess } from './launch.ts';
import { publicKeys } from './keys.ts';
import { contextSchema,mapContext,registrationAccess,registrationSchema,saveRegistration } from './registrations.ts';
import { applyRoster,applyRosterSchema,previewRoster } from './roster.ts';
import { gradeResource,queueGradePage } from './grades.ts';

export function registerLtiRoutes({add,school,config,pool}:{add:(route:Route)=>void;school:<T>(ctx:Context,action:(tx:Transaction,actor:TenantIdentity)=>Promise<T>)=>Promise<T>;config:PlatformConfig;pool:pg.Pool}){
  const launch=createLtiLaunch(pool,config),id=(ctx:Context)=>parse(uuidSchema,ctx.params.id);
  const initiation=z.object({iss:z.string().max(2048),login_hint:z.string().min(1).max(8192),target_link_uri:z.string().max(2048),client_id:z.string().max(255).optional(),lti_deployment_id:z.string().max(255).optional(),lti_message_hint:z.string().max(8192).optional()}).strict();
  add({method:'GET',path:'/api/v1/lti/keys',operation:'ltiPublicKeys',public:true,handler:()=>publicKeys(pool)});
  add({method:'GET',path:'/api/v1/lti/:id/login',operation:'ltiLoginGet',public:true,handler:ctx=>launch.begin(ctx.response,id(ctx),Object.fromEntries(ctx.url.searchParams))});
  add({method:'POST',path:'/api/v1/lti/:id/login',operation:'ltiLoginPost',public:true,bodyEncoding:'form',body:initiation,handler:ctx=>launch.begin(ctx.response,id(ctx),ctx.body)});
  add({method:'POST',path:'/api/v1/lti/:id/launch',operation:'ltiLaunch',public:true,bodyEncoding:'form',body:z.object({state:z.string().length(43),id_token:z.string().min(1).max(48000)}).strict(),handler:ctx=>launch.finish(ctx.request,ctx.response,id(ctx),ctx.body as {state:string;id_token:string})});
  add({method:'GET',path:'/api/v1/schools/:tenant/lms/connections',operation:'ltiConnections',handler:ctx=>school(ctx,async(tx,actor)=>{requireRole(actor,['administrator']);return {items:(await tx.query('SELECT * FROM lti_registrations WHERE tenant_id=$1 ORDER BY created_at,id LIMIT 20',[actor.tenantId])).rows};})});
  add({method:'POST',path:'/api/v1/schools/:tenant/lms/connections',operation:'createLtiConnection',status:201,body:registrationSchema,handler:ctx=>school(ctx,(tx,actor)=>saveRegistration(tx,actor,config,ctx.request,ctx.body))});
  add({method:'PUT',path:'/api/v1/schools/:tenant/lms/connections/:id',operation:'updateLtiConnection',body:registrationSchema,handler:ctx=>school(ctx,(tx,actor)=>saveRegistration(tx,actor,config,ctx.request,ctx.body,id(ctx)))});
  add({method:'POST',path:'/api/v1/schools/:tenant/lms/contexts',operation:'mapLtiContext',status:201,body:contextSchema,handler:ctx=>school(ctx,(tx,actor)=>mapContext(tx,actor,ctx.request,ctx.body))});
  add({method:'POST',path:'/api/v1/schools/:tenant/classes/:id/lms/roster-preview',operation:'previewLmsRoster',body:z.object({}).strict(),handler:async ctx=>{
    // Commit newly generated signing material before the LMS can call our public JWKS endpoint to verify it.
    await publicKeys(pool);return school(ctx,(tx,actor)=>previewRoster(tx,actor,config,id(ctx)));
  }});
  add({method:'POST',path:'/api/v1/schools/:tenant/classes/:id/lms/roster-apply',operation:'applyLmsRoster',body:applyRosterSchema,handler:ctx=>school(ctx,(tx,actor)=>applyRoster(tx,actor,ctx.request,id(ctx),ctx.body))});
  add({method:'POST',path:'/api/v1/schools/:tenant/lms/resources/:id/grades',operation:'queueLmsGrades',body:z.object({after:uuidSchema.optional(),retryFailed:z.boolean().default(false)}).strict(),handler:ctx=>school(ctx,(tx,actor)=>{const body=ctx.body as {after?:string;retryFailed:boolean};return queueGradePage(tx,actor,config,id(ctx),body.after,body.retryFailed);})});
  add({method:'PUT',path:'/api/v1/schools/:tenant/lms/resources/:id/automatic-grades',operation:'automaticLmsGrades',body:z.object({enabled:z.boolean()}).strict(),handler:ctx=>school(ctx,async(tx,actor)=>{
    const body=ctx.body as {enabled:boolean};await gradeResource(tx,actor,id(ctx),body.enabled);
    await tx.query('UPDATE lti_resources SET automatic_grades=$3,sync_by=$4,sync_after=NULL,next_sync_at=now(),sync_error=NULL WHERE tenant_id=$1 AND id=$2',[actor.tenantId,id(ctx),body.enabled,actor.userId]);await audit(tx,actor,'lti.automatic_grades',id(ctx),{enabled:body.enabled});return {enabled:body.enabled};
  })});
  add({method:'GET',path:'/api/v1/schools/:tenant/lms/resources/:id/deliveries',operation:'lmsGradeDeliveries',handler:ctx=>school(ctx,async(tx,actor)=>{
    await gradeResource(tx,actor,id(ctx),false);
    const page=parse(z.object({limit:z.coerce.number().int().min(1).max(100).default(30),before:uuidSchema.optional()}).strict(),Object.fromEntries(ctx.url.searchParams));
    const cursor=page.before?assertFound((await tx.query<{id:string;score_time:Date}>('SELECT id,score_time FROM lti_grade_deliveries WHERE tenant_id=$1 AND resource_id=$2 AND id=$3',[actor.tenantId,id(ctx),page.before])).rows[0]):undefined;
    const rows=(await tx.query<{id:string}>('SELECT d.id,d.user_id,u.display_name,d.status,d.attempts,d.last_error,d.score_time,d.delivered_at,d.payload FROM lti_grade_deliveries d JOIN users u ON u.id=d.user_id WHERE d.tenant_id=$1 AND d.resource_id=$2 AND ($3::timestamptz IS NULL OR (d.score_time,d.id)<($3,$4::uuid)) ORDER BY d.score_time DESC,d.id DESC LIMIT $5',[actor.tenantId,id(ctx),cursor?.score_time??null,cursor?.id??null,page.limit+1])).rows;
    const items=rows.slice(0,page.limit);return {items,next:rows.length>page.limit?items.at(-1)!.id:null};
  })});
  add({method:'GET',path:'/api/v1/schools/:tenant/classes/:id/lms',operation:'classLmsConnection',handler:ctx=>school(ctx,async(tx,actor)=>{
    await classAccess(tx,actor,id(ctx),true);const context=(await tx.query('SELECT c.id,c.registration_id,c.external_id,c.names_url,r.name,r.enabled FROM lti_contexts c JOIN lti_registrations r ON r.tenant_id=c.tenant_id AND r.id=c.registration_id WHERE c.tenant_id=$1 AND c.class_id=$2',[actor.tenantId,id(ctx)])).rows[0];
    return {context:context??null,resources:context?(await tx.query('SELECT r.id,r.assignment_id,r.lineitem_url,r.scopes,r.automatic_grades,r.sync_error,a.title FROM lti_resources r JOIN assignments a ON a.tenant_id=r.tenant_id AND a.id=r.assignment_id WHERE r.tenant_id=$1 AND r.context_id=$2 ORDER BY r.created_at LIMIT 500',[actor.tenantId,context.id])).rows:[]};
  })});
  add({method:'POST',path:'/api/v1/schools/:tenant/lms/connections/:id/identities',operation:'mapLtiIdentity',status:201,body:z.object({subject:z.string().min(1).max(255),userId:uuidSchema}).strict(),handler:ctx=>school(ctx,async(tx,actor)=>{
    requireRole(actor,['administrator']);await registrationAccess(tx,actor,id(ctx));const body=ctx.body as {subject:string;userId:string};
    assertFound((await tx.query("SELECT user_id FROM memberships WHERE tenant_id=$1 AND user_id=$2 AND state='active'",[actor.tenantId,body.userId])).rows[0]);
    return idempotent(tx,actor,ctx.request,'lti.identity.'+id(ctx),body,201,async()=>{
      await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['lti-identities:'+id(ctx)]);
      const previous=(await tx.query<{user_id:string}>('SELECT user_id FROM lti_identities WHERE tenant_id=$1 AND registration_id=$2 AND subject=$3',[actor.tenantId,id(ctx),body.subject])).rows[0];
      if(previous&&previous.user_id!==body.userId)throw new ApiError(409,'lti_identity_mapped','This external identity already belongs to another account. Existing submissions cannot be transferred through identity mapping.');
      if(!previous)await tx.query('INSERT INTO lti_identities(tenant_id,registration_id,subject,user_id) VALUES($1,$2,$3,$4)',[actor.tenantId,id(ctx),body.subject,body.userId]);
      await audit(tx,actor,'lti.identity_mapped',body.userId,{registration:id(ctx)});return {mapped:true};
    });
  })});
  add({method:'GET',path:'/api/v1/schools/:tenant/lms/launches/:id',operation:'ltiLaunchDetails',handler:ctx=>school(ctx,(tx,actor)=>launchAccess(tx,actor,id(ctx)))});
  add({method:'POST',path:'/api/v1/schools/:tenant/lms/launches/:id/select',operation:'ltiSelectAssignments',body:z.object({assignments:z.array(uuidSchema).max(20)}).strict(),handler:ctx=>school(ctx,async(tx,actor)=>{
    requireRole(actor,['instructor','administrator']);await launchAccess(tx,actor,id(ctx),true);
    return idempotent(tx,actor,ctx.request,'lti.selection.'+id(ctx),ctx.body,200,()=>deepLinkResponse(tx,actor,config,id(ctx),(ctx.body as {assignments:string[]}).assignments));
  })});
}
