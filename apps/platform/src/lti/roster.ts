import { createHash,randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { z } from 'zod';
import { audit,type Transaction,type TenantIdentity } from '../db.ts';
import { ApiError,assertFound } from '../errors.ts';
import { idempotent,parse,uuidSchema } from '../http.ts';
import type { PlatformConfig } from '../config.ts';
import { classAccess } from '../classes.ts';
import { limitedResponse,providerFetch,serviceUrl } from './network.ts';
import { launchRole,provisionIdentity } from './launch.ts';
import { serviceToken,nextPage } from './services.ts';
import { NRPS,type LtiContext,type LtiRegistration } from './types.ts';

interface Member {subject:string;name:string;role:'student'|'instructor';active:boolean}
interface Enrollment {user_id:string;external_id:string|null;display_name:string;role:string;state:string;revision:number}
const pageSchema=z.object({context:z.object({id:z.string().min(1).max(255)}),members:z.array(z.object({user_id:z.string().min(1).max(255),name:z.string().max(1000).optional(),given_name:z.string().max(500).optional(),family_name:z.string().max(500).optional(),roles:z.array(z.string().max(255)).min(1).max(50),status:z.enum(['Active','Inactive','Deleted'])})).max(1000)});
async function connected(tx:Transaction,actor:TenantIdentity,classId:string){
  const classroom=await classAccess(tx,actor,classId,true);if(classroom.archived)throw new ApiError(409,'class_archived','Restore this class before synchronizing its roster.');
  const context=assertFound((await tx.query<LtiContext>('SELECT * FROM lti_contexts WHERE tenant_id=$1 AND class_id=$2',[actor.tenantId,classId])).rows[0]);
  const registration=assertFound((await tx.query<LtiRegistration>('SELECT * FROM lti_registrations WHERE tenant_id=$1 AND id=$2 AND enabled',[actor.tenantId,context.registration_id])).rows[0]);return {context,registration,classroom};
}
async function snapshot(tx:Transaction,actor:TenantIdentity,context:LtiContext,subjects:string[]){
  const enrollments=(await tx.query<Enrollment>('SELECT e.user_id,e.external_id,u.display_name,e.role,e.state,e.revision FROM enrollments e JOIN users u ON u.id=e.user_id WHERE e.tenant_id=$1 AND e.class_id=$2 ORDER BY e.user_id LIMIT 10001',[actor.tenantId,context.class_id])).rows;
  if(enrollments.length>10000)throw new ApiError(409,'lti_class_limit','This class exceeds the roster reconciliation limit. Split it into smaller classes.');
  const identities=(await tx.query<{subject:string;user_id:string;role:string;state:string;revision:number;user_state:string}>(`SELECT i.subject,i.user_id,m.role,m.state,m.revision,u.state AS user_state FROM lti_identities i JOIN memberships m ON m.tenant_id=i.tenant_id AND m.user_id=i.user_id JOIN users u ON u.id=i.user_id WHERE i.tenant_id=$1 AND i.registration_id=$2 AND (i.subject=ANY($3::text[]) OR i.user_id IN (SELECT user_id FROM enrollments WHERE tenant_id=$1 AND class_id=$4)) ORDER BY i.subject`,[actor.tenantId,context.registration_id,subjects,context.class_id])).rows;
  return {enrollments,identities,hash:createHash('sha256').update(JSON.stringify({enrollments,identities})).digest('hex')};
}
export async function previewRoster(tx:Transaction,actor:TenantIdentity,config:PlatformConfig,classId:string){
  const {context,registration,classroom}=await connected(tx,actor,classId);
  if(!context.names_url)throw new ApiError(409,'lti_roster_unavailable','Open this course from the LMS with roster access enabled, then try again.');
  const token=await serviceToken(tx,registration,NRPS+'scope/contextmembership.readonly'),seen=new Set<string>(),subjects=new Set<string>(),members:Member[]=[];
  let url:string|undefined=serviceUrl(config,registration,context.names_url);const started=Date.now();
  while(url){
    if(seen.has(url)||seen.size>=10||Date.now()-started>20_000)throw new ApiError(502,'lti_roster_limit','The LMS roster exceeded the page or time limit. No enrollments were changed.');seen.add(url);
    const response=await providerFetch(url,{headers:{Accept:'application/vnd.ims.lti-nrps.v2.membershipcontainer+json',Authorization:'Bearer '+token}}),parsed=pageSchema.safeParse(await limitedResponse(response));
    if(!parsed.success)throw new ApiError(502,'lti_roster_response','The LMS returned an invalid roster. No enrollments were changed.');const page=parsed.data;
    if(page.context.id!==context.external_id)throw new ApiError(502,'lti_roster_context','The LMS returned another course’s roster. No enrollments were changed.');
    for(const value of page.members){
      if(subjects.has(value.user_id)||value.user_id.includes('\0')||members.length>=1000)throw new ApiError(502,'lti_roster_limit','The LMS roster is duplicated or exceeds 1000 members. No enrollments were changed.');subjects.add(value.user_id);
      const name=(value.name??[value.given_name,value.family_name].filter(Boolean).join(' ')).trim().slice(0,160)||'LMS member';if(name.includes('\0'))throw new ApiError(502,'lti_roster_name','The LMS returned an invalid member name.');
      let role:'student'|'instructor';try{role=launchRole(value.roles);}catch{throw new ApiError(502,'lti_roster_roles','The LMS roster contains an unsupported membership role. No enrollments were changed.');}
      members.push({subject:value.user_id,name,role,active:value.status==='Active'});
    }
    url=nextPage(config,registration,response.headers.get('Link'),url);
  }
  const current=await snapshot(tx,actor,context,[...subjects]),prefix='lti:'+registration.id+':',changes:{subject:string;name:string;action:string;role:string;blocked?:string}[]=[];
  for(const member of members){const identity=current.identities.find(i=>i.subject===member.subject),enrolled=identity&&current.enrollments.find(e=>e.user_id===identity.user_id);
    if(!member.active){if(enrolled?.state==='active'&&enrolled.external_id?.startsWith(prefix)&&enrolled.user_id!==classroom.owner_id)changes.push({subject:member.subject,name:enrolled.display_name,action:'remove',role:enrolled.role});continue;}
    const blocked=identity&&(identity.state!=='active'||identity.user_state!=='active')?'The school account is disabled or removed.':member.role==='instructor'&&(identity?identity.role==='student':!registration.provision_instructors)?'An administrator must approve this instructor account.':undefined;
    const action=!enrolled?'add':enrolled.state!=='active'?'restore':enrolled.role!==member.role&&enrolled.user_id!==classroom.owner_id?'role':'keep';
    changes.push({subject:member.subject,name:member.name,action,role:member.role,...(blocked?{blocked}:{})});
  }
  for(const enrolled of current.enrollments)if(enrolled.state==='active'&&enrolled.external_id?.startsWith(prefix)&&enrolled.user_id!==classroom.owner_id&&!subjects.has(enrolled.external_id.slice(prefix.length)))changes.push({subject:enrolled.external_id.slice(prefix.length),name:enrolled.display_name,action:'remove',role:enrolled.role});
  const id=randomUUID();await tx.query('DELETE FROM lti_roster_previews WHERE tenant_id=$1 AND expires_at<now()',[actor.tenantId]);
  await tx.query("INSERT INTO lti_roster_previews(tenant_id,id,context_id,created_by,snapshot_hash,members,expires_at) VALUES($1,$2,$3,$4,$5,$6,now()+interval '10 minutes')",[actor.tenantId,id,context.id,actor.userId,current.hash,JSON.stringify(members)]);
  await audit(tx,actor,'lti.roster_previewed',classId,{members:members.length});return {id,changes,blocked:changes.some(change=>change.blocked),expiresAt:new Date(Date.now()+10*60_000).toISOString()};
}
export const applyRosterSchema=z.object({previewId:uuidSchema,removeMissing:z.boolean().default(false)}).strict();
export async function applyRoster(tx:Transaction,actor:TenantIdentity,request:IncomingMessage,classId:string,input:unknown){
  const body=parse(applyRosterSchema,input),{context,registration,classroom}=await connected(tx,actor,classId);
  return idempotent(tx,actor,request,'lti.roster.'+classId,body,200,async()=>{
    // Identity mapping, launches and roster application share this order before locking enrollments.
    await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['lti-identities:'+registration.id]);
    await tx.query('SELECT id FROM classes WHERE tenant_id=$1 AND id=$2 FOR UPDATE',[actor.tenantId,classId]);
    await tx.query('SELECT user_id FROM enrollments WHERE tenant_id=$1 AND class_id=$2 FOR UPDATE',[actor.tenantId,classId]);
    const preview=assertFound((await tx.query<{members:Member[];snapshot_hash:string;expires_at:Date;applied_at:Date|null}>('SELECT members,snapshot_hash,expires_at,applied_at FROM lti_roster_previews WHERE tenant_id=$1 AND id=$2 AND context_id=$3 AND created_by=$4 FOR UPDATE',[actor.tenantId,body.previewId,context.id,actor.userId])).rows[0]);
    if(preview.applied_at||preview.expires_at.getTime()<=Date.now())throw new ApiError(410,'lti_roster_expired','Preview the LMS roster again before applying it.');
    const subjects=preview.members.map(member=>member.subject);
    await tx.query('SELECT m.user_id FROM memberships m JOIN lti_identities i ON i.tenant_id=m.tenant_id AND i.user_id=m.user_id JOIN users u ON u.id=m.user_id WHERE i.tenant_id=$1 AND i.registration_id=$2 AND (i.subject=ANY($3::text[]) OR i.user_id IN (SELECT user_id FROM enrollments WHERE tenant_id=$1 AND class_id=$4)) FOR SHARE OF m,u',[actor.tenantId,registration.id,subjects,classId]);
    const current=await snapshot(tx,actor,context,subjects);if(current.hash!==preview.snapshot_hash)throw new ApiError(409,'lti_roster_changed','The class roster or identity mappings changed. Review a fresh preview.');
    let enrolled=0,removed=0;const active=new Set<string>(),prefix='lti:'+registration.id+':';
    for(const member of [...preview.members].sort((a,b)=>a.subject.localeCompare(b.subject))){if(!member.active)continue;active.add(member.subject);
      const account=await provisionIdentity(tx,registration,member.subject,member.name,member.role),role=account.id===classroom.owner_id?'instructor':member.role;
      await tx.query(`INSERT INTO enrollments(tenant_id,class_id,user_id,role,external_id) VALUES($1,$2,$3,$4,$5) ON CONFLICT(tenant_id,class_id,user_id) DO UPDATE SET role=excluded.role,state='active',external_id=excluded.external_id,revision=enrollments.revision+1`,[actor.tenantId,classId,account.id,role,prefix+member.subject]);enrolled++;
    }
    if(body.removeMissing)for(const item of current.enrollments)if(item.state==='active'&&item.user_id!==classroom.owner_id&&item.external_id?.startsWith(prefix)&&!active.has(item.external_id.slice(prefix.length))){await tx.query("UPDATE enrollments SET state='removed',revision=revision+1 WHERE tenant_id=$1 AND class_id=$2 AND user_id=$3",[actor.tenantId,classId,item.user_id]);removed++;}
    await tx.query('UPDATE lti_roster_previews SET applied_at=now() WHERE tenant_id=$1 AND id=$2',[actor.tenantId,body.previewId]);await audit(tx,actor,'lti.roster_applied',classId,{enrolled,removed});return {enrolled,removed};
  });
}
