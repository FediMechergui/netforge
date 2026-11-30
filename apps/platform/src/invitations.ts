import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type pg from 'pg';
import { z } from 'zod';
import { audit,withUser,type Identity,type Role,type TenantIdentity,type Transaction } from './db.ts';
import { classAccess } from './classes.ts';
import { ApiError,assertFound } from './errors.ts';
import { idempotent,parse } from './http.ts';
import { newToken,sessionHash } from './sessions.ts';

export const invitationSchema=z.object({role:z.enum(['student','instructor']).default('student'),maxUses:z.number().int().min(1).max(500).default(1),validDays:z.number().int().min(1).max(30).default(7)}).strict();
export const acceptInvitationSchema=z.object({token:z.string().regex(/^[A-Za-z0-9_-]{43}$/)}).strict();

export async function createInvitation(tx:Transaction,actor:TenantIdentity,request:IncomingMessage,classId:string,input:unknown){
  const classroom=await classAccess(tx,actor,classId,true),body=parse(invitationSchema,input);
  if(classroom.archived)throw new ApiError(409,'class_archived','Restore this class before inviting members.');
  if(body.role==='instructor'&&actor.role!=='administrator')throw new ApiError(403,'administrator_required','An administrator creates invitations that grant an instructor membership.');
  return idempotent(tx,actor,request,`classes.${classId}.invite`,body,201,async()=>{
    const id=randomUUID(),token=newToken();
    const result=await tx.query<{expires_at:Date}>(`INSERT INTO invitations(tenant_id,id,class_id,token_hash,created_by,role,expires_at,max_uses)
      VALUES($1,$2,$3,$4,$5,$6,now()+($7 * interval '1 day'),$8) RETURNING expires_at`,[actor.tenantId,id,classId,sessionHash(token),actor.userId,body.role,body.validDays,body.maxUses]);
    await audit(tx,actor,'invitation.created',classId,{invitationId:id,role:body.role,maxUses:body.maxUses});
    return {id,token,role:body.role,maxUses:body.maxUses,expiresAt:result.rows[0]!.expires_at.toISOString()};
  });
}

export async function listInvitations(tx:Transaction,actor:TenantIdentity,classId:string,limit=30,after?:string){
  await classAccess(tx,actor,classId,true);
  const result=await tx.query<{id:string}>('SELECT id,role,expires_at,max_uses,uses,revoked_at FROM invitations WHERE tenant_id=$1 AND class_id=$2 AND ($3::uuid IS NULL OR id>$3) ORDER BY id LIMIT $4',[actor.tenantId,classId,after??null,limit+1]);
  const items=result.rows.slice(0,limit);return {items,next:result.rows.length>limit?items.at(-1)!.id:null};
}

export async function revokeInvitation(tx:Transaction,actor:TenantIdentity,classId:string,id:string):Promise<void>{
  await classAccess(tx,actor,classId,true);
  const result=await tx.query('UPDATE invitations SET revoked_at=coalesce(revoked_at,now()) WHERE tenant_id=$1 AND class_id=$2 AND id=$3 RETURNING id',[actor.tenantId,classId,id]);
  assertFound(result.rows[0]);await audit(tx,actor,'invitation.revoked',classId,{invitationId:id});
}

interface InvitationRow {tenant_id:string;id:string;class_id:string;role:'student'|'instructor';expires_at:Date;max_uses:number;uses:number;revoked_at:Date|null;created_by:string;class_name:string;school_name:string;archived:boolean;creator_role:Role;creator_state:string;creator_access:boolean;settings:{requireMfa?:boolean}}

