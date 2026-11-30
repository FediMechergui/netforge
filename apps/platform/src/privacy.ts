import {createHash} from 'node:crypto';
import {once} from 'node:events';
import type pg from 'pg';
import type {ServerResponse} from 'node:http';
import {z} from 'zod';
import {transaction,withUser,type Transaction,type TenantIdentity,type Role} from './db.ts';
import type {Context,Route} from './server.ts';
import type {SessionIdentity} from './sessions.ts';
import {logout} from './sessions.ts';
import type {PlatformConfig} from './config.ts';
import {ApiError} from './errors.ts';
import {expectedRevision,parse,uuidSchema} from './http.ts';
import {normalizedSettings} from './analytics/settings.ts';
import {readArtifact} from './artifacts.ts';
import {personalSubmission} from './submissions.ts';
import {personalPracticeResult} from './practice.ts';

interface SchoolMembership {tenant_id:string;role:Role;state:string;revision:number;created_at:string}
async function accountTransaction<T>(pool:pg.Pool,identity:SessionIdentity,fn:(tx:Transaction)=>Promise<T>){
  return withUser(pool,identity.userId,async tx=>{
    if(!(await tx.query('SELECT token_hash FROM sessions WHERE token_hash=$1 AND user_id=$2 AND revoked_at IS NULL AND expires_at>now() AND auth_version=(SELECT auth_version FROM users WHERE id=$2)',[identity.sessionHash,identity.userId])).rowCount)throw new ApiError(401,'session_expired','Sign in again before exporting account data.');
    return fn(tx);
  });
}
async function selectSchool(tx:Transaction,user:string,tenant:string){
  const member=(await tx.query<SchoolMembership>('SELECT tenant_id,role,state,revision,created_at FROM memberships WHERE user_id=$1 AND tenant_id=$2',[user,tenant])).rows[0];
  if(!member)throw new ApiError(404,'not_found','This school is unavailable.');
  await tx.query("SELECT set_config('netforge.tenant_id',$1,true)",[tenant]);return member;
}
async function schoolPolicy(tx:Transaction,member:SchoolMembership,user:string){
  const school=(await tx.query<{name:string;settings:Record<string,unknown>}>('SELECT name,settings FROM tenants WHERE id=$1',[member.tenant_id])).rows[0]!;
  const settings=normalizedSettings(school.settings);
  const otherAdmins=Number((await tx.query<{n:string}>("SELECT count(*) AS n FROM memberships m JOIN users u ON u.id=m.user_id WHERE m.tenant_id=$1 AND m.user_id<>$2 AND m.role='administrator' AND m.state='active' AND u.state='active'",[member.tenant_id,user])).rows[0]!.n);
  return {id:member.tenant_id,name:school.name,role:member.role,state:member.state,assessmentRetentionDays:settings.assessmentRetentionDays,auditRetentionDays:settings.auditRetentionDays,analyticsRetentionDays:settings.retentionDays,assessmentRetentionHold:settings.assessmentRetentionHold,requiresMfa:settings.requireMfa&&member.state==='active'&&member.role!=='student',lastAdministrator:member.state==='active'&&member.role==='administrator'&&otherAdmins===0};
}
export async function privacyOverview(pool:pg.Pool,identity:SessionIdentity){
  return accountTransaction(pool,identity,async tx=>{
    const profile=(await tx.query('SELECT id,display_name,email,issuer,subject,auth_version AS revision,created_at FROM users WHERE id=$1',[identity.userId])).rows[0];
    const members=(await tx.query<SchoolMembership>('SELECT tenant_id,role,state,revision,created_at FROM memberships WHERE user_id=$1 ORDER BY tenant_id',[identity.userId])).rows;
    const schools=[];for(const member of members){await selectSchool(tx,identity.userId,member.tenant_id);schools.push(await schoolPolicy(tx,member,identity.userId));}
    return {profile,schools,canDelete:!schools.some(s=>s.lastAdministrator||s.requiresMfa&&!identity.mfa),
      retained:'Submitted and saved class work, authored course content and assessment attribution remain under a deleted-account identifier. Archived assessments expire after the school retention period unless a hold applies. Audit records expire separately. School backups and external identity/LMS records follow their operators’ policies.'};
  });
}

