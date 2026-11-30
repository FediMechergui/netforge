import { createHash,randomUUID } from 'node:crypto';
import { mkdir,readFile,open,rename,unlink,opendir,stat } from 'node:fs/promises';
import { dirname,join } from 'node:path';
import type { PlatformConfig } from './config.ts';
import type { TenantIdentity,Transaction } from './db.ts';
import { ApiError } from './errors.ts';
const MAX_ARTIFACT_BYTES=24*1024*1024;

export function artifactPath(root:string,tenant:string,digest:string):string {
  if(!/^[0-9a-f-]{36}$/i.test(tenant)||!/^[0-9a-f]{64}$/.test(digest))throw new Error('Invalid artifact identity');
  return join(root,tenant,digest.slice(0,2),digest);
}
async function physicalUsage(root:string,tenant:string):Promise<number>{
  let bytes=0,entries=0;
  let directory;try{directory=await opendir(join(root,tenant));}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return 0;throw error;}
  for await(const prefix of directory){
    if(!prefix.isDirectory()||!/^[0-9a-f]{2}$/.test(prefix.name))continue;
    for await(const file of await opendir(join(root,tenant,prefix.name))){
      if(!file.isFile())continue;
      if(++entries>100_000)throw new ApiError(409,'artifact_count_limit','This school needs artifact retention cleanup before more work can be saved.');
      bytes+=(await stat(join(root,tenant,prefix.name,file.name))).size;
    }
  }
  return bytes;
}
export async function storeArtifact(tx:Transaction,actor:TenantIdentity,config:PlatformConfig,value:unknown):Promise<string>{
  const bytes=Buffer.from(JSON.stringify(value));
  if(bytes.length>MAX_ARTIFACT_BYTES)throw new ApiError(413,'artifact_too_large','This saved artifact exceeds the 24 MiB size limit.');
  const digest=createHash('sha256').update(bytes).digest('hex');
  // Backup/retention coordinates metadata with the immutable files. All writers take this shared lock.
  await tx.query("SELECT pg_advisory_xact_lock_shared(hashtext('netforge-backup-retention'))");
  const tenant=await tx.query<{quota:string}>('SELECT settings->>\'storageQuotaBytes\' AS quota FROM tenants WHERE id=$1 FOR UPDATE',[actor.tenantId]);
  if((await tx.query('SELECT digest FROM artifacts WHERE tenant_id=$1 AND digest=$2',[actor.tenantId,digest])).rowCount)return digest;
  const path=artifactPath(config.artifactRoot,actor.tenantId,digest),temp=path+'.'+randomUUID()+'.tmp';
  const existing=await readFile(path).catch(error=>{if((error as NodeJS.ErrnoException).code==='ENOENT')return undefined;throw error;});
  if(existing&&createHash('sha256').update(existing).digest('hex')!==digest)throw new ApiError(503,'artifact_integrity','An artifact needs restoration before it can be reused.');
  // Include uncommitted orphan files: a rolled-back publication cannot bypass the school's physical quota.
  if(await physicalUsage(config.artifactRoot,actor.tenantId)+(existing?0:bytes.length)>Number(tenant.rows[0]?.quota??10737418240))throw new ApiError(409,'storage_quota','This school has reached its storage quota.');
  await mkdir(dirname(path),{recursive:true});
  if(!existing){
    try{const file=await open(temp,'wx',0o600);try{await file.writeFile(bytes);await file.sync();}finally{await file.close();}await rename(temp,path);}
    finally{await unlink(temp).catch(()=>{});}
    if(process.platform!=='win32'){const directory=await open(dirname(path),'r');try{await directory.sync();}finally{await directory.close();}}
  }
  await tx.query('INSERT INTO artifacts(tenant_id,digest,bytes,media_type,created_by) VALUES($1,$2,$3,$4,$5)',[actor.tenantId,digest,bytes.length,'application/json',actor.userId]);
  return digest;
}
/** Call only after checking access to the object that references this artifact. A digest is not authorization. */
export async function readArtifact(config:Pick<PlatformConfig,'artifactRoot'>,tenant:string,digest:string):Promise<unknown>{
  const bytes=await readFile(artifactPath(config.artifactRoot,tenant,digest));
  if(bytes.length>MAX_ARTIFACT_BYTES||createHash('sha256').update(bytes).digest('hex')!==digest)throw new ApiError(503,'artifact_integrity','This saved artifact failed its integrity check. Ask your administrator to restore it.');
  return JSON.parse(bytes.toString('utf8'));
}
