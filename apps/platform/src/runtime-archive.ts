import { createHash,randomUUID } from 'node:crypto';
import { readFile,mkdir,open,rename,unlink,lstat } from 'node:fs/promises';
import { dirname,join,resolve } from 'node:path';
import { fileURLToPath,pathToFileURL } from 'node:url';
import type pg from 'pg';
import { createPool,transaction,type Transaction } from './db.ts';
import { readConfig,type PlatformConfig } from './config.ts';
import { engineBuild } from './engine-service.ts';
import { ApiError } from './errors.ts';

const sources={engine:'engine-worker.mjs',grader:'grader.mjs',classroom:'classroom-worker.mjs'} as const;
type BundleName=keyof typeof sources;
interface RuntimeManifest {format:1;protocol:1;algorithm:1|2;bundles:Record<BundleName,{digest:string;bytes:number}>}
const sha=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex');
const digest=(value:unknown):value is string=>typeof value==='string'&&/^[0-9a-f]{64}$/.test(value);
async function readBundle(path:string):Promise<Buffer>{const stat=await lstat(path);if(!stat.isFile()||stat.size<1||stat.size>32*1024*1024)throw new Error('Invalid runtime bundle size or type.');return readFile(path);}
export function runtimeBundlePath(config:Pick<PlatformConfig,'artifactRoot'>,build:string,hash:string):string{
  if(!digest(build)||!digest(hash))throw new Error('Invalid runtime identity.');return join(config.artifactRoot,'runtimes',build,hash+'.mjs');
}
function readManifest(value:unknown):RuntimeManifest{
  const manifest=value as RuntimeManifest;
  if(!manifest||manifest.format!==1||manifest.protocol!==1||![1,2].includes(manifest.algorithm)||!manifest.bundles)throw new Error('Unsupported runtime manifest.');
  for(const name of Object.keys(sources) as BundleName[]){const bundle=manifest.bundles[name];if(!bundle||!digest(bundle.digest)||!Number.isSafeInteger(bundle.bytes)||bundle.bytes<1||bundle.bytes>32*1024*1024)throw new Error('Invalid runtime bundle manifest.');}
  return manifest;
}
/** Operator-only import of compiled application files. No upload or HTTP route can invoke this. */
export async function archiveRuntime(pool:pg.Pool,config:Pick<PlatformConfig,'artifactRoot'>,source=fileURLToPath(new URL('../dist/',import.meta.url))):Promise<string>{
  const identity=JSON.parse(await readFile(join(source,'engine-build.json'),'utf8')) as {digest:string;format?:number};if(!digest(identity.digest)||![undefined,2].includes(identity.format))throw new Error('Unsupported engine identity.');
  const files={} as Record<BundleName,Buffer>,bundles={} as RuntimeManifest['bundles'];
  for(const name of Object.keys(sources) as BundleName[]){const bytes=await readBundle(join(source,sources[name]));files[name]=bytes;bundles[name]={digest:sha(bytes),bytes:bytes.length};}
  const identityHash=createHash('sha256').update(files.engine).update(files.grader);if(identity.format===2)identityHash.update(files.classroom);
  if(identityHash.digest('hex')!==identity.digest)throw new Error('Compiled runtime does not match its engine identity.');
  const manifest:RuntimeManifest={format:1,protocol:1,algorithm:identity.format===2?2:1,bundles};
  await transaction(pool,async tx=>{
    await tx.query("SELECT pg_advisory_xact_lock_shared(hashtext('netforge-backup-retention'))");
    await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['runtime:'+identity.digest]);
    const previous=(await tx.query<{manifest:unknown}>('SELECT manifest FROM engine_runtimes WHERE engine_build=$1',[identity.digest])).rows[0];
    if(previous){const old=readManifest(previous.manifest);if(old.algorithm!==manifest.algorithm||Object.keys(sources).some(name=>old.bundles[name as BundleName].digest!==bundles[name as BundleName].digest))throw new Error('An immutable runtime identity has conflicting bundles.');}
    else if(Number((await tx.query<{count:string}>('SELECT count(*) FROM engine_runtimes')).rows[0]!.count)>=512)throw new Error('Review retained runtime versions before installing another build.');
    for(const name of Object.keys(sources) as BundleName[]){
      const expected=bundles[name],path=runtimeBundlePath(config,identity.digest,expected.digest),existing=await readBundle(path).catch(error=>{if((error as NodeJS.ErrnoException).code==='ENOENT')return undefined;throw error;});
      if(existing){if(sha(existing)!==expected.digest)throw new Error('A retained runtime failed its integrity check.');continue;}
      await mkdir(dirname(path),{recursive:true});const temporary=path+'.'+randomUUID()+'.tmp';
      try{const file=await open(temporary,'wx',0o600);try{await file.writeFile(files[name]);await file.sync();}finally{await file.close();}await rename(temporary,path);}finally{await unlink(temporary).catch(()=>{});}
      if(process.platform!=='win32'){const folder=await open(dirname(path),'r');try{await folder.sync();}finally{await folder.close();}}
    }
    if(!previous)await tx.query('INSERT INTO engine_runtimes(engine_build,manifest) VALUES($1,$2)',[identity.digest,manifest]);
  });return identity.digest;
}
export async function resolveClassroomRuntime(tx:Transaction,config:Pick<PlatformConfig,'artifactRoot'>,build:string):Promise<URL>{
  if(build===await engineBuild())return new URL('../dist/classroom-worker.mjs',import.meta.url);
  const row=(await tx.query<{manifest:unknown}>('SELECT manifest FROM engine_runtimes WHERE engine_build=$1',[build])).rows[0];
  if(!row)throw new ApiError(409,'room_engine_version','This assignment needs an earlier classroom engine. Ask the administrator to restore its retained runtime or import the original application build.');
  try{const manifest=readManifest(row.manifest),bundle=manifest.bundles.classroom,path=runtimeBundlePath(config,build,bundle.digest),bytes=await readBundle(path);
    if(bytes.length!==bundle.bytes||sha(bytes)!==bundle.digest)throw new Error('integrity');return pathToFileURL(path);
  }catch{throw new ApiError(503,'runtime_integrity','The retained classroom engine is missing or failed its integrity check. Restore the matching school backup.');}
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const config=readConfig(),pool=createPool(config.databaseUrl);try{
    if(process.argv.length!==4||process.argv[2]!=='--source')throw new Error('Usage: node apps/platform/src/runtime-archive.ts --source <trusted compiled dist directory>');
    const build=await archiveRuntime(pool,config,resolve(process.argv[3]!));process.stdout.write('Verified and retained classroom runtime '+build+'\n');
  }catch(error){process.stderr.write(error instanceof Error?error.message+'\n':'Runtime import failed.\n');process.exitCode=1;}finally{await pool.end();}
}
