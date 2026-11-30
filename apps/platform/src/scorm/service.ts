import { createHash,randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { z } from 'zod';
import { audit,requireRole,type Transaction,type TenantIdentity } from '../db.ts';
import { ApiError,assertFound } from '../errors.ts';
import { expectedRevision,idempotent,parse,uuidSchema } from '../http.ts';
import type { PlatformConfig } from '../config.ts';
import { assignmentAccess } from '../assignments.ts';
import { selectedAttempts } from '../gradebook.ts';
import { gradesReleased } from '../lti/grades.ts';
import { endpoint } from '../lti/network.ts';
import { scormPackage } from './package.ts';

interface PackageRow {id:string;assignment_id:string;lab_revision_id:string;lms_origin:string;mastery:number;enabled:boolean;revision:number;created_at:Date}
export const scormSettingsSchema=z.object({origins:z.array(z.string().min(1).max(2048)).max(20)}).strict();
export const scormExportSchema=z.object({origin:z.string().min(1).max(2048),mastery:z.number().int().min(0).max(100).default(70)}).strict();
export const scormLaunchSchema=z.object({origin:z.string().min(1).max(2048),nonce:uuidSchema}).strict();
async function settings(tx:Transaction,actor:TenantIdentity){return (await tx.query<{origins:string[];revision:number}>('SELECT origins,revision FROM scorm_settings WHERE tenant_id=$1',[actor.tenantId])).rows[0]??{origins:[],revision:1};}
export async function scormSettings(tx:Transaction,actor:TenantIdentity){requireRole(actor,['administrator','instructor']);return settings(tx,actor);}
export async function saveScormSettings(tx:Transaction,actor:TenantIdentity,config:PlatformConfig,request:IncomingMessage,input:unknown){
  requireRole(actor,['administrator']);const body=parse(scormSettingsSchema,input),origins=body.origins.map(value=>{const url=endpoint(config,value);if(url.href!==url.origin+'/')throw new ApiError(400,'scorm_origin','Enter an LMS origin without a path, credentials or query.');return url.origin;});
  if(new Set(origins).size!==origins.length)throw new ApiError(400,'scorm_origin','List each LMS origin once.');
  await tx.query('INSERT INTO scorm_settings(tenant_id) VALUES($1) ON CONFLICT DO NOTHING',[actor.tenantId]);
  const result=await tx.query('UPDATE scorm_settings SET origins=$2,revision=revision+1 WHERE tenant_id=$1 AND revision=$3 RETURNING origins,revision',[actor.tenantId,JSON.stringify(origins),expectedRevision(request)]);
  if(!result.rowCount)throw new ApiError(409,'revision_conflict','The SCORM settings changed. Refresh before saving.');await audit(tx,actor,'scorm.settings_changed',actor.tenantId,{origins:origins.length});return result.rows[0];
}
async function allowedOrigin(tx:Transaction,actor:TenantIdentity,origin:string){
  if(!(await settings(tx,actor)).origins.includes(origin))throw new ApiError(403,'scorm_origin_refused','A school administrator must approve this LMS origin before SCORM grades can be returned.');
}
async function packageAccess(tx:Transaction,actor:TenantIdentity,id:string,manage=false){
  const pack=assertFound((await tx.query<PackageRow>('SELECT * FROM scorm_packages WHERE tenant_id=$1 AND id=$2',[actor.tenantId,id])).rows[0]);
  const assignment=await assignmentAccess(tx,actor,pack.assignment_id,manage);return {pack,assignment};
}
export async function exportScorm(tx:Transaction,actor:TenantIdentity,config:PlatformConfig,request:IncomingMessage,id:string,input:unknown){
  const assignment=await assignmentAccess(tx,actor,id,true),body=parse(scormExportSchema,input);await allowedOrigin(tx,actor,body.origin);
  if(assignment.archived||assignment.class_archived)throw new ApiError(409,'assignment_archived','Restore this assignment and class before exporting a package.');
  return idempotent(tx,actor,request,'scorm.export.'+id,body,201,async()=>{
    await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['scorm-packages:'+id]);
    const count=Number((await tx.query<{count:string}>('SELECT count(*) FROM scorm_packages WHERE tenant_id=$1 AND assignment_id=$2 AND enabled',[actor.tenantId,id])).rows[0]!.count);
    if(count>=50)throw new ApiError(409,'scorm_package_limit','Disable an unused SCORM package before exporting another. This assignment has 50 enabled packages.');
    const packageId=randomUUID();await tx.query('INSERT INTO scorm_packages(tenant_id,id,assignment_id,lab_revision_id,lms_origin,mastery,created_by) VALUES($1,$2,$3,$4,$5,$6,$7)',[actor.tenantId,packageId,id,assignment.lab_revision_id,body.origin,body.mastery,actor.userId]);
    const zip=await scormPackage({packageId,school:actor.tenantId,origin:config.publicOrigin,lmsOrigin:body.origin,title:assignment.title,mastery:body.mastery});
    await audit(tx,actor,'scorm.exported',packageId,{assignmentId:id});return {id:packageId,filename:'netforge-scorm-'+packageId+'.zip',zip:Buffer.from(zip).toString('base64')};
  });
}
export async function listScormPackages(tx:Transaction,actor:TenantIdentity,id:string,limit:number,after?:string){
  const assignment=await assignmentAccess(tx,actor,id,true),rows=(await tx.query<PackageRow>('SELECT id,assignment_id,lab_revision_id,lms_origin,mastery,enabled,revision,created_at FROM scorm_packages WHERE tenant_id=$1 AND assignment_id=$2 AND ($3::uuid IS NULL OR id>$3) ORDER BY id LIMIT $4',[actor.tenantId,id,after??null,limit+1])).rows;
  const items=rows.slice(0,limit).map(row=>({...row,outdated:row.lab_revision_id!==assignment.lab_revision_id}));return {items,next:rows.length>limit?items.at(-1)!.id:null};
}
export async function downloadScorm(tx:Transaction,actor:TenantIdentity,config:PlatformConfig,id:string){
  const {pack,assignment}=await packageAccess(tx,actor,id,true);
  const zip=await scormPackage({packageId:pack.id,school:actor.tenantId,origin:config.publicOrigin,lmsOrigin:pack.lms_origin,title:assignment.title,mastery:pack.mastery});
  await audit(tx,actor,'scorm.downloaded',id);return {id,filename:'netforge-scorm-'+id+'.zip',zip:Buffer.from(zip).toString('base64')};
}
export async function changeScormPackage(tx:Transaction,actor:TenantIdentity,request:IncomingMessage,id:string,enabled:boolean){
  const {pack,assignment}=await packageAccess(tx,actor,id,true);
  if(enabled&&pack.lab_revision_id!==assignment.lab_revision_id)throw new ApiError(409,'scorm_revision_changed','Export a new package for this assignment revision.');
  if(enabled&&!pack.enabled){
    await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['scorm-packages:'+pack.assignment_id]);
    if(Number((await tx.query<{count:string}>('SELECT count(*) FROM scorm_packages WHERE tenant_id=$1 AND assignment_id=$2 AND enabled',[actor.tenantId,pack.assignment_id])).rows[0]!.count)>=50)throw new ApiError(409,'scorm_package_limit','Disable an unused package before enabling another.');
  }
  const row=await tx.query('UPDATE scorm_packages SET enabled=$3,revision=revision+1 WHERE tenant_id=$1 AND id=$2 AND revision=$4 RETURNING id,enabled,revision',[actor.tenantId,id,enabled,expectedRevision(request)]);
  if(!row.rowCount)throw new ApiError(409,'revision_conflict','This package changed. Refresh before saving.');await audit(tx,actor,'scorm.package_changed',id,{enabled});return row.rows[0];
}
export async function launchScorm(tx:Transaction,actor:TenantIdentity,id:string,input:unknown){
  const body=parse(scormLaunchSchema,input),{pack,assignment}=await packageAccess(tx,actor,id);await allowedOrigin(tx,actor,body.origin);
  if(body.origin!==pack.lms_origin)throw new ApiError(403,'scorm_origin_refused','This package belongs to a different LMS origin.');
  if(!pack.enabled||assignment.archived||assignment.class_archived)throw new ApiError(410,'scorm_disabled','This SCORM package or assignment is no longer active.');
  if(assignment.lab_revision_id!==pack.lab_revision_id)throw new ApiError(409,'scorm_revision_changed','The assignment changed. Ask the instructor to export an updated SCORM package.');
  const hash=createHash('sha256').update(body.nonce).digest('hex');
  await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['scorm-user:'+actor.tenantId+':'+actor.userId]);
  await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['scorm-launch:'+id+':'+hash]);
  let launch=(await tx.query<{id:string;user_id:string;expires_at:Date}>('SELECT id,user_id,expires_at FROM scorm_launches WHERE tenant_id=$1 AND package_id=$2 AND nonce_hash=$3',[actor.tenantId,id,hash])).rows[0];
  if(launch&&(launch.user_id!==actor.userId||launch.expires_at.getTime()<=Date.now()))throw new ApiError(409,'scorm_launch_used','Restart the LMS activity before connecting another school account or resuming an expired session.');
  if(!launch){
    await tx.query("DELETE FROM scorm_launches WHERE tenant_id=$1 AND user_id=$2 AND expires_at<now()-interval '30 days'",[actor.tenantId,actor.userId]);
    if(Number((await tx.query<{count:string}>('SELECT count(*) FROM scorm_launches WHERE tenant_id=$1 AND user_id=$2 AND expires_at>now()',[actor.tenantId,actor.userId])).rows[0]!.count)>=100)throw new ApiError(429,'scorm_launch_limit','This account has 100 active LMS sessions. Resume an existing activity or wait for an older session to expire.');
    launch=(await tx.query<{id:string;user_id:string;expires_at:Date}>("INSERT INTO scorm_launches(tenant_id,id,package_id,user_id,nonce_hash,expires_at) VALUES($1,$2,$3,$4,$5,now()+interval '12 hours') RETURNING id,user_id,expires_at",[actor.tenantId,randomUUID(),id,actor.userId,hash])).rows[0]!;
    await audit(tx,actor,'scorm.launched',id);
  }
  return {id:launch.id,origin:pack.lms_origin,classId:assignment.class_id,assignmentId:assignment.id,title:assignment.title};
}
export async function scormScore(tx:Transaction,actor:TenantIdentity,config:PlatformConfig,id:string){
  const launch=assertFound((await tx.query<{package_id:string;expires_at:Date}>('SELECT package_id,expires_at FROM scorm_launches WHERE tenant_id=$1 AND id=$2 AND user_id=$3',[actor.tenantId,id,actor.userId])).rows[0]);
  if(launch.expires_at.getTime()<=Date.now())throw new ApiError(410,'scorm_launch_expired','Restart the LMS activity to reconnect this school account.');
  const {pack,assignment}=await packageAccess(tx,actor,launch.package_id);await allowedOrigin(tx,actor,pack.lms_origin);
  if(!pack.enabled||assignment.archived||assignment.class_archived)throw new ApiError(410,'scorm_disabled','This SCORM package or assignment is no longer active.');
  if(assignment.lab_revision_id!==pack.lab_revision_id)throw new ApiError(409,'scorm_revision_changed','Ask the instructor to export an updated SCORM package.');
  if(!gradesReleased(assignment.policy))return {state:'withheld',origin:pack.lms_origin};
  const {selected}=await selectedAttempts(tx,actor,config,assignment,actor.userId);
  if(selected?.score?.percent==null||selected.score.needsReview)return {state:'pending',origin:pack.lms_origin};
  return {state:'graded',origin:pack.lms_origin,score:selected.score.percent,passed:selected.score.percent>=pack.mastery};
}