// Each query is a fixed projection of the requesting user's own records. No token, cookie, verifier, signing key,
// private grading input, hidden fault or another learner's profile is part of the export.
const sections=[
  {name:'enrollments',sql:"SELECT class_id::text AS cursor,class_id,role,state,external_id,revision,created_at FROM enrollments WHERE tenant_id=$1 AND user_id=$2"},
  {name:'ownedClasses',sql:"SELECT id::text AS cursor,id,name,description,archived,created_at,updated_at FROM classes WHERE tenant_id=$1 AND owner_id=$2"},
  {name:'workspaces',sql:"SELECT id::text AS cursor,id,assignment_id,lab_revision_id,revision,frozen,created_at,updated_at,content_digest FROM workspaces WHERE tenant_id=$1 AND owner_id=$2",artifact:'content_digest'},
  {name:'workspaceMemberships',sql:"SELECT workspace_id::text AS cursor,workspace_id,role FROM workspace_members WHERE tenant_id=$1 AND user_id=$2"},
  {name:'deviceAssignments',sql:"SELECT workspace_id::text||':'||device_id AS cursor,workspace_id,device_id,created_at FROM workspace_device_assignments WHERE tenant_id=$1 AND user_id=$2"},
  {name:'checkpoints',sql:"SELECT id::text AS cursor,id,workspace_id,name,description,lab_revision_id,workspace_revision,created_at,content_digest FROM workspace_checkpoints WHERE tenant_id=$1 AND created_by=$2",artifact:'content_digest'},
  {name:'comments',sql:"SELECT id::text AS cursor,id,workspace_id,parent_id,anchor,body,resolved,created_at,updated_at,deleted_at FROM workspace_comments WHERE tenant_id=$1 AND author_id=$2"},
  {name:'hints',sql:"SELECT workspace_id::text||':'||hint_id AS cursor,workspace_id,hint_id,penalty,created_at FROM hint_receipts WHERE tenant_id=$1 AND requested_by=$2"},
  {name:'submissions',sql:"SELECT s.id::text AS cursor,s.id FROM submissions s WHERE s.tenant_id=$1 AND (s.owner_id=$2 OR s.submitted_by=$2 OR EXISTS(SELECT 1 FROM submission_participants p WHERE p.tenant_id=s.tenant_id AND p.submission_id=s.id AND p.user_id=$2))"},
  {name:'practiceChecks',sql:"SELECT p.id::text AS cursor,p.id,p.workspace_id,p.workspace_revision,p.lab_revision_id,p.created_at,j.status FROM practice_checks p JOIN grading_jobs j ON j.tenant_id=p.tenant_id AND j.practice_check_id=p.id WHERE p.tenant_id=$1 AND p.requested_by=$2"},
  {name:'learningPreferences',sql:"SELECT user_id::text AS cursor,enabled,revision,updated_at FROM learning_preferences WHERE tenant_id=$1 AND user_id=$2"},
  {name:'learningEvents',sql:"SELECT lpad(e.id::text,20,'0') AS cursor,e.id,e.class_id,e.assignment_id,e.workspace_id,e.lab_revision_id,e.kind,e.label,e.error_code,e.amount,e.occurred_at FROM learning_events e JOIN learning_subjects p ON p.tenant_id=e.tenant_id AND p.id=e.subject_id WHERE e.tenant_id=$1 AND p.user_id=$2"},
  {name:'learningAttempts',sql:"SELECT e.submission_id::text AS cursor,e.submission_id,e.class_id,e.assignment_id,e.lab_revision_id,e.shared,e.collected_at FROM learning_attempts e JOIN learning_subjects p ON p.tenant_id=e.tenant_id AND p.id=e.subject_id WHERE e.tenant_id=$1 AND p.user_id=$2"},
  {name:'auditHistory',sql:"SELECT lpad(id::text,20,'0') AS cursor,id,action,target,created_at FROM audit_events WHERE tenant_id=$1 AND actor_id=$2"},
  {name:'lmsIdentity',sql:"SELECT registration_id::text AS cursor,registration_id,subject,created_at FROM lti_identities WHERE tenant_id=$1 AND user_id=$2"},
  {name:'gradeDeliveries',sql:"SELECT id::text AS cursor,id,resource_id,status,score_time,delivered_at,created_at FROM lti_grade_deliveries WHERE tenant_id=$1 AND user_id=$2"},
  {name:'invitationAcceptances',sql:"SELECT invitation_id::text AS cursor,invitation_id,created_at FROM invitation_acceptances WHERE tenant_id=$1 AND user_id=$2"},
  {name:'authoredLabs',sql:"SELECT id::text AS cursor,id,title,revision,archived,created_at,updated_at FROM labs WHERE tenant_id=$1 AND author_id=$2"},
  {name:'publishedLabs',sql:"SELECT r.id::text AS cursor,r.id,r.lab_id,r.number,r.title,r.engine_build,r.published_at,l.author_id FROM lab_revisions r JOIN labs l ON l.tenant_id=r.tenant_id AND l.id=r.lab_id WHERE r.tenant_id=$1 AND r.published_by=$2"},
] as const;
const activeExports=new Set<string>();
export async function exportAccount(pool:pg.Pool,identity:SessionIdentity,config:PlatformConfig,response:ServerResponse){
  if(activeExports.has(identity.userId)||activeExports.size>=2)throw new ApiError(429,'export_busy','An account export is already running. Try again when it finishes.');
  activeExports.add(identity.userId);const controller=new AbortController(),closed=()=>controller.abort();response.on('close',closed);
  let guard:pg.PoolClient|undefined;
  response.setTimeout(30000,()=>response.destroy());
  let records=0;const hash=createHash('sha256');
  const write=async(value:unknown,include=true)=>{
    controller.signal.throwIfAborted();const line=JSON.stringify(value)+'\n';if(include){hash.update(line);records++;}
    if(!response.write(line))await once(response,'drain',{signal:controller.signal});
  };
  try{
    const overview=await privacyOverview(pool,identity);
    guard=await pool.connect();await guard.query("SELECT pg_advisory_lock_shared(hashtext('netforge-backup-retention'))");
    response.writeHead(200,{'Content-Type':'application/x-ndjson; charset=utf-8','Content-Disposition':'attachment; filename="netforge-personal-data.jsonl"','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
    await write({type:'manifest',format:'netforge.personal-data/1',startedAt:new Date().toISOString(),profile:overview.profile,
      consistency:'Paged live reads. Changes made during the export may appear; this is not a database snapshot.',
      omissions:['Credentials and private grading inputs are excluded.','Submission and practice feedback follow the current assignment release policy.','Authored content requires an active authorized school role; otherwise its metadata is exported.','Third-party audit details and operational request caches are excluded.'],retention:overview.retained});
    for(const school of overview.schools){
      await write({type:'school',school});
      for(const section of sections){
        let after='';
        for(;;){
          controller.signal.throwIfAborted();
          const rows=await accountTransaction(pool,identity,async tx=>{await selectSchool(tx,identity.userId,school.id);return (await tx.query<Record<string,unknown>&{cursor:string}>(`SELECT * FROM (${section.sql}) personal WHERE cursor>$3 ORDER BY cursor LIMIT 50`,[school.id,identity.userId,after])).rows;});
          if(!rows.length)break;
          for(const row of rows){
            const {cursor,...metadata}=row;after=cursor;
            const value=await accountTransaction(pool,identity,async tx=>{
              const member=await selectSchool(tx,identity.userId,school.id),actor:TenantIdentity={...identity,tenantId:school.id,role:member.role};
              if(section.name==='submissions')return personalSubmission(tx,actor,config,String(metadata.id));
              if(section.name==='practiceChecks')return personalPracticeResult(tx,actor,config,String(metadata.id));
              if(section.name==='authoredLabs'&&member.state==='active'&&member.role!=='student')return {...metadata,draft:(await tx.query('SELECT draft FROM labs WHERE tenant_id=$1 AND id=$2 AND author_id=$3',[school.id,metadata.id,identity.userId])).rows[0]?.draft};
              if(section.name==='publishedLabs'&&member.state==='active'&&(member.role==='administrator'||member.role==='instructor'&&metadata.author_id===identity.userId)){
                const row=(await tx.query<{private_digest:string}>('SELECT private_digest FROM lab_revisions WHERE tenant_id=$1 AND id=$2',[school.id,metadata.id])).rows[0]!;
                return {...metadata,content:await readArtifact(config,school.id,row.private_digest)};
              }
              if('artifact' in section){const digest=String(metadata[section.artifact]);delete metadata[section.artifact];return {...metadata,content:await readArtifact(config,school.id,digest)};}
              return metadata;
            });
            await write({type:section.name,school:school.id,data:value});
          }
          if(rows.length<50)break;
        }
      }
    }
    await write({type:'complete',records,sha256:hash.digest('hex'),finishedAt:new Date().toISOString()},false);response.end();
  }catch(error){if(!response.headersSent)throw error;response.destroy();if(!controller.signal.aborted)process.stderr.write(JSON.stringify({event:'privacy_export_incomplete'})+'\n');}
  finally{
    if(guard){try{await guard.query("SELECT pg_advisory_unlock_shared(hashtext('netforge-backup-retention'))");guard.release();}catch{guard.release(true);}}
    activeExports.delete(identity.userId);response.off('close',closed);
  }
}

export function registerPrivacyRoutes(add:(route:Route)=>void,pool:pg.Pool,config:PlatformConfig,school:<T>(ctx:Context,fn:(tx:Transaction,actor:TenantIdentity)=>Promise<T>)=>Promise<T>){
  add({method:'GET',path:'/api/v1/account/privacy',operation:'accountPrivacy',handler:ctx=>privacyOverview(pool,ctx.identity!)});
  add({method:'GET',path:'/api/v1/account/export',operation:'exportPersonalData',handler:ctx=>exportAccount(pool,ctx.identity!,config,ctx.response)});
  add({method:'DELETE',path:'/api/v1/account',operation:'eraseAccount',body:z.object({confirmation:z.literal('DELETE MY ACCOUNT')}).strict(),handler:async ctx=>{
    const result=await transaction(pool,async tx=>{
      await tx.query("SELECT set_config('netforge.user_id',$1,true)",[ctx.identity!.userId]);
      const result=(await tx.query<{result:{deleted?:boolean;error?:string;schools?:number;assessmentRecordsRetained?:boolean}}>('SELECT erase_own_account($1,$2) AS result',[ctx.identity!.sessionHash,expectedRevision(ctx.request)])).rows[0]!.result;
      const messages:Record<string,string>={last_administrator:'Assign another active administrator in every school before deleting your account.',mfa_required:'Verify multi-factor school sign-in before deleting this staff account.',revision_conflict:'Your account changed. Reload its privacy details.',session_expired:'Sign in again before deleting your account.',account_unavailable:'This account is unavailable.'};
      if(result.error)throw new ApiError(result.error==='last_administrator'||result.error==='revision_conflict'?409:result.error==='mfa_required'?403:401,result.error,messages[result.error]??'The account could not be deleted.');
      return result;
    });
    await logout(pool,ctx.response,config,ctx.identity!);return result;
  }});
  add({method:'GET',path:'/api/v1/schools/:tenant/retention',operation:'retentionStatus',handler:ctx=>school(ctx,async(tx,actor)=>{
    if(actor.role!=='administrator')throw new ApiError(403,'role_required','School administration is required.');
    parse(uuidSchema,ctx.params.tenant);return {status:(await tx.query('SELECT checked_at,workspaces_removed,audit_events_removed FROM retention_status WHERE tenant_id=$1',[actor.tenantId])).rows[0]??null};
  })});
}
