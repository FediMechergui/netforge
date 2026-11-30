import { createHash,randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { z } from 'zod';
import { audit,type Transaction,type TenantIdentity } from './db.ts';
import { classAccess,type ClassRow } from './classes.ts';
import { ApiError,assertFound } from './errors.ts';
import { idempotent,parse,uuidSchema } from './http.ts';
import { csvCell,csvImportedCell,parseCsv } from './csv.ts';

interface IncomingMember {userId:string;externalId:string|null;role:'student'|'instructor'}
interface Enrollment {user_id:string;display_name:string;external_id:string|null;role:string;state:string;revision:number}
interface SchoolMember {user_id:string;role:string;state:string;revision:number;user_state:string;display_name:string}
interface Change {userId:string;name:string;role:string;externalId:string|null;action:'add'|'restore'|'update'|'keep'|'remove'|'preserve';blocked?:string}
export const csvRosterSchema=z.object({csv:z.string().max(1024*1024)}).strict();
export const applyCsvRosterSchema=z.object({previewId:uuidSchema,removeMissing:z.boolean().default(false)}).strict();

function membersOf(csv:string):IncomingMember[]{
  const rows=parseCsv(csv),header=rows.shift();
  if(!header||header.length!==4||header.join(',')!=='user_id,external_id,role,display_name')throw new ApiError(400,'csv_header','Use the headers user_id,external_id,role,display_name in that order. Download the class roster as a template.');
  const users=new Set<string>(),external=new Set<string>();
  return rows.map((row,index)=>{
    if(row.length!==4)throw new ApiError(400,'csv_columns',`CSV member ${index+1} must have four fields.`);
    const userId=parse(uuidSchema,row[0]!.trim()),externalId=csvImportedCell(row[1]!)||null,role=parse(z.enum(['student','instructor']),row[2]!.trim());
    if(users.has(userId)||externalId&&external.has(externalId))throw new ApiError(400,'csv_duplicate','A school account or external identifier appears more than once in the CSV.');
    if(externalId&&(externalId.length>512||/[\x00-\x1f\x7f]/.test(externalId)))throw new ApiError(400,'csv_external_id','External identifiers must have at most 512 characters and no control characters.');
    users.add(userId);if(externalId)external.add(externalId);return {userId,externalId,role};
  });
}
async function snapshot(tx:Transaction,actor:TenantIdentity,classroom:ClassRow,members:IncomingMember[],lock=false){
  const enrolled=(await tx.query<Enrollment>(`SELECT e.user_id,u.display_name,e.external_id,e.role,e.state,e.revision FROM enrollments e JOIN users u ON u.id=e.user_id WHERE e.tenant_id=$1 AND e.class_id=$2 ORDER BY e.user_id LIMIT 1001${lock?' FOR UPDATE OF e':''}`,[actor.tenantId,classroom.id])).rows;
  if(enrolled.length>1000)throw new ApiError(409,'csv_roster_limit','CSV reconciliation supports classes of at most 1,000 members. Split this class before importing.');
  if(new Set([...enrolled.map(member=>member.user_id),...members.map(member=>member.userId)]).size>1000)throw new ApiError(409,'csv_roster_limit','This import would exceed 1,000 class members, including existing enrollments. Split the class first.');
  const people=(await tx.query<SchoolMember>(`SELECT m.user_id,m.role,m.state,m.revision,u.state AS user_state,u.display_name FROM memberships m JOIN users u ON u.id=m.user_id WHERE m.tenant_id=$1 AND m.user_id=ANY($2::uuid[]) ORDER BY m.user_id${lock?' FOR SHARE OF m,u':''}`,[actor.tenantId,[...new Set([...members.map(member=>member.userId),...enrolled.map(member=>member.user_id)])]])).rows;
  const hash=createHash('sha256').update(JSON.stringify({classId:classroom.id,owner:classroom.owner_id,revision:classroom.revision,archived:classroom.archived,enrolled,people})).digest('hex');
  return {enrolled,people,hash};
}
function changesFor(classroom:ClassRow,members:IncomingMember[],current:Awaited<ReturnType<typeof snapshot>>):Change[]{
  const changes:Change[]=[],included=new Set(members.map(member=>member.userId));
  for(const member of members){
    const person=current.people.find(person=>person.user_id===member.userId),before=current.enrolled.find(person=>person.user_id===member.userId);
    const externalId=member.externalId??before?.external_id??null;
    const blocked=!person||person.state!=='active'||person.user_state!=='active'?'This account needs an active membership in this school.':
      member.role==='instructor'&&person.role==='student'?'A school administrator must first approve the instructor role.':
      member.userId===classroom.owner_id&&member.role!=='instructor'?'The class owner must remain an instructor.':
      before?.external_id&&member.externalId&&before.external_id!==member.externalId?'An existing external identity cannot be reassigned through CSV.':
      !before?.external_id&&member.externalId?.startsWith('lti:')?'Link LMS identities through the LMS connection.':
      externalId&&current.enrolled.some(row=>row.external_id===externalId&&row.user_id!==member.userId)?'This external identifier already belongs to another class member.':undefined;
    changes.push({userId:member.userId,name:person?.display_name??member.userId,role:member.role,externalId,action:!before?'add':before.state!=='active'?'restore':before.role!==member.role||before.external_id!==externalId?'update':'keep',...(blocked?{blocked}:{})});
  }
  for(const member of current.enrolled)if(member.state==='active'&&!included.has(member.user_id))changes.push({userId:member.user_id,name:member.display_name,role:member.role,externalId:member.external_id,action:member.user_id===classroom.owner_id||member.external_id?.startsWith('lti:')?'preserve':'remove'});
  return changes;
}
export async function exportCsvRoster(tx:Transaction,actor:TenantIdentity,classId:string){
  const classroom=await classAccess(tx,actor,classId,true),current=await snapshot(tx,actor,classroom,[]);
  const lines=['user_id,external_id,role,display_name',...current.enrolled.filter(member=>member.state==='active').map(member=>[member.user_id,member.external_id??'',member.role,member.display_name].map(csvCell).join(','))];
  await audit(tx,actor,'roster.exported',classId,{count:lines.length-1});return {csv:'\uFEFF'+lines.join('\r\n')+'\r\n'};
}
export async function previewCsvRoster(tx:Transaction,actor:TenantIdentity,classId:string,input:unknown){
  const classroom=await classAccess(tx,actor,classId,true);if(classroom.archived)throw new ApiError(409,'class_archived','Restore this class before importing its roster.');
  const members=membersOf(parse(csvRosterSchema,input).csv),current=await snapshot(tx,actor,classroom,members),changes=changesFor(classroom,members,current);
  await tx.query('DELETE FROM roster_import_previews WHERE tenant_id=$1 AND expires_at<now()',[actor.tenantId]);
  await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['roster-preview:'+classId]);
  const existing=(await tx.query<{count:string}>('SELECT count(*) FROM roster_import_previews WHERE tenant_id=$1 AND class_id=$2 AND applied_at IS NULL',[actor.tenantId,classId])).rows[0]!;
  if(Number(existing.count)>=20)throw new ApiError(429,'csv_preview_limit','This class has twenty pending previews. Apply a reviewed preview or wait for previews to expire.');
  const id=randomUUID();await tx.query("INSERT INTO roster_import_previews(tenant_id,id,class_id,created_by,snapshot_hash,members,expires_at) VALUES($1,$2,$3,$4,$5,$6,now()+interval '10 minutes')",[actor.tenantId,id,classId,actor.userId,current.hash,JSON.stringify(members)]);
  await audit(tx,actor,'roster.previewed',classId,{count:members.length});return {id,changes,blocked:changes.some(change=>change.blocked),expiresAt:new Date(Date.now()+600000).toISOString()};
}
export async function applyCsvRoster(tx:Transaction,actor:TenantIdentity,request:IncomingMessage,classId:string,input:unknown){
  await classAccess(tx,actor,classId,true);const body=parse(applyCsvRosterSchema,input);
  return idempotent(tx,actor,request,'roster.import.'+classId,body,200,async()=>{
    await tx.query('SELECT id FROM classes WHERE tenant_id=$1 AND id=$2 FOR UPDATE',[actor.tenantId,classId]);
    const classroom=await classAccess(tx,actor,classId,true);if(classroom.archived)throw new ApiError(409,'class_archived','Restore this class before importing its roster.');
    const preview=assertFound((await tx.query<{members:IncomingMember[];snapshot_hash:string;expires_at:Date;applied_at:Date|null}>('SELECT members,snapshot_hash,expires_at,applied_at FROM roster_import_previews WHERE tenant_id=$1 AND id=$2 AND class_id=$3 AND created_by=$4 FOR UPDATE',[actor.tenantId,body.previewId,classId,actor.userId])).rows[0]);
    if(preview.applied_at||preview.expires_at.getTime()<=Date.now())throw new ApiError(410,'csv_preview_expired','Preview this roster again before applying it.');
    const current=await snapshot(tx,actor,classroom,preview.members,true);if(current.hash!==preview.snapshot_hash)throw new ApiError(409,'csv_roster_changed','The class, school memberships or roster changed. Review a fresh preview.');
    const changes=changesFor(classroom,preview.members,current);if(changes.some(change=>change.blocked))throw new ApiError(409,'csv_roster_blocked','Resolve the blocked accounts in the roster preview before applying it.');
    let saved=0,removed=0;
    for(const change of changes){
      if(['add','restore','update'].includes(change.action)){
        await tx.query("INSERT INTO enrollments(tenant_id,class_id,user_id,role,external_id) VALUES($1,$2,$3,$4,$5) ON CONFLICT(tenant_id,class_id,user_id) DO UPDATE SET role=excluded.role,state='active',external_id=excluded.external_id,revision=enrollments.revision+1",[actor.tenantId,classId,change.userId,change.role,change.externalId]);saved++;
      }else if(change.action==='remove'&&body.removeMissing){await tx.query("UPDATE enrollments SET state='removed',revision=revision+1 WHERE tenant_id=$1 AND class_id=$2 AND user_id=$3",[actor.tenantId,classId,change.userId]);removed++;}
    }
    await tx.query('UPDATE roster_import_previews SET applied_at=now() WHERE tenant_id=$1 AND id=$2',[actor.tenantId,body.previewId]);await audit(tx,actor,'roster.imported',classId,{saved,removed});return {saved,removed};
  });
}
