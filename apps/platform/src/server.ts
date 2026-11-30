import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type pg from 'pg';
import { z, type ZodTypeAny } from 'zod';
import { readConfig, type PlatformConfig } from './config.ts';
import { audit, createPool, requireRole, transaction, withTenant, withUser, type Transaction, type TenantIdentity } from './db.ts';
import { ApiError } from './errors.ts';
import { archiveRuntime } from './runtime-archive.ts';
import { errorResponse, expectedRevision, json, paginationSchema, parse, readJson, readForm, uuidSchema } from './http.ts';
import { authenticate, checkOrigin, createSession, logout, type SessionIdentity } from './sessions.ts';
import { DEV_ACCOUNTS } from './seed.ts';
import { classAccess, classSchema, classUpdateSchema, createClass, enroll, enrollmentSchema, listClasses, listRoster, removeEnrollment, updateClass } from './classes.ts';
import { createOidc, oidcSettings } from './oidc.ts';
import { acceptInvitation,acceptInvitationSchema,createInvitation,invitationSchema,listInvitations,previewInvitation,revokeInvitation } from './invitations.ts';
import { labCreateSchema,labUpdateSchema } from './content-schema.ts';
import { createLab,getRevision,inspectDraft,labAccess,listLabs,listRevisions,publishLab,updateLab } from './labs.ts';
import { runEngine } from './engine-service.ts';
import { registerAssessmentRoutes } from './assessment-routes.ts';
import { registerWorkspaceRoutes } from './workspace-routes.ts';
import { registerClassroomControls } from './classroom-controls.ts';
import { registerLtiRoutes } from './lti/routes.ts';
import { startLtiWorker } from './lti/grades.ts';
import { publicKeys } from './lti/keys.ts';
import { applyCsvRoster,applyCsvRosterSchema,csvRosterSchema,exportCsvRoster,previewCsvRoster } from './roster-import.ts';
import { registerScormRoutes } from './scorm/routes.ts';
import {registerAnalyticsRoutes} from './analytics/routes.ts';
import {registerPrivacyRoutes} from './privacy.ts';

export interface Context { request:IncomingMessage;response:ServerResponse;url:URL;params:Record<string,string>;body:unknown;identity?:SessionIdentity }
export interface Route {method:string;path:string;operation:string;public?:boolean;body?:ZodTypeAny;bodyEncoding?:'form';status?:number;handler:(context:Context)=>Promise<unknown>}

