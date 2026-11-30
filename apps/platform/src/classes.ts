import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { z } from 'zod';
import { audit, requireRole, type TenantIdentity, type Transaction } from './db.ts';
import { ApiError, assertFound } from './errors.ts';
import { expectedRevision, idempotent, parse, uuidSchema } from './http.ts';

export const classSchema=z.object({name:z.string().trim().min(1).max(160),description:z.string().max(4000).default('')}).strict();
export const classUpdateSchema=classSchema.extend({archived:z.boolean()}).strict();
export const enrollmentSchema=z.object({userId:uuidSchema,role:z.enum(['student','instructor']).default('student')}).strict();
export interface ClassRow {id:string;name:string;description:string;owner_id:string;archived:boolean;revision:number;can_manage:boolean}

/** Ownership is checked on every request, in addition to the database's tenant boundary. */
export async function classAccess(tx:Transaction,actor:TenantIdentity,id:string,manage=false):Promise<ClassRow> {
  const result=await tx.query<ClassRow & {enrollment_role:string|null}>(
    `SELECT c.id,c.name,c.description,c.owner_id,c.archived,c.revision,e.role AS enrollment_role
     FROM classes c LEFT JOIN enrollments e ON e.tenant_id=c.tenant_id AND e.class_id=c.id AND e.user_id=$3 AND e.state='active'
     WHERE c.tenant_id=$1 AND c.id=$2`,[actor.tenantId,id,actor.userId]);
  const row=assertFound(result.rows[0]);
  const teacher=actor.role!=='student' && (actor.role==='administrator' || row.owner_id===actor.userId || row.enrollment_role==='instructor');
  if(!teacher && (manage || row.enrollment_role!=='student'))throw new ApiError(404,'not_found','This class is unavailable.');
  const {enrollment_role:_,...view}=row;
  return {...view,can_manage:teacher};
}

export async function listClasses(tx:Transaction,actor:TenantIdentity,limit:number,after?:string):Promise<{items:ClassRow[];next:string|null}> {
  const result=await tx.query<ClassRow>(
    `SELECT c.id,c.name,c.description,c.owner_id,c.archived,c.revision,
       ($3='administrator' OR ($3='instructor' AND (c.owner_id=$4 OR EXISTS
         (SELECT 1 FROM enrollments e WHERE e.tenant_id=c.tenant_id AND e.class_id=c.id AND e.user_id=$4 AND e.role='instructor' AND e.state='active')))) AS can_manage FROM classes c
     WHERE c.tenant_id=$1 AND ($2::uuid IS NULL OR c.id>$2) AND
       ($3='administrator' OR (c.owner_id=$4 AND $3='instructor') OR EXISTS
        (SELECT 1 FROM enrollments e WHERE e.tenant_id=c.tenant_id AND e.class_id=c.id AND e.user_id=$4 AND e.state='active'))
     ORDER BY c.id LIMIT $5`,[actor.tenantId,after??null,actor.role,actor.userId,limit+1]);
  const items=result.rows.slice(0,limit);
  return {items,next:result.rows.length>limit?items.at(-1)!.id:null};
}

export async function createClass(tx:Transaction,actor:TenantIdentity,request:IncomingMessage,input:unknown):Promise<ClassRow> {
  requireRole(actor,['instructor','administrator']);
  const body=parse(classSchema,input);
  return idempotent(tx,actor,request,'classes.create',body,201,async()=>{
    const id=randomUUID();
    const result=await tx.query<ClassRow>(
      'INSERT INTO classes(tenant_id,id,name,description,owner_id) VALUES($1,$2,$3,$4,$5) RETURNING id,name,description,owner_id,archived,revision,true AS can_manage',
      [actor.tenantId,id,body.name,body.description,actor.userId]);
    await tx.query("INSERT INTO enrollments(tenant_id,class_id,user_id,role) VALUES($1,$2,$3,'instructor')",[actor.tenantId,id,actor.userId]);
    await audit(tx,actor,'class.created',id);
    return result.rows[0]!;
  });
}

