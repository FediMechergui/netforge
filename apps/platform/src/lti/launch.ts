import { randomUUID } from 'node:crypto';
import type { IncomingMessage,ServerResponse } from 'node:http';
import type pg from 'pg';
import { createLocalJWKSet,jwtVerify,type JWTPayload,type JSONWebKeySet } from 'jose';
import { z } from 'zod';
import { transaction,type Transaction,type TenantIdentity,requireRole,audit } from '../db.ts';
import { ApiError,assertFound } from '../errors.ts';
import { cookies,createSession,newToken,sessionHash } from '../sessions.ts';
import { parse,uuidSchema } from '../http.ts';
import { inputBudget } from '../input-budget.ts';
import type { PlatformConfig } from '../config.ts';
import { assignmentAccess } from '../assignments.ts';
import { classAccess } from '../classes.ts';
import { endpoint,limitedResponse,providerFetch,serviceUrl } from './network.ts';
import { signMessage } from './keys.ts';
import { AGS,DL,LTI,NRPS,type DeepLinkSettings,type LtiContext,type LtiLaunch,type LtiRegistration } from './types.ts';

const loginSchema=z.object({iss:z.string().max(2048),login_hint:z.string().min(1).max(8192),target_link_uri:z.string().max(2048),client_id:z.string().max(255).optional(),lti_deployment_id:z.string().max(255).optional(),lti_message_hint:z.string().max(8192).optional()}).strict();
const string=(value:unknown,max=255):value is string=>typeof value==='string'&&value.length>0&&value.length<=max&&!value.includes('\0');
const object=(value:unknown):Record<string,unknown>=>typeof value==='object'&&value!==null&&!Array.isArray(value)?value as Record<string,unknown>:{};
function refused(message='The LMS launch failed validation. Open the course link again.'):never{throw new ApiError(401,'lti_launch_refused',message);}
export function launchRole(roles:unknown):'student'|'instructor'{
  if(!Array.isArray(roles)||roles.length>50||!roles.every(role=>typeof role==='string'))return refused();
  if(roles.some(role=>['http://purl.imsglobal.org/vocab/lis/v2/membership#Instructor','http://purl.imsglobal.org/vocab/lis/v2/membership#TeachingAssistant'].includes(role)))return 'instructor';
  if(roles.includes('http://purl.imsglobal.org/vocab/lis/v2/membership#Learner'))return 'student';
  return refused('This course launch must include a learner or instructor membership role.');
}
export function validateLaunch(payload:JWTPayload,registration:LtiRegistration,config:PlatformConfig,nonce:string,target:string){
  inputBudget(payload);
  if(payload.nonce!==nonce||!string(payload.sub)||typeof payload.exp!=='number'||typeof payload.iat!=='number'||payload[LTI+'version']!=='1.3.0'||payload[LTI+'deployment_id']!==registration.deployment_id||payload[LTI+'target_link_uri']!==target)return refused();
  if(Array.isArray(payload.aud)&&payload.aud.length>1&&payload.azp!==registration.client_id||payload.azp!==undefined&&payload.azp!==registration.client_id)return refused();
  if(Array.isArray(payload.aud)&&payload.aud.some(audience=>audience!==registration.client_id))return refused();
  const type=payload[LTI+'message_type'];if(type!=='LtiResourceLinkRequest'&&type!=='LtiDeepLinkingRequest')return refused('This LMS message type is not supported.');
  const role=launchRole(payload[LTI+'roles']),context=object(payload[LTI+'context']);
  if(!string(context.id))return refused('Launch NetForge from an LMS course with a stable context identifier.');
  const names=object(payload[NRPS+'claim/namesroleservice']),grades=object(payload[AGS+'claim/endpoint']);
  const namesUrl=names.context_memberships_url===undefined?undefined:serviceUrl(config,registration,names.context_memberships_url);
  const lineitem=grades.lineitem===undefined?undefined:serviceUrl(config,registration,grades.lineitem);
  const scopes=Array.isArray(grades.scope)&&grades.scope.length<=10?grades.scope.filter((scope):scope is string=>typeof scope==='string'&&[AGS+'scope/score',AGS+'scope/lineitem',AGS+'scope/lineitem.readonly',AGS+'scope/result.readonly'].includes(scope)):[];
  let deep:DeepLinkSettings|undefined;
  if(type==='LtiDeepLinkingRequest'){
    if(role!=='instructor')return refused('Only a course instructor can select LMS assignment links.');
    const settings=object(payload[DL+'deep_linking_settings']);
    if(!Array.isArray(settings.accept_types)||!settings.accept_types.includes('ltiResourceLink')||!Array.isArray(settings.accept_presentation_document_targets)||!settings.accept_presentation_document_targets.includes('window'))return refused('Configure this LMS tool to accept resource links opening in a new window.');
    if(settings.data!==undefined&&!string(settings.data,8192))return refused();
    deep={returnUrl:serviceUrl(config,registration,settings.deep_link_return_url),multiple:settings.accept_multiple===true,lineitem:settings.accept_lineitem===true,...(settings.data!==undefined?{data:settings.data as string}:{})};
  }
  const resource=object(payload[LTI+'resource_link']),custom=object(payload[LTI+'custom']);
  if(type==='LtiResourceLinkRequest'&&!string(resource.id))return refused();
  const assignment=custom.netforge_assignment===undefined?undefined:parse(uuidSchema,custom.netforge_assignment);
  return {type,role,subject:payload.sub,name:(string(payload.name,1000)?payload.name:'LMS member').slice(0,160),contextId:context.id,contextTitle:(string(context.title,1000)?context.title:'LMS course').slice(0,160),namesUrl,lineitem,scopes,deep,resourceId:resource.id as string|undefined,assignment,mfa:Array.isArray(payload.amr)&&payload.amr.includes('mfa')};
}
/** A verified external identity is never merged with a local account merely because their email matches. */
export async function provisionIdentity(tx:Transaction,registration:LtiRegistration,subject:string,name:string,role:'student'|'instructor'){
  await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['lti-identities:'+registration.id]);
  const existing=(await tx.query<{user_id:string;role:'student'|'instructor'|'administrator';state:string;user_state:string}>(`SELECT i.user_id,m.role,m.state,u.state AS user_state FROM lti_identities i JOIN memberships m ON m.tenant_id=i.tenant_id AND m.user_id=i.user_id JOIN users u ON u.id=i.user_id WHERE i.tenant_id=$1 AND i.registration_id=$2 AND i.subject=$3`,[registration.tenant_id,registration.id,subject])).rows[0];
  if(existing){
    if(existing.state!=='active'||existing.user_state!=='active')throw new ApiError(403,'lti_membership_removed','A school administrator must restore this account before it can launch from the LMS.');
    if(role==='instructor'&&existing.role==='student')throw new ApiError(403,'lti_role_upgrade','A school administrator must approve this existing learner’s instructor role.');
    return {id:existing.user_id,role:existing.role};
  }
  if(role==='instructor'&&!registration.provision_instructors)throw new ApiError(403,'lti_instructor_mapping','Ask the school administrator to link your instructor account or allow instructor provisioning for this LMS.');
  const id=randomUUID();
  await tx.query('INSERT INTO users(id,issuer,subject,display_name) VALUES($1,$2,$3,$4)',[id,'netforge:lti:'+registration.id,subject,name]);
  await tx.query('INSERT INTO memberships(tenant_id,user_id,role) VALUES($1,$2,$3)',[registration.tenant_id,id,role]);
  await tx.query('INSERT INTO lti_identities(tenant_id,registration_id,subject,user_id) VALUES($1,$2,$3,$4)',[registration.tenant_id,registration.id,subject,id]);return {id,role};
}
export function createLtiLaunch(pool:pg.Pool,config:PlatformConfig){
  const cookieName=config.publicOrigin.startsWith('https:')?'__Host-netforge-lti':'netforge-lti';
  const cookie=(value:string,seconds:number)=>`${cookieName}=${value}; Path=/; HttpOnly; Max-Age=${seconds}${config.publicOrigin.startsWith('https:')?'; SameSite=None; Secure':'; SameSite=Lax'}`;
  const launchUrl=(id:string)=>config.publicOrigin+'/api/v1/lti/'+id+'/launch';
  const keys=new Map<string,{until:number;fetched:number;get:ReturnType<typeof createLocalJWKSet>}>();
  async function loadKeys(record:LtiRegistration){
    const document=await limitedResponse(await providerFetch(record.jwks_url),128*1024),jwks=object(document);
    if(!Array.isArray(jwks.keys)||!jwks.keys.length||jwks.keys.length>32)return refused();
    const key={until:Date.now()+60_000,fetched:Date.now(),get:createLocalJWKSet(document as JSONWebKeySet)};
    if(keys.size>=200)keys.delete(keys.keys().next().value!);keys.set(record.id+':'+record.revision,key);return key;
  }
  async function registration(id:string){return assertFound((await pool.query<LtiRegistration>('SELECT * FROM lti_registration($1)',[id])).rows[0]);}
  return {
    async begin(response:ServerResponse,id:string,input:unknown){
      const body=parse(loginSchema,input),record=await registration(id),target=launchUrl(id);
      if(body.iss!==record.issuer||body.client_id!==undefined&&body.client_id!==record.client_id||body.lti_deployment_id!==undefined&&body.lti_deployment_id!==record.deployment_id||body.target_link_uri!==target)return refused();
      const state=newToken(),nonce=newToken(),browser=newToken();
      await transaction(pool,async tx=>{
        await tx.query("DELETE FROM lti_states WHERE expires_at<now()-interval '1 hour'");
        await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['lti-state:'+id]);
        if(Number((await tx.query<{count:string}>('SELECT count(*) FROM lti_states WHERE registration_id=$1 AND consumed_at IS NULL AND expires_at>now()',[id])).rows[0]!.count)>=2000)throw new ApiError(429,'lti_login_limit','This LMS has too many unfinished launches. Wait a few minutes and try again.');
        await tx.query("INSERT INTO lti_states(state_hash,registration_id,registration_revision,browser_hash,nonce,target_uri,expires_at) VALUES($1,$2,$3,$4,$5,$6,now()+interval '5 minutes')",[sessionHash(state),id,record.revision,sessionHash(browser),nonce,target]);
      });
      const url=endpoint(config,record.authorization_url);
      for(const [key,value] of Object.entries({scope:'openid',response_type:'id_token',response_mode:'form_post',prompt:'none',client_id:record.client_id,redirect_uri:target,login_hint:body.login_hint,state,nonce,...(body.lti_message_hint?{lti_message_hint:body.lti_message_hint}:{})}))url.searchParams.set(key,value);
      response.writeHead(302,{Location:url.href,'Set-Cookie':cookie(browser,300),'Cache-Control':'no-store'});response.end();
    },
    async finish(request:IncomingMessage,response:ServerResponse,id:string,body:{state:string;id_token:string}){
      const browser=cookies(request).get(cookieName);if(!browser||!/^[-_A-Za-z0-9]{43}$/.test(browser)||!/^[-_A-Za-z0-9]{43}$/.test(body.state))return refused();
      const row=(await pool.query<{nonce:string;target_uri:string;registration_revision:number}>(`SELECT nonce,target_uri,registration_revision FROM lti_states WHERE state_hash=$1 AND browser_hash=$2 AND registration_id=$3 AND consumed_at IS NULL AND expires_at>now()`,[sessionHash(body.state),sessionHash(browser),id])).rows[0];if(!row)return refused();
      const record=await registration(id);if(record.revision!==row.registration_revision)return refused('The LMS connection changed during sign-in. Open the course link again.');
      const cacheId=id+':'+record.revision;let key=keys.get(cacheId);
      if(!key||key.until<Date.now())key=await loadKeys(record);
      let payload:JWTPayload;
      const options={issuer:record.issuer,audience:record.client_id,algorithms:['RS256'],maxTokenAge:'5m',clockTolerance:5};
      try{payload=(await jwtVerify(body.id_token,key.get,options)).payload;}
      catch(error){
        // A newly announced kid may be a legitimate provider rollover. Limit refreshes to one per second.
        if(typeof error!=='object'||error===null||!('code' in error)||error.code!=='ERR_JWKS_NO_MATCHING_KEY'||Date.now()-key.fetched<1000)return refused();
        key=await loadKeys(record);try{payload=(await jwtVerify(body.id_token,key.get,options)).payload;}catch{return refused();}
      }
      const claims=validateLaunch(payload,record,config,row.nonce,row.target_uri);
      const launch=await transaction(pool,async tx=>{
        if(!(await tx.query('UPDATE lti_states SET consumed_at=now() WHERE state_hash=$1 AND consumed_at IS NULL AND expires_at>now() RETURNING state_hash',[sessionHash(body.state)])).rowCount)return refused();
        await tx.query("SELECT set_config('netforge.tenant_id',$1,true)",[record.tenant_id]);
        const current=assertFound((await tx.query<LtiRegistration>('SELECT * FROM lti_registrations WHERE tenant_id=$1 AND id=$2 FOR SHARE',[record.tenant_id,id])).rows[0]);
        if(!current.enabled||current.revision!==record.revision)return refused();
        const account=await provisionIdentity(tx,record,claims.subject,claims.name,claims.role);await tx.query("SELECT set_config('netforge.user_id',$1,true)",[account.id]);
        const actor:TenantIdentity={tenantId:record.tenant_id,userId:account.id,role:account.role,sessionHash:'',mfa:claims.mfa};
        const settings=(await tx.query<{settings:{requireMfa?:boolean}}>('SELECT settings FROM tenants WHERE id=$1',[record.tenant_id])).rows[0]!.settings;
        if(settings.requireMfa&&account.role!=='student'&&!claims.mfa)throw new ApiError(403,'mfa_required','This school requires an LMS sign-in with multi-factor authentication for instructors.');
        await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['lti-context:'+id+':'+claims.contextId]);
        let context=(await tx.query<LtiContext>('SELECT * FROM lti_contexts WHERE tenant_id=$1 AND registration_id=$2 AND external_id=$3',[record.tenant_id,id,claims.contextId])).rows[0];
        if(!context){
          if(claims.role!=='instructor')throw new ApiError(409,'lti_course_unmapped','Ask your instructor to open this course’s NetForge tool before learners launch it.');
          const classId=randomUUID();await tx.query('INSERT INTO classes(tenant_id,id,name,owner_id) VALUES($1,$2,$3,$4)',[record.tenant_id,classId,claims.contextTitle,account.id]);
          context=(await tx.query<LtiContext>('INSERT INTO lti_contexts(tenant_id,id,registration_id,external_id,class_id) VALUES($1,$2,$3,$4,$5) RETURNING *',[record.tenant_id,randomUUID(),id,claims.contextId,classId])).rows[0]!;
          await audit(tx,actor,'lti.class_created',classId);
        }
        const classroom=assertFound((await tx.query<{archived:boolean;owner_id:string}>('SELECT archived,owner_id FROM classes WHERE tenant_id=$1 AND id=$2',[record.tenant_id,context.class_id])).rows[0]);if(classroom.archived)throw new ApiError(409,'class_archived','This course is archived in NetForge.');
        const enrollment=(await tx.query<{role:string;state:string}>('SELECT role,state FROM enrollments WHERE tenant_id=$1 AND class_id=$2 AND user_id=$3',[record.tenant_id,context.class_id,account.id])).rows[0];
        if(enrollment?.state==='removed')throw new ApiError(403,'lti_enrollment_removed','Your instructor must restore your class enrollment before you can launch this course.');
        const role=classroom.owner_id===account.id?'instructor':claims.role;
        await tx.query(`INSERT INTO enrollments(tenant_id,class_id,user_id,role,external_id) VALUES($1,$2,$3,$4,$5) ON CONFLICT(tenant_id,class_id,user_id) DO UPDATE SET role=excluded.role,external_id=excluded.external_id,revision=enrollments.revision+1`,[record.tenant_id,context.class_id,account.id,role,'lti:'+id+':'+claims.subject]);
        if(claims.namesUrl&&claims.role==='instructor')await tx.query('UPDATE lti_contexts SET names_url=$3 WHERE tenant_id=$1 AND id=$2',[record.tenant_id,context.id,claims.namesUrl]);
        let assignment:string|undefined;
        if(claims.type==='LtiResourceLinkRequest'){
          const resource=(await tx.query<{assignment_id:string}>('SELECT assignment_id FROM lti_resources WHERE tenant_id=$1 AND context_id=$2 AND external_id=$3',[record.tenant_id,context.id,claims.resourceId])).rows[0];
          assignment=resource?.assignment_id??claims.assignment;if(!assignment)throw new ApiError(409,'lti_assignment_unmapped','Use the LMS content-selection tool to add a NetForge assignment link.');
          if(resource&&claims.assignment&&resource.assignment_id!==claims.assignment)return refused('This LMS resource link cannot change its published assignment. Create a new link.');
          const assigned=await assignmentAccess(tx,actor,assignment);if(assigned.class_id!==context.class_id)return refused();
          await tx.query(`INSERT INTO lti_resources(tenant_id,id,context_id,external_id,assignment_id,lineitem_url,scopes) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(tenant_id,context_id,external_id) DO UPDATE SET lineitem_url=coalesce(excluded.lineitem_url,lti_resources.lineitem_url),scopes=excluded.scopes`,[record.tenant_id,randomUUID(),context.id,claims.resourceId,assignment,claims.lineitem??null,JSON.stringify(claims.scopes)]);
        }
        const launchId=randomUUID();await tx.query("INSERT INTO lti_launches(tenant_id,id,context_id,user_id,message_type,assignment_id,deep_link,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7,now()+interval '15 minutes')",[record.tenant_id,launchId,context.id,account.id,claims.type,assignment??null,claims.deep??null]);
        await audit(tx,actor,'lti.launched',context.class_id,{messageType:claims.type});await createSession(tx,response,config,account.id,claims.mfa);return launchId;
      });
      const session=response.getHeader('Set-Cookie');response.setHeader('Set-Cookie',[...(Array.isArray(session)?session:session?[String(session)]:[]),cookie('',0)]);
      response.writeHead(303,{Location:'/classroom?school='+record.tenant_id+'&lti='+launch,'Cache-Control':'no-store'});response.end();
    },
  };
}
export async function launchAccess(tx:Transaction,actor:TenantIdentity,id:string,allowCompleted=false){
  const row=assertFound((await tx.query<LtiLaunch & {class_id:string;registration_id:string;connection_name:string}>(`SELECT l.*,c.class_id,c.registration_id,r.name AS connection_name FROM lti_launches l JOIN lti_contexts c ON c.tenant_id=l.tenant_id AND c.id=l.context_id JOIN lti_registrations r ON r.tenant_id=c.tenant_id AND r.id=c.registration_id WHERE l.tenant_id=$1 AND l.id=$2 AND l.user_id=$3 AND r.enabled`,[actor.tenantId,id,actor.userId])).rows[0]);
  if(row.expires_at.getTime()<=Date.now()||row.completed_at&&!allowCompleted)throw new ApiError(410,'lti_launch_expired','This LMS launch expired or was completed. Open the course link again.');
  await classAccess(tx,actor,row.class_id,row.message_type==='LtiDeepLinkingRequest');return row;
}
export async function deepLinkResponse(tx:Transaction,actor:TenantIdentity,config:PlatformConfig,id:string,assignments:string[]){
  requireRole(actor,['instructor','administrator']);const launch=await launchAccess(tx,actor,id),settings=launch.deep_link;
  if(launch.message_type!=='LtiDeepLinkingRequest'||!settings)throw new ApiError(400,'lti_message_type','This launch is not a content-selection request.');
  if(assignments.length>20||new Set(assignments).size!==assignments.length||!settings.multiple&&assignments.length>1)throw new ApiError(400,'lti_selection','Choose distinct assignments within the LMS selection limit.');
  const registration=assertFound((await tx.query<LtiRegistration>('SELECT * FROM lti_registrations WHERE tenant_id=$1 AND id=$2 AND enabled',[actor.tenantId,launch.registration_id])).rows[0]);
  const items=[];
  for(const id of assignments){const assignment=await assignmentAccess(tx,actor,id,true);if(assignment.class_id!==launch.class_id||assignment.archived)throw new ApiError(400,'lti_selection','Choose an active assignment from this LMS course.');
    items.push({type:'ltiResourceLink',title:assignment.title,url:config.publicOrigin+'/api/v1/lti/'+registration.id+'/launch',custom:{netforge_assignment:id},presentation:{documentTarget:'window'},...(settings.lineitem?{lineItem:{scoreMaximum:100,label:assignment.title,resourceId:id,tag:'netforge.assignment'}}:{})});
  }
  const token=await signMessage(tx,{nonce:newToken(),[LTI+'message_type']:'LtiDeepLinkingResponse',[LTI+'version']:'1.3.0',[LTI+'deployment_id']:registration.deployment_id,[DL+'content_items']:items,...(settings.data===undefined?{}:{[DL+'data']:settings.data})},registration.client_id,registration.issuer);
  if(!(await tx.query('UPDATE lti_launches SET completed_at=now() WHERE tenant_id=$1 AND id=$2 AND completed_at IS NULL RETURNING id',[actor.tenantId,launch.id])).rowCount)throw new ApiError(409,'lti_selection_used','This selection was already returned to the LMS.');
  await audit(tx,actor,'lti.links_selected',launch.class_id,{count:items.length});return {url:serviceUrl(config,registration,settings.returnUrl),jwt:token};
}
