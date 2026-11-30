import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { audit,requireRole,type TenantIdentity,type Transaction } from './db.ts';
import { ApiError,assertFound } from './errors.ts';
import { expectedRevision,idempotent,parse } from './http.ts';
import { labCreateSchema,labUpdateSchema,type LabContent,type ValidationReport } from './content-schema.ts';
import { engineBuild,runEngine } from './engine-service.ts';
import { readArtifact,storeArtifact } from './artifacts.ts';
import type { PlatformConfig } from './config.ts';

export interface DraftRow {id:string;title:string;author_id:string;draft:LabContent;revision:number;archived:boolean;updated_at:string}
export async function labAccess(tx:Transaction,actor:TenantIdentity,id:string,lock=false):Promise<DraftRow>{
  requireRole(actor,['instructor','administrator']);
  const result=await tx.query<DraftRow>(`SELECT id,title,author_id,draft,revision,archived,updated_at FROM labs
    WHERE tenant_id=$1 AND id=$2 AND ($3='administrator' OR author_id=$4)${lock?' FOR UPDATE':''}`,[actor.tenantId,id,actor.role,actor.userId]);
  return assertFound(result.rows[0]);
}
export async function listLabs(tx:Transaction,actor:TenantIdentity,limit:number,after?:string){
  requireRole(actor,['instructor','administrator']);
  const rows=await tx.query<{id:string}>(`SELECT id,title,author_id,revision,archived,updated_at,
    (SELECT count(*)::integer FROM lab_revisions r WHERE r.tenant_id=l.tenant_id AND r.lab_id=l.id) AS published_revisions
    FROM labs l WHERE tenant_id=$1 AND ($2='administrator' OR author_id=$3) AND ($4::uuid IS NULL OR id>$4) ORDER BY id LIMIT $5`,[actor.tenantId,actor.role,actor.userId,after??null,limit+1]);
  const items=rows.rows.slice(0,limit);return {items,next:rows.rows.length>limit?items.at(-1)!.id:null};
}
async function checkedContent(input:LabContent,title:string):Promise<LabContent>{
  const value=await runEngine<LabContent>('normalize',input);
  (value.document as {meta:{title:string}}).meta.title=title;return value;
}
export async function createLab(tx:Transaction,actor:TenantIdentity,request:IncomingMessage,input:unknown){
  requireRole(actor,['instructor','administrator']);const body=parse(labCreateSchema,input);
  return idempotent(tx,actor,request,'labs.create',body,201,async()=>{
    const content=await checkedContent(body.content,body.title),id=randomUUID();
    await tx.query('INSERT INTO labs(tenant_id,id,author_id,title,draft) VALUES($1,$2,$3,$4,$5)',[actor.tenantId,id,actor.userId,body.title,content]);
    await audit(tx,actor,'lab.created',id);return labAccess(tx,actor,id);
  });
}
export async function updateLab(tx:Transaction,actor:TenantIdentity,request:IncomingMessage,id:string,input:unknown){
  const previous=await labAccess(tx,actor,id,true),body=parse(labUpdateSchema,input);
  if(previous.revision!==expectedRevision(request))throw new ApiError(409,'revision_conflict','This draft changed. Reload it before saving.');
  const content=await checkedContent(body.content,body.title);
  await tx.query('UPDATE labs SET title=$3,draft=$4,archived=$5,revision=revision+1,updated_at=now() WHERE tenant_id=$1 AND id=$2',[actor.tenantId,id,body.title,content,body.archived]);
  await audit(tx,actor,body.archived?'lab.archived':'lab.draft_saved',id,{revision:previous.revision+1});return labAccess(tx,actor,id);
}
export async function inspectDraft(tx:Transaction,actor:TenantIdentity,id:string,operation:'validate'|'propose'|'student'){
  const lab=await labAccess(tx,actor,id);
  return {revision:lab.revision,engineBuild:await engineBuild(),result:await runEngine(operation,lab.draft)};
}
export async function publishLab(tx:Transaction,actor:TenantIdentity,request:IncomingMessage,config:PlatformConfig,id:string){
  await labAccess(tx,actor,id);const revision=expectedRevision(request);
  return idempotent(tx,actor,request,`labs.${id}.publish`,{revision},201,async()=>{
    const lab=await labAccess(tx,actor,id,true);
    if(lab.revision!==revision)throw new ApiError(409,'revision_conflict','This draft changed. Validate its latest revision before publishing.');
    if(lab.archived)throw new ApiError(409,'lab_archived','Restore this draft before publishing.');
    const build=await engineBuild();
    const existing=await tx.query('SELECT id,lab_id,number,title,engine_build,published_at FROM lab_revisions WHERE tenant_id=$1 AND lab_id=$2 AND draft_revision=$3 AND engine_build=$4',[actor.tenantId,id,revision,build]);
    if(existing.rows[0])return existing.rows[0];
    const report=await runEngine<ValidationReport>('validate',lab.draft);
    if(!report.ready)throw new ApiError(422,'publication_validation',report.issues.join(' ').slice(0,2000));
    const next=await tx.query<{number:number}>('SELECT coalesce(max(number),0)+1 AS number FROM lab_revisions WHERE tenant_id=$1 AND lab_id=$2',[actor.tenantId,id]);
    const number=next.rows[0]!.number,content=structuredClone(lab.draft);
    (content.document as {meta:{version:number}}).meta.version=number;
    const publicContent=await runEngine('student',content);
    const privateDigest=await storeArtifact(tx,actor,config,content),publicDigest=await storeArtifact(tx,actor,config,publicContent);
    const published=await tx.query(`INSERT INTO lab_revisions(tenant_id,id,lab_id,number,title,draft_revision,engine_build,private_digest,public_digest,validation,published_by)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id,lab_id,number,title,engine_build,published_at`,
      [actor.tenantId,randomUUID(),id,number,lab.title,revision,build,privateDigest,publicDigest,report,actor.userId]);
    await audit(tx,actor,'lab.published',published.rows[0].id,{labId:id,number,draftRevision:revision,engineBuild:build});return published.rows[0];
  });
}
export async function listRevisions(tx:Transaction,actor:TenantIdentity,id:string,limit:number,after?:string){
  await labAccess(tx,actor,id);
  const rows=await tx.query<{id:string}>('SELECT id,lab_id,number,title,draft_revision,engine_build,published_by,published_at FROM lab_revisions WHERE tenant_id=$1 AND lab_id=$2 AND ($3::uuid IS NULL OR id>$3) ORDER BY id LIMIT $4',[actor.tenantId,id,after??null,limit+1]);
  const items=rows.rows.slice(0,limit);return {items,next:rows.rows.length>limit?items.at(-1)!.id:null};
}
export async function getRevision(tx:Transaction,actor:TenantIdentity,config:PlatformConfig,id:string,revisionId:string){
  await labAccess(tx,actor,id);
  const rows=await tx.query('SELECT id,number,title,engine_build,private_digest,validation,published_at FROM lab_revisions WHERE tenant_id=$1 AND lab_id=$2 AND id=$3',[actor.tenantId,id,revisionId]);
  const {private_digest,...metadata}=assertFound(rows.rows[0]);
  return {...metadata,content:await readArtifact(config,actor.tenantId,private_digest)};
}
