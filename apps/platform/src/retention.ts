import {lstat,opendir,unlink} from 'node:fs/promises';
import {join,resolve,relative} from 'node:path';
import type pg from 'pg';
import {artifactPath} from './artifacts.ts';
import {transaction} from './db.ts';

interface Candidate {tenant:string;digest:string;name:string}
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const filePattern=/^([0-9a-f]{64})(?:\.[0-9a-f-]{36}\.tmp)?$/;
const missing=(error:unknown)=>(error as NodeJS.ErrnoException).code==='ENOENT';
/** Never traverse a symlink, a runtime archive, or an arbitrary filename supplied by a document. */
async function safePath(root:string,item:Candidate):Promise<string|undefined>{
  if(!uuid.test(item.tenant)||!filePattern.test(item.name)||!item.name.startsWith(item.digest))throw new Error('Invalid cleanup identity');
  const base=resolve(root),canonical=artifactPath(base,item.tenant,item.digest),path=join(base,item.tenant,item.digest.slice(0,2),item.name);
  if(relative(base,path).startsWith('..')||relative(base,canonical).startsWith('..'))throw new Error('Invalid cleanup path');
  try{
    for(const directory of [base,join(base,item.tenant),join(base,item.tenant,item.digest.slice(0,2))]){
      const entry=await lstat(directory);if(!entry.isDirectory()||entry.isSymbolicLink())throw new Error('Cleanup refuses symbolic directories');
    }
    const entry=await lstat(path);if(!entry.isFile()||entry.isSymbolicLink())throw new Error('Cleanup refuses nonregular files');
    return path;
  }catch(error){if(missing(error))return undefined;throw error;}
}

/** One iterator per dispatcher walks every school over successive bounded batches, including rollback orphans. */
async function* orphanFiles(root:string):AsyncGenerator<Candidate|null>{
  let directory;try{const info=await lstat(root);if(!info.isDirectory()||info.isSymbolicLink())throw new Error('Cleanup refuses symbolic directories');directory=await opendir(root);}catch(error){if(missing(error))return;throw error;}
  for await(const tenant of directory){
    if(!tenant.isDirectory()||!uuid.test(tenant.name))continue;
    for await(const prefix of await opendir(join(root,tenant.name))){
      if(!prefix.isDirectory()||!/^[0-9a-f]{2}$/.test(prefix.name))continue;
      for await(const file of await opendir(join(root,tenant.name,prefix.name))){
        const match=filePattern.exec(file.name);if(!file.isFile()||!match||!match[1]!.startsWith(prefix.name)){yield null;continue;}
        const info=await lstat(join(root,tenant.name,prefix.name,file.name)).catch(error=>{if(missing(error))return undefined;throw error;});
        yield info&&Date.now()-info.mtimeMs>86400_000?{tenant:tenant.name,digest:match[1]!,name:file.name}:null;
      }
    }
  }
}
export function createRetentionWorker(pool:pg.Pool,root:string){
  let scan:AsyncGenerator<Candidate|null>|undefined;
  return {
    async run(){
      // This transaction must commit before any file is unlinked. Its tombstones make retries crash safe.
      const metadata=await transaction(pool,async tx=>{
        if(!(await tx.query<{ok:boolean}>("SELECT pg_try_advisory_xact_lock(hashtext('netforge-backup-retention')) AS ok")).rows[0]!.ok)return null;
        const school=(await tx.query<{counts:Record<string,number>}>('SELECT purge_school_records(25) AS counts')).rows[0]!.counts;
        const learning=(await tx.query<{counts:Record<string,number>}>('SELECT purge_learning_analytics(1000) AS counts')).rows[0]!.counts;
        const retired=(await tx.query<{n:number}>('SELECT retire_unused_artifacts(100) AS n')).rows[0]!.n;
        return {school,learning,retired};
      });
      if(!metadata)return {deferred:true,filesRemoved:0};
      const candidates:Candidate[]=[];scan??=orphanFiles(root);
      try{for(let visited=0;visited<1000&&candidates.length<100;visited++){const next=await scan.next();if(next.done){scan=undefined;break;}if(next.value)candidates.push(next.value);}}
      catch(error){await scan?.return(undefined);scan=undefined;throw error;}
      const filesRemoved=await transaction(pool,async tx=>{
        if(!(await tx.query<{ok:boolean}>("SELECT pg_try_advisory_xact_lock(hashtext('netforge-backup-retention')) AS ok")).rows[0]!.ok)return 0;
        const queued=(await tx.query<{tenant_id:string;digest:string}>('SELECT * FROM artifact_gc_candidates(100)')).rows;
        const items=new Map<string,Candidate>();for(const item of [...queued.map(q=>({tenant:q.tenant_id,digest:q.digest,name:q.digest})),...candidates])items.set(item.tenant+'/'+item.name,item);
        let removed=0;
        for(const item of items.values()){
          if(item.name===item.digest&&(await tx.query<{present:boolean}>('SELECT artifact_present($1,$2) AS present',[item.tenant,item.digest])).rows[0]!.present)continue;
          const path=await safePath(root,item);if(path){await unlink(path).catch(error=>{if(!missing(error))throw error;});removed++;}
          if(item.name===item.digest)await tx.query('SELECT finish_artifact_gc($1,$2)',[item.tenant,item.digest]);
        }
        return removed;
      });
      return {deferred:false,...metadata,filesRemoved};
    },
    async close(){await scan?.return(undefined);scan=undefined;},
  };
}
