import {z} from 'zod';
import type {IncomingMessage} from 'node:http';
import {audit,requireRole,type Transaction,type TenantIdentity} from '../db.ts';
import {expectedRevision,parse} from '../http.ts';
import {ApiError} from '../errors.ts';

export const analyticsKinds=['command','hint','active-time','workspace-opened','outcome'] as const;
export type AnalyticsKind=typeof analyticsKinds[number];
export const schoolSettingsSchema=z.object({
  analytics:z.boolean(),analyticsEvents:z.array(z.enum(analyticsKinds)).max(5).refine(v=>new Set(v).size===v.length,'Choose each event type once.'),
  retentionDays:z.number().int().min(1).max(3650),assessmentRetentionDays:z.number().int().min(1).max(3650),auditRetentionDays:z.number().int().min(1).max(3650),
  assessmentRetentionHold:z.boolean().default(false),retentionHoldReason:z.string().trim().max(500).default(''),
  requireMfa:z.boolean(),storageQuotaBytes:z.number().int().min(104857600).max(1099511627776),
}).strict().refine(value=>!value.assessmentRetentionHold||value.retentionHoldReason.length>0,'Give a reason for retaining assessment records.');
export type SchoolSettings=z.infer<typeof schoolSettingsSchema>;
export function normalizedSettings(raw:Record<string,unknown>):SchoolSettings{
  const days=(value:unknown,fallback=365)=>typeof value==='number'&&Number.isInteger(value)&&value>=1&&value<=3650?value:fallback;
  return {analytics:raw.analytics===true,analyticsEvents:Array.isArray(raw.analyticsEvents)?analyticsKinds.filter(kind=>(raw.analyticsEvents as unknown[]).includes(kind)):[...analyticsKinds],
    retentionDays:days(raw.retentionDays),assessmentRetentionDays:days(raw.assessmentRetentionDays),auditRetentionDays:days(raw.auditRetentionDays),requireMfa:raw.requireMfa===true,
    assessmentRetentionHold:raw.assessmentRetentionHold===true,retentionHoldReason:typeof raw.retentionHoldReason==='string'?raw.retentionHoldReason.slice(0,500):'',
    storageQuotaBytes:typeof raw.storageQuotaBytes==='number'&&Number.isSafeInteger(raw.storageQuotaBytes)&&raw.storageQuotaBytes>=104857600&&raw.storageQuotaBytes<=1099511627776?raw.storageQuotaBytes:10737418240};
}
export async function schoolSettings(tx:Transaction,actor:TenantIdentity,lock=false){
  const row=(await tx.query<{settings:Record<string,unknown>;settings_revision:number}>('SELECT settings,settings_revision FROM tenants WHERE id=$1'+(lock?' FOR SHARE':''),[actor.tenantId])).rows[0];
  if(!row)throw new ApiError(404,'not_found','The school is unavailable.');
  return {...normalizedSettings(row.settings),revision:row.settings_revision};
}
export async function updateSchoolSettings(tx:Transaction,actor:TenantIdentity,request:IncomingMessage,input:unknown){
  requireRole(actor,['administrator']);const body=parse(schoolSettingsSchema,input),revision=expectedRevision(request);
  if(body.requireMfa&&!actor.mfa)throw new ApiError(409,'verify_mfa_first','Verify your own multi-factor sign-in before requiring it for school staff.');
  const row=await tx.query('UPDATE tenants SET settings=settings||$3::jsonb,settings_revision=settings_revision+1 WHERE id=$1 AND settings_revision=$2 RETURNING id',[actor.tenantId,revision,JSON.stringify(body)]);
  if(!row.rowCount)throw new ApiError(409,'revision_conflict','School settings changed. Refresh before saving.');
  await audit(tx,actor,'school.settings_updated',actor.tenantId,{analytics:body.analytics,retentionDays:body.retentionDays,assessmentRetentionDays:body.assessmentRetentionDays,auditRetentionDays:body.auditRetentionDays,assessmentRetentionHold:body.assessmentRetentionHold,retentionHoldReason:body.retentionHoldReason,requireMfa:body.requireMfa});return schoolSettings(tx,actor);
}
export async function preference(tx:Transaction,actor:TenantIdentity){
  const row=(await tx.query<{enabled:boolean;revision:number}>('SELECT enabled,revision FROM learning_preferences WHERE tenant_id=$1 AND user_id=$2',[actor.tenantId,actor.userId])).rows[0];
  const school=await schoolSettings(tx,actor);
  return {...(row??{enabled:true,revision:1}),schoolEnabled:school.analytics,events:school.analyticsEvents,retentionDays:school.retentionDays};
}
export async function updatePreference(tx:Transaction,actor:TenantIdentity,request:IncomingMessage,input:unknown){
  const body=parse(z.object({enabled:z.boolean()}).strict(),input),revision=expectedRevision(request);
  await tx.query('INSERT INTO learning_preferences(tenant_id,user_id) VALUES($1,$2) ON CONFLICT DO NOTHING',[actor.tenantId,actor.userId]);
  const changed=await tx.query('UPDATE learning_preferences SET enabled=$3,revision=revision+1,updated_at=now() WHERE tenant_id=$1 AND user_id=$2 AND revision=$4 RETURNING revision',[actor.tenantId,actor.userId,body.enabled,revision]);
  if(!changed.rowCount)throw new ApiError(409,'revision_conflict','Your learning-data preference changed. Refresh before saving.');
  if(!body.enabled)await tx.query('DELETE FROM learning_clocks WHERE tenant_id=$1 AND subject_id IN (SELECT id FROM learning_subjects WHERE tenant_id=$1 AND user_id=$2)',[actor.tenantId,actor.userId]);
  await audit(tx,actor,'learning.preference_updated',actor.userId,{enabled:body.enabled});return preference(tx,actor);
}