export function createPlatformServer(config:PlatformConfig,pool:pg.Pool){
  const routes:Route[]=[];
  const add=(route:Route)=>routes.push(route);
  const settings=oidcSettings(config),oidc=settings?createOidc(pool,config,settings):undefined;
  const school=<T>(ctx:Context,action:(tx:Transaction,actor:TenantIdentity)=>Promise<T>):Promise<T>=>
    withTenant(pool,ctx.identity!,parse(uuidSchema,ctx.params.tenant),action);
  const id=(ctx:Context,key='id')=>parse(uuidSchema,ctx.params[key]);
  const page=(ctx:Context)=>parse(paginationSchema,Object.fromEntries(ctx.url.searchParams));

  add({method:'GET',path:'/api/v1/session/options',operation:'signInOptions',public:true,handler:async()=>({mode:config.authMode,...(config.authMode==='development'?{accounts:DEV_ACCOUNTS.map(a=>({id:a.subject,name:a.name,role:a.role}))}:{login:'/api/v1/session/login'})})});
  add({method:'POST',path:'/api/v1/session/development',operation:'developmentSignIn',public:true,body:z.object({account:z.enum(['administrator','instructor','student','student-two'])}).strict(),handler:async ctx=>{
    if(config.authMode!=='development')throw new ApiError(404,'not_found','This sign-in method is unavailable.');
    checkOrigin(ctx.request,config);
    const account=DEV_ACCOUNTS.find(a=>a.subject===(ctx.body as {account:string}).account)!;
    return transaction(pool,tx=>createSession(tx,ctx.response,config,account.id,false));
  }});
  if(oidc){
    add({method:'GET',path:'/api/v1/session/login',operation:'beginSignIn',public:true,handler:async ctx=>oidc.begin(ctx.response,ctx.url.searchParams.get('return')??'/classroom',ctx.url.searchParams.get('reauthenticate')==='1')});
    add({method:'GET',path:'/api/v1/session/callback',operation:'finishSignIn',public:true,handler:async ctx=>oidc.finish(ctx.request,ctx.response,ctx.url)});
  }
  add({method:'GET',path:'/api/v1/session',operation:'currentSession',handler:async ctx=>{
    const who=ctx.identity!;
    const memberships=await withUser(pool,who.userId,async tx=>(await tx.query(
      "SELECT t.id,t.name,m.role,t.settings->'requireMfa' AS require_mfa FROM memberships m JOIN tenants t ON t.id=m.tenant_id WHERE m.user_id=$1 AND m.state='active' ORDER BY t.name,t.id",[who.userId])).rows);
    return {user:{id:who.userId,name:who.displayName},csrf:who.csrf,expiresAt:who.expiresAt,mfa:who.mfa,memberships};
  }});
  add({method:'POST',path:'/api/v1/session/logout',operation:'logout',body:z.object({}).strict(),handler:async ctx=>{await logout(pool,ctx.response,config,ctx.identity!);return {signedOut:true};}});
  add({method:'POST',path:'/api/v1/session/rotate',operation:'rotateSession',body:z.object({}).strict(),handler:async ctx=>transaction(pool,async tx=>{
    const revoked=await tx.query('UPDATE sessions SET revoked_at=now() WHERE token_hash=$1 AND revoked_at IS NULL RETURNING user_id',[ctx.identity!.sessionHash]);
    if(!revoked.rows[0])throw new ApiError(401,'session_expired','This session was already rotated. Refresh the page.');
    return createSession(tx,ctx.response,config,ctx.identity!.userId,ctx.identity!.mfa);
  })});
  add({method:'GET',path:'/api/v1/schools/:tenant/classes',operation:'listClasses',handler:ctx=>school(ctx,(tx,a)=>{const p=page(ctx);return listClasses(tx,a,p.limit,p.after);})});
  add({method:'GET',path:'/api/v1/invitations/:token',operation:'previewInvitation',handler:ctx=>previewInvitation(pool,ctx.identity!,ctx.params.token!)});
  add({method:'POST',path:'/api/v1/invitations/accept',operation:'acceptInvitation',body:acceptInvitationSchema,handler:ctx=>acceptInvitation(pool,ctx.identity!,ctx.body)});
  add({method:'GET',path:'/api/v1/schools/:tenant/classes/:id/invitations',operation:'listInvitations',handler:ctx=>school(ctx,(tx,a)=>{const p=page(ctx);return listInvitations(tx,a,id(ctx),p.limit,p.after);})});
  add({method:'POST',path:'/api/v1/schools/:tenant/classes/:id/invitations',operation:'createInvitation',body:invitationSchema,status:201,handler:ctx=>school(ctx,(tx,a)=>createInvitation(tx,a,ctx.request,id(ctx),ctx.body))});
  add({method:'DELETE',path:'/api/v1/schools/:tenant/classes/:id/invitations/:invitation',operation:'revokeInvitation',handler:ctx=>school(ctx,async(tx,a)=>{await revokeInvitation(tx,a,id(ctx),id(ctx,'invitation'));return {revoked:true};})});
  add({method:'POST',path:'/api/v1/schools/:tenant/classes',operation:'createClass',body:classSchema,status:201,handler:ctx=>school(ctx,(tx,a)=>createClass(tx,a,ctx.request,ctx.body))});
  add({method:'GET',path:'/api/v1/schools/:tenant/classes/:id',operation:'getClass',handler:ctx=>school(ctx,async(tx,a)=>{const result=await classAccess(tx,a,id(ctx));ctx.response.setHeader('ETag',`"${result.revision}"`);return result;})});
  add({method:'PUT',path:'/api/v1/schools/:tenant/classes/:id',operation:'updateClass',body:classUpdateSchema,handler:ctx=>school(ctx,(tx,a)=>updateClass(tx,a,ctx.request,id(ctx),ctx.body))});
  add({method:'GET',path:'/api/v1/schools/:tenant/classes/:id/roster',operation:'classRoster',handler:ctx=>school(ctx,(tx,a)=>{const p=page(ctx);return listRoster(tx,a,id(ctx),p.limit,p.after);})});
  add({method:'POST',path:'/api/v1/schools/:tenant/classes/:id/roster',operation:'enrollMember',body:enrollmentSchema,status:201,handler:ctx=>school(ctx,(tx,a)=>enroll(tx,a,ctx.request,id(ctx),ctx.body))});
  add({method:'GET',path:'/api/v1/schools/:tenant/classes/:id/roster-export',operation:'exportCsvRoster',handler:ctx=>school(ctx,(tx,a)=>exportCsvRoster(tx,a,id(ctx)))});
  add({method:'POST',path:'/api/v1/schools/:tenant/classes/:id/roster-preview',operation:'previewCsvRoster',body:csvRosterSchema,handler:ctx=>school(ctx,(tx,a)=>previewCsvRoster(tx,a,id(ctx),ctx.body))});
  add({method:'POST',path:'/api/v1/schools/:tenant/classes/:id/roster-apply',operation:'applyCsvRoster',body:applyCsvRosterSchema,handler:ctx=>school(ctx,(tx,a)=>applyCsvRoster(tx,a,ctx.request,id(ctx),ctx.body))});
  add({method:'DELETE',path:'/api/v1/schools/:tenant/classes/:id/roster/:user',operation:'removeEnrollment',handler:ctx=>school(ctx,async(tx,a)=>{await removeEnrollment(tx,a,ctx.request,id(ctx),id(ctx,'user'));return {removed:true};})});
  add({method:'GET',path:'/api/v1/schools/:tenant/members',operation:'listMembers',handler:ctx=>school(ctx,async(tx,a)=>{
    requireRole(a,['administrator','instructor']);const p=page(ctx);
    const result=await tx.query<{user_id:string}>(`SELECT m.user_id,u.display_name,m.role,m.state,m.revision FROM memberships m JOIN users u ON u.id=m.user_id
      WHERE m.tenant_id=$1 AND ($2::uuid IS NULL OR m.user_id>$2) AND ($4='administrator' OR m.state='active') ORDER BY m.user_id LIMIT $3`,[a.tenantId,p.after??null,p.limit+1,a.role]);
    const items=result.rows.slice(0,p.limit);return {items,next:result.rows.length>p.limit?items.at(-1)!.user_id:null};
  })});
  add({method:'PUT',path:'/api/v1/schools/:tenant/members/:user',operation:'updateMembership',body:z.object({role:z.enum(['student','instructor','administrator']),state:z.enum(['active','removed'])}).strict(),handler:ctx=>school(ctx,async(tx,a)=>{
    requireRole(a,['administrator']);const userId=id(ctx,'user'),body=ctx.body as {role:string;state:string};
    await tx.query('SELECT id FROM tenants WHERE id=$1 FOR UPDATE',[a.tenantId]);
    if(body.state==='active'&&!(await tx.query("SELECT id FROM users WHERE id=$1 AND state='active'",[userId])).rowCount)throw new ApiError(409,'account_unavailable','A deleted or disabled account cannot be restored through a school membership.');
    if(userId===a.userId && (body.state==='removed' || body.role!=='administrator')){
      const admins=await tx.query("SELECT m.user_id FROM memberships m JOIN users u ON u.id=m.user_id WHERE m.tenant_id=$1 AND m.role='administrator' AND m.state='active' AND u.state='active'",[a.tenantId]);
      if(admins.rowCount===1)throw new ApiError(409,'last_administrator','Keep at least one active school administrator.');
    }
    const result=await tx.query(`UPDATE memberships SET role=$3,state=$4,revision=revision+1 WHERE tenant_id=$1 AND user_id=$2 AND revision=$5 RETURNING user_id,role,state,revision`,[a.tenantId,userId,body.role,body.state,expectedRevision(ctx.request)]);
    if(!result.rows[0])throw new ApiError(409,'revision_conflict','This membership changed. Refresh before saving.');
    await audit(tx,a,'membership.updated',userId,{role:body.role,state:body.state});return result.rows[0];
  })});
  add({method:'GET',path:'/api/v1/schools/:tenant/audit',operation:'auditEvents',handler:ctx=>school(ctx,async(tx,a)=>{
    requireRole(a,['administrator']);
    const p=parse(z.object({limit:z.coerce.number().int().min(1).max(100).default(30),after:z.string().regex(/^[0-9]{1,18}$/).default('0')}).strict(),Object.fromEntries(ctx.url.searchParams));
    const result=await tx.query<{id:string}>('SELECT id,actor_id,action,target,details,created_at FROM audit_events WHERE tenant_id=$1 AND id>$2 ORDER BY id LIMIT $3',[a.tenantId,p.after,p.limit+1]);
    const items=result.rows.slice(0,p.limit);return {items,next:result.rows.length>p.limit?items.at(-1)!.id:null};
  })});

  add({method:'GET',path:'/api/v1/schools/:tenant/labs',operation:'listLabs',handler:ctx=>school(ctx,(tx,a)=>{const p=page(ctx);return listLabs(tx,a,p.limit,p.after);})});
  add({method:'POST',path:'/api/v1/schools/:tenant/topologies/import',operation:'importTopology',body:z.object({archive:z.string().min(4).max(8*1024*1024)}).strict(),handler:ctx=>school(ctx,async()=>({topology:await runEngine('archive',(ctx.body as {archive:string}).archive)}))});
  add({method:'POST',path:'/api/v1/schools/:tenant/labs',operation:'createLab',body:labCreateSchema,status:201,handler:ctx=>school(ctx,(tx,a)=>createLab(tx,a,ctx.request,ctx.body))});
  add({method:'GET',path:'/api/v1/schools/:tenant/labs/:id',operation:'getDraft',handler:ctx=>school(ctx,(tx,a)=>labAccess(tx,a,id(ctx)))});
  add({method:'PUT',path:'/api/v1/schools/:tenant/labs/:id',operation:'saveDraft',body:labUpdateSchema,handler:ctx=>school(ctx,(tx,a)=>updateLab(tx,a,ctx.request,id(ctx),ctx.body))});
  for(const operation of ['validate','propose','student'] as const)add({method:'POST',path:`/api/v1/schools/:tenant/labs/:id/${operation}`,operation:`${operation}Lab`,body:z.object({}).strict(),handler:ctx=>school(ctx,(tx,a)=>inspectDraft(tx,a,id(ctx),operation))});
  add({method:'POST',path:'/api/v1/schools/:tenant/labs/:id/publish',operation:'publishLab',body:z.object({}).strict(),status:201,handler:ctx=>school(ctx,(tx,a)=>publishLab(tx,a,ctx.request,config,id(ctx)))});
  add({method:'GET',path:'/api/v1/schools/:tenant/labs/:id/revisions',operation:'labHistory',handler:ctx=>school(ctx,(tx,a)=>{const p=page(ctx);return listRevisions(tx,a,id(ctx),p.limit,p.after);})});
  add({method:'GET',path:'/api/v1/schools/:tenant/labs/:id/revisions/:revision',operation:'labRevision',handler:ctx=>school(ctx,(tx,a)=>getRevision(tx,a,config,id(ctx),id(ctx,'revision')))});

  registerAssessmentRoutes({add,school,config});
  add({method:'POST',path:'/api/v1/schools/:tenant/authoring/task-yaml',operation:'parseTaskYaml',body:z.object({text:z.string().min(1).max(256*1024),document:z.unknown()}).strict(),handler:ctx=>school(ctx,async(_tx,actor)=>{requireRole(actor,['administrator','instructor']);return runEngine('taskYaml',ctx.body);})});
  registerWorkspaceRoutes({add,school,config});
  registerClassroomControls(add,school,config);
  registerLtiRoutes({add,school,config,pool});
  registerScormRoutes({add,school,config});
  registerAnalyticsRoutes(add,school,config);
  registerPrivacyRoutes(add,pool,config,school);
  const openapi=()=>{
    const paths:Record<string,Record<string,unknown>>={};
    for(const route of routes){
      const target=route.path.replace(/:([a-z]+)/g,'{$1}');
      (paths[target]??={})[route.method.toLowerCase()]={operationId:route.operation,security:route.public?[]:[{session:[]}],
        parameters:[...route.path.matchAll(/:([a-z]+)/g)].map(m=>({name:m[1],in:'path',required:true,schema:{type:'string',...(m[1]==='token'?{pattern:'^[A-Za-z0-9_-]{43}$'}:{format:'uuid'})}})),
        ...(route.body?{requestBody:{required:true,content:{[route.bodyEncoding==='form'?'application/x-www-form-urlencoded':'application/json']:{schema:z.toJSONSchema(route.body,{io:'input',target:'openapi-3.0'})}}}}:{}),
        responses:{[route.status??200]:{description:'Success'},400:{description:'Invalid request'},401:{description:'Sign-in required'},403:{description:'Access refused'},404:{description:'Unavailable'},409:{description:'State conflict'},413:{description:'Size limit'},422:{description:'Invalid simulation evidence'},423:{description:'Workspace frozen'},428:{description:'Revision required'},429:{description:'Rate limit'},503:{description:'Service unavailable'}}};
    }
    return {openapi:'3.0.3',info:{title:'NetForge classroom API',version:'1.0.0'},servers:[{url:config.publicOrigin}],paths,components:{securitySchemes:{session:{type:'apiKey',in:'cookie',name:config.publicOrigin.startsWith('https:')?'__Host-netforge-session':'netforge-session'}}}};
  };
  const compiled=routes.map(route=>({route,names:[...route.path.matchAll(/:([a-z]+)/g)].map(m=>m[1]!),pattern:new RegExp('^'+route.path.replace(/:([a-z]+)/g,'([^/]+)')+'$')}));
  const attempts=new Map<string,{until:number;count:number}>();
  const server=createServer((request,response)=>{void(async()=>{
    const requestId=randomUUID();response.setHeader('X-Request-Id',requestId);
    response.setHeader('Referrer-Policy','no-referrer');
    try{
      const url=new URL(request.url??'/',config.publicOrigin);
      if(url.pathname==='/health/live'){json(response,200,{status:'ok'});return;}
      if(url.pathname==='/health/ready'){await pool.query('SELECT tenant_id FROM retention_status LIMIT 0');json(response,200,{status:'ready'});return;}
      if(request.headers.host!==new URL(config.publicOrigin).host)throw new ApiError(400,'host_refused','Use the configured school address.');
      if(request.method==='GET' && url.pathname==='/api/v1/openapi.json'){json(response,200,openapi());return;}
      const match=compiled.map(item=>({item,match:item.pattern.exec(url.pathname)})).find(m=>m.match && m.item.route.method===request.method);
      if(!match?.match)throw new ApiError(404,'not_found','This route is unavailable.');
      const route=match.item.route;
      if(route.public && !['signInOptions','ltiPublicKeys'].includes(route.operation)){
        // Classroom launches commonly arrive together through one school NAT or reverse proxy.
        const lti=['ltiLoginGet','ltiLoginPost','ltiLaunch'].includes(route.operation);
        const key=(lti?'lti:':'sign-in:')+(request.socket.remoteAddress??'unknown'),now=Date.now();
        let entry=attempts.get(key);if(!entry || entry.until<=now){entry={until:now+60_000,count:0};attempts.set(key,entry);}
        if(++entry.count>(lti?2000:120))throw new ApiError(429,'sign_in_rate','Too many sign-in attempts. Wait a minute.');
        if(attempts.size>10_000)attempts.delete(attempts.keys().next().value!);
      }
      const identity=route.public?undefined:await authenticate(pool,request,config);
      const body=route.body?parse(route.body,await (route.bodyEncoding==='form'?readForm(request):readJson(request,config.maxBodyBytes))):undefined;
      const params=Object.fromEntries(match.item.names.map((name,i)=>[name,match.match![i+1]!]));
      const result=await route.handler({request,response,url,params,body,identity});
      if(!response.headersSent)json(response,route.status??200,result);
    }catch(error){errorResponse(response,error,requestId);}
  })();});
  server.requestTimeout=30_000;server.headersTimeout=10_000;server.keepAliveTimeout=5_000;server.maxHeadersCount=80;
  return server;
}

if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const config=readConfig(),pool=createPool(config.databaseUrl);
  try{
    await mkdir(config.artifactRoot,{recursive:true});
    const role=await pool.query<{rolsuper:boolean;rolbypassrls:boolean}>("SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user");
    if(role.rows[0]?.rolsuper || role.rows[0]?.rolbypassrls)throw new Error('The API database account must enforce row security.');
    await archiveRuntime(pool,config);
    await publicKeys(pool);
    const server=createPlatformServer(config,pool);
    const ltiWorker=startLtiWorker(pool,config);
    server.listen(config.port,config.bind,()=>process.stdout.write(`NetForge classroom API listening on ${config.bind}:${config.port}\n`));
    let closing=false;
    const stop=()=>{if(closing)return;closing=true;server.close(()=>{void ltiWorker.stop().finally(()=>pool.end());});server.closeIdleConnections();setTimeout(()=>{server.closeAllConnections();void ltiWorker.stop().finally(()=>pool.end());},15_000).unref();};
    process.on('SIGTERM',stop);process.on('SIGINT',stop);
  }catch{await pool.end();process.stderr.write('Platform startup failed. Check identity, database role and migration configuration.\n');process.exitCode=1;}
}
