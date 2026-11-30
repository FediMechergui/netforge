import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { z } from 'zod';
import { audit,requireRole,type Transaction,type TenantIdentity } from '../db.ts';
import { expectedRevision,idempotent,parse,uuidSchema } from '../http.ts';
import { ApiError,assertFound } from '../errors.ts';
import type { PlatformConfig } from '../config.ts';
import { classAccess } from '../classes.ts';
import { endpoint } from './network.ts';
import type { LtiRegistration } from './types.ts';

export const registrationSchema=z.object({name:z.string().trim().min(1).max(160),issuer:z.string().min(1).max(2048),clientId:z.string().min(1).max(255),deploymentId:z.string().min(1).max(255),authorizationUrl:z.string().max(2048),jwksUrl:z.string().max(2048),tokenUrl:z.string().max(2048),serviceOrigins:z.array(z.string().max(2048)).min(1).max(10),provisionInstructors:z.boolean().default(false),enabled:z.boolean().default(true)}).strict();
export const contextSchema=z.object({registrationId:uuidSchema,externalId:z.string().min(1).max(255),classId:uuidSchema}).strict();
export async function registrationAccess(tx:Transaction,actor:TenantIdentity,id:string):Promise<LtiRegistration>{return assertFound((await tx.query<LtiRegistration>('SELECT * FROM lti_registrations WHERE tenant_id=$1 AND id=$2',[actor.tenantId,id])).rows[0]);}
export async function saveRegistration(tx:Transaction,actor:TenantIdentity,config:PlatformConfig,request:IncomingMessage,input:unknown,id?:string){
  requireRole(actor,['administrator']);const body=parse(registrationSchema,input);
  const issuer=endpoint(config,body.issuer);if(issuer.search)throw new ApiError(400,'lti_issuer','An issuer cannot contain a query.');
  for(const value of [body.authorizationUrl,body.jwksUrl,body.tokenUrl])endpoint(config,value);
  const origins=body.serviceOrigins.map(value=>{const url=endpoint(config,value);if(url.href!==url.origin+'/')throw new ApiError(400,'lti_origin','Service origins cannot contain a path or query.');return url.origin;});
  if(new Set(origins).size!==origins.length)throw new ApiError(400,'lti_origin','List each service origin once.');
  const values=[actor.tenantId,id??randomUUID(),body.name,body.issuer,body.clientId,body.deploymentId,body.authorizationUrl,body.jwksUrl,body.tokenUrl,JSON.stringify(origins),body.provisionInstructors,body.enabled];
  if(id){
    const old=await registrationAccess(tx,actor,id);
    if(old.issuer!==body.issuer||old.client_id!==body.clientId||old.deployment_id!==body.deploymentId)throw new ApiError(409,'lti_identity_immutable','Create a separate connection for a different issuer, client or deployment. Existing identities and grades retain their original connection.');
    const row=await tx.query('UPDATE lti_registrations SET name=$3,issuer=$4,client_id=$5,deployment_id=$6,authorization_url=$7,jwks_url=$8,token_url=$9,service_origins=$10,provision_instructors=$11,enabled=$12,revision=revision+1 WHERE tenant_id=$1 AND id=$2 AND revision=$13 RETURNING *',[...values,expectedRevision(request)]);
    if(!row.rowCount)throw new ApiError(409,'revision_conflict','This LMS connection changed. Refresh before saving.');await audit(tx,actor,'lti.connection_updated',id,{enabled:body.enabled});return row.rows[0];
  }
  return idempotent(tx,actor,request,'lti.connection',body,201,async()=>{
    if(Number((await tx.query<{count:string}>('SELECT count(*) FROM lti_registrations WHERE tenant_id=$1',[actor.tenantId])).rows[0]!.count)>=20)throw new ApiError(409,'lti_connections_limit','This school has reached its limit of 20 LMS connections.');
    const row=await tx.query('INSERT INTO lti_registrations(tenant_id,id,name,issuer,client_id,deployment_id,authorization_url,jwks_url,token_url,service_origins,provision_instructors,enabled,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *',[...values,actor.userId]);
    await audit(tx,actor,'lti.connection_created',String(values[1]));return row.rows[0];
  });
}
export async function mapContext(tx:Transaction,actor:TenantIdentity,request:IncomingMessage,input:unknown){
  const body=parse(contextSchema,input);await classAccess(tx,actor,body.classId,true);const registration=await registrationAccess(tx,actor,body.registrationId);
  if(!registration.enabled)throw new ApiError(409,'lti_disabled','Enable this LMS connection first.');
  return idempotent(tx,actor,request,'lti.context',body,201,async()=>{
    const row=await tx.query('INSERT INTO lti_contexts(tenant_id,id,registration_id,external_id,class_id) VALUES($1,$2,$3,$4,$5) RETURNING *',[actor.tenantId,randomUUID(),body.registrationId,body.externalId,body.classId]);
    await audit(tx,actor,'lti.context_mapped',body.classId,{registration:body.registrationId});return row.rows[0];
  });
}