async function invitationTransaction<T>(pool:pg.Pool,identity:Identity,token:string,action:(tx:Transaction,row:InvitationRow)=>Promise<T>):Promise<T>{
  parse(acceptInvitationSchema,{token});
  return withUser(pool,identity.userId,async tx=>{
    const session=await tx.query(`SELECT 1 FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=$1 AND s.user_id=$2
      AND s.revoked_at IS NULL AND s.expires_at>now() AND u.state='active' AND s.auth_version=u.auth_version`,[identity.sessionHash,identity.userId]);
    if(!session.rowCount)throw new ApiError(401,'session_expired','Your session expired. Sign in again.');
    const locator=await tx.query<{tenant_id:string;id:string}>('SELECT tenant_id,id FROM invitation_by_hash($1)',[sessionHash(token)]);
    const found=assertFound(locator.rows[0]);
    // Only the verified capability chooses this context. No tenant ID supplied by the caller is trusted.
    await tx.query("SELECT set_config('netforge.tenant_id',$1,true)",[found.tenant_id]);
    const result=await tx.query<InvitationRow>(`SELECT i.*,c.name AS class_name,c.archived,t.name AS school_name,t.settings,m.role AS creator_role,m.state AS creator_state,
      (m.role='administrator' OR c.owner_id=i.created_by OR EXISTS(SELECT 1 FROM enrollments e WHERE e.tenant_id=i.tenant_id AND e.class_id=i.class_id AND e.user_id=i.created_by AND e.state='active' AND e.role='instructor')) AS creator_access
      FROM invitations i JOIN classes c ON c.tenant_id=i.tenant_id AND c.id=i.class_id JOIN tenants t ON t.id=i.tenant_id
      JOIN memberships m ON m.tenant_id=i.tenant_id AND m.user_id=i.created_by WHERE i.tenant_id=$1 AND i.id=$2 FOR UPDATE OF i`,[found.tenant_id,found.id]);
    return action(tx,assertFound(result.rows[0]));
  });
}

function checkUsable(row:InvitationRow):void{
  if(row.revoked_at||row.expires_at.getTime()<=Date.now()||row.uses>=row.max_uses||row.archived||!row.creator_access||row.creator_state!=='active'||row.creator_role==='student'||(row.role==='instructor'&&row.creator_role!=='administrator')){
    throw new ApiError(410,'invitation_unavailable','This invitation is no longer available. Ask the class instructor for a new one.');
  }
}

export async function previewInvitation(pool:pg.Pool,identity:Identity,token:string){
  return invitationTransaction(pool,identity,token,async(_tx,row)=>{
    checkUsable(row);return {school:row.school_name,className:row.class_name,role:row.role,expiresAt:row.expires_at.toISOString()};
  });
}

export async function acceptInvitation(pool:pg.Pool,identity:Identity,input:unknown){
  const {token}=parse(acceptInvitationSchema,input);
  return invitationTransaction(pool,identity,token,async(tx,row)=>{
    const membership=await tx.query<{role:Role;state:string}>('SELECT role,state FROM memberships WHERE tenant_id=$1 AND user_id=$2',[row.tenant_id,identity.userId]);
    if(membership.rows[0]?.state==='removed')throw new ApiError(403,'membership_removed','A school administrator must restore your membership before you can join.');
    const accepted=await tx.query('SELECT 1 FROM invitation_acceptances WHERE tenant_id=$1 AND invitation_id=$2 AND user_id=$3',[row.tenant_id,row.id,identity.userId]);
    if(accepted.rowCount){
      const active=await tx.query("SELECT 1 FROM enrollments WHERE tenant_id=$1 AND class_id=$2 AND user_id=$3 AND state='active'",[row.tenant_id,row.class_id,identity.userId]);
      if(!active.rowCount)throw new ApiError(409,'invitation_already_used','This invitation was used before your enrollment was removed. Ask for a new invitation.');
      return {tenantId:row.tenant_id,classId:row.class_id};
    }
    checkUsable(row);
    if(row.role==='instructor'&&row.settings.requireMfa&&!identity.mfa)throw new ApiError(403,'mfa_required','Sign in with multi-factor authentication before joining as an instructor.');
    const role:Role=row.role==='instructor'&&membership.rows[0]?.role==='administrator'?'administrator':row.role==='instructor'?'instructor':membership.rows[0]?.role??'student';
    await tx.query(`INSERT INTO memberships(tenant_id,user_id,role) VALUES($1,$2,$3)
      ON CONFLICT(tenant_id,user_id) DO UPDATE SET role=excluded.role,revision=memberships.revision+1`,[row.tenant_id,identity.userId,role]);
    await tx.query(`INSERT INTO enrollments(tenant_id,class_id,user_id,role) VALUES($1,$2,$3,$4)
      ON CONFLICT(tenant_id,class_id,user_id) DO UPDATE SET role=excluded.role,state='active',revision=enrollments.revision+1`,[row.tenant_id,row.class_id,identity.userId,row.role]);
    await tx.query('INSERT INTO invitation_acceptances(tenant_id,invitation_id,user_id) VALUES($1,$2,$3)',[row.tenant_id,row.id,identity.userId]);
    await tx.query('UPDATE invitations SET uses=uses+1 WHERE tenant_id=$1 AND id=$2',[row.tenant_id,row.id]);
    await audit(tx,{...identity,tenantId:row.tenant_id,role},'invitation.accepted',row.class_id,{invitationId:row.id});
    return {tenantId:row.tenant_id,classId:row.class_id};
  });
}