export async function updateClass(tx:Transaction,actor:TenantIdentity,request:IncomingMessage,id:string,input:unknown):Promise<ClassRow> {
  await classAccess(tx,actor,id,true);
  const body=parse(classUpdateSchema,input),revision=expectedRevision(request);
  const result=await tx.query<ClassRow>(
    `UPDATE classes SET name=$3,description=$4,archived=$5,revision=revision+1,updated_at=now()
     WHERE tenant_id=$1 AND id=$2 AND revision=$6 RETURNING id,name,description,owner_id,archived,revision,true AS can_manage`,
    [actor.tenantId,id,body.name,body.description,body.archived,revision]);
  if(!result.rows[0])throw new ApiError(409,'revision_conflict','This class changed. Refresh before saving.');
  await audit(tx,actor,body.archived?'class.archived':'class.updated',id);
  return result.rows[0];
}

export async function listRoster(tx:Transaction,actor:TenantIdentity,id:string,limit:number,after?:string):Promise<{items:unknown[];next:string|null}> {
  await classAccess(tx,actor,id,true);
  const result=await tx.query<{user_id:string}>(
    `SELECT e.user_id,u.display_name,e.role,e.state,e.external_id,e.revision FROM enrollments e JOIN users u ON u.id=e.user_id
     WHERE e.tenant_id=$1 AND e.class_id=$2 AND ($3::uuid IS NULL OR e.user_id>$3) ORDER BY e.user_id LIMIT $4`,
    [actor.tenantId,id,after??null,limit+1]);
  const items=result.rows.slice(0,limit);
  return {items,next:result.rows.length>limit?items.at(-1)!.user_id:null};
}

export async function enroll(tx:Transaction,actor:TenantIdentity,request:IncomingMessage,id:string,input:unknown):Promise<unknown> {
  const classroom=await classAccess(tx,actor,id,true);
  if(classroom.archived)throw new ApiError(409,'class_archived','Restore this class before changing enrollment.');
  const body=parse(enrollmentSchema,input);
  return idempotent(tx,actor,request,`classes.${id}.enroll`,body,201,async()=>{
    const member=await tx.query<{role:string}>("SELECT role FROM memberships WHERE tenant_id=$1 AND user_id=$2 AND state='active'",[actor.tenantId,body.userId]);
    const role=assertFound(member.rows[0]).role;
    if(body.role==='instructor' && role==='student')throw new ApiError(409,'instructor_membership_required','A school administrator must first grant this account an instructor role.');
    const result=await tx.query(
      `INSERT INTO enrollments(tenant_id,class_id,user_id,role) VALUES($1,$2,$3,$4)
       ON CONFLICT(tenant_id,class_id,user_id) DO UPDATE SET role=excluded.role,state='active',revision=enrollments.revision+1
       RETURNING user_id,role,state,revision`,[actor.tenantId,id,body.userId,body.role]);
    await audit(tx,actor,'enrollment.saved',id,{userId:body.userId,role:body.role});
    return result.rows[0];
  });
}

export async function removeEnrollment(tx:Transaction,actor:TenantIdentity,request:IncomingMessage,id:string,userId:string):Promise<void> {
  const classroom=await classAccess(tx,actor,id,true);
  if(userId===classroom.owner_id)throw new ApiError(409,'class_owner','The class owner cannot be removed from its roster.');
  const result=await tx.query("UPDATE enrollments SET state='removed',revision=revision+1 WHERE tenant_id=$1 AND class_id=$2 AND user_id=$3 AND revision=$4 RETURNING user_id",
    [actor.tenantId,id,userId,expectedRevision(request)]);
  if(!result.rows[0])throw new ApiError(409,'revision_conflict','This enrollment changed. Refresh before removing it.');
  await audit(tx,actor,'enrollment.removed',id,{userId});
}
