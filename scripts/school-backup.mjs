import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, openSync, closeSync } from 'node:fs';
import { mkdir, readFile, writeFile, readdir, lstat, access, open } from 'node:fs/promises';
import { resolve, join, relative } from 'node:path';
import { Readable } from 'node:stream';
import {backupIdentity,verifyIdentity,restoreIdentity} from './identity/backup.mjs';
import {privateDirectory} from './identity/private-files.mjs';

const database=process.env.NETFORGE_DATABASE_NAME??'netforge';
if(!/^[a-z][a-z0-9_]{0,62}$/.test(database))throw new Error('Invalid database name.');
const identity=process.env.NETFORGE_COMPOSE_IDENTITY==='1';
const compose=['compose',...(identity?[...(await access('.env').then(()=>true,()=>false)?['--env-file','.env']:[]),'--env-file','.netforge/identity/identity.env']:[]),'-f','compose.yaml',...(process.env.NETFORGE_COMPOSE_PRODUCTION==='1'?['-f','compose.production.yaml']:[]),...(identity?['-f','compose.identity.yaml']:[])];
const docker=(args,options={})=>new Promise((resolvePromise,reject)=>{
  const child=spawn('docker',[...(options.direct?[]:compose),...args],{stdio:[options.input||options.stream?'pipe':'ignore',options.output??'pipe','pipe'],windowsHide:true});
  const chunks=[];let size=0,failed=false;
  child.stdout?.on('data',chunk=>{size+=chunk.length;if(size>16*1024*1024){failed=true;child.kill();}else chunks.push(chunk);});
  // Command arguments contain no credentials; stderr is intentionally summarized, not printed.
  child.stderr.on('data',()=>{});
  child.on('error',reject);
  child.on('close',code=>code===0&&!failed?resolvePromise(Buffer.concat(chunks).toString('utf8').trim()):reject(new Error(`Docker operation failed: ${args[0]}. Check service health and administrator access.`)));
  if(options.input||options.stream){const stream=options.stream??createReadStream(options.input);stream.on('error',error=>{child.kill();reject(error);});child.stdin.on('error',()=>{});stream.pipe(child.stdin);}
});
const sql=(statement,db=database)=>docker(['exec','-T','db','psql','-U','netforge_migrator','-d',db,'-Atq','-v','ON_ERROR_STOP=1','-c',statement]);
const daemon=(args,options={})=>docker(args,{...options,direct:true});
const tables=['artifacts','labs','lab_revisions','assignments','workspaces','workspace_members','hint_receipts','submissions','grading_jobs','grade_results','assessment_records','grade_reviews','practice_checks','workspace_checkpoints','workspace_comments','submission_participants','collaboration_rooms','collaboration_commands','workspace_device_assignments','class_spotlights','classroom_actions','classroom_action_targets','classroom_action_receipts','engine_runtimes','lti_registrations','lti_states','lti_signing_keys','lti_contexts','lti_identities','lti_resources','lti_launches','lti_roster_previews','lti_grade_deliveries','roster_import_previews','scorm_settings','scorm_packages','scorm_launches','learning_preferences','learning_subjects','learning_events','learning_attempts','learning_clocks','retention_status','artifact_gc_queue'];
async function referencedPaths(db=database,snapshotId){
  const queries=[];
  if(await sql("SELECT to_regclass('public.artifacts') IS NOT NULL",db)==='t')queries.push("SELECT tenant_id::text||'/'||left(digest,2)||'/'||digest AS path FROM artifacts");
  if(await sql("SELECT to_regclass('public.engine_runtimes') IS NOT NULL",db)==='t')queries.push("SELECT 'runtimes/'||engine_build||'/'||(bundle.value->>'digest')||'.mjs' AS path FROM engine_runtimes CROSS JOIN LATERAL jsonb_each(manifest->'bundles') bundle");
  if(!queries.length)return [];
  const query=`SELECT DISTINCT path FROM (${queries.join(' UNION ALL ')}) files ORDER BY path`;
  return (await sql(snapshotId?`BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ; SET TRANSACTION SNAPSHOT '${snapshotId}'; ${query}; COMMIT;`:query,db)).split('\n').filter(Boolean);
}
// This function is also sent to the container, keeping both ends of the stream on the same path contract.
function artifactInfo(name){
  if(typeof name!=='string')throw new Error('Invalid artifact path.');
  if(/^[0-9a-f-]{36}\/[0-9a-f]{2}\/[0-9a-f]{64}$/.test(name))return {sha256:name.slice(-64),limit:24*1024*1024};
  if(/^runtimes\/[0-9a-f]{64}\/[0-9a-f]{64}\.mjs$/.test(name))return {sha256:name.slice(-68,-4),limit:32*1024*1024};
  throw new Error('Invalid artifact path.');
}
async function tableCounts(db=database,snapshotId){
  const present=[];for(const table of tables)if(await sql(`SELECT to_regclass('public.${table}') IS NOT NULL`,db)==='t')present.push(table);
  if(!present.length)return {};
  const query=`SELECT json_object_agg(name,n ORDER BY name) FROM (${present.map(table=>`SELECT '${table}' AS name,count(*) AS n FROM ${table}`).join(' UNION ALL ')}) counts`;
  return JSON.parse(await sql(snapshotId?`BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ; SET TRANSACTION SNAPSHOT '${snapshotId}'; ${query}; COMMIT;`:query,db));
}
const countSql="SELECT json_build_object('schools',(SELECT count(*) FROM tenants),'users',(SELECT count(*) FROM users),'memberships',(SELECT count(*) FROM memberships),'classes',(SELECT count(*) FROM classes),'enrollments',(SELECT count(*) FROM enrollments),'audit',(SELECT count(*) FROM audit_events))";
const exists=async path=>{try{await access(path);return true;}catch{return false;}};
async function digest(path){const hash=createHash('sha256');for await(const chunk of createReadStream(path))hash.update(chunk);return hash.digest('hex');}
async function files(root){
  const found=[];
  async function scan(dir){for(const name of (await readdir(dir)).sort()){
    const path=join(dir,name),stat=await lstat(path);
    if(stat.isSymbolicLink())throw new Error('Backups cannot contain symbolic links.');
    if(stat.isDirectory())await scan(path);
    else if(stat.isFile())found.push({path:relative(root,path).replaceAll('\\','/'),size:stat.size,sha256:await digest(path)});
    else throw new Error('Backups contain regular files only.');
  }}
  await scan(root);return found;
}
async function snapshot(){
  const child=spawn('docker',[...compose,'exec','-T','db','psql','-U','netforge_migrator','-d',database,'-Atq','-v','ON_ERROR_STOP=1'],{stdio:['pipe','pipe','pipe']});
  child.stderr.on('data',()=>{});
  const id=await new Promise((resolvePromise,reject)=>{
    let buffer='';const timeout=setTimeout(()=>{child.kill();reject(new Error('Could not acquire the backup snapshot.'));},10_000);
    child.on('error',error=>{clearTimeout(timeout);reject(error);});
    child.on('close',code=>{clearTimeout(timeout);if(code!==0)reject(new Error('The backup snapshot connection failed.'));});
    child.stdout.on('data',chunk=>{buffer+=chunk;const match=/[0-9A-Fa-f]{8}-[0-9A-Fa-f]{8}-[0-9]+/.exec(buffer);if(match){clearTimeout(timeout);resolvePromise(match[0]);}});
    // Retention/artifact deletion takes the same lock; immutable additions remain safe during a backup.
    child.stdin.write("BEGIN; SELECT pg_advisory_xact_lock_shared(hashtext('netforge-backup-retention')); SELECT pg_export_snapshot();\n");
  });
  return {id,release:()=>new Promise(resolvePromise=>{child.once('close',()=>resolvePromise());child.stdin.end('COMMIT;\n\\q\n');})};
}
async function verify(folder){
  const manifest=JSON.parse(await readFile(join(folder,'backup.json'),'utf8'));
  if(manifest.format!=='netforge.school-backup/1'||!Array.isArray(manifest.files)||!/^[0-9a-f]{64}$/.test(manifest.databaseSha256))throw new Error('Invalid school backup manifest.');
  if(await digest(join(folder,'database.dump'))!==manifest.databaseSha256)throw new Error('Database backup checksum failed.');
  const actual=await files(join(folder,'artifacts'));
  if(JSON.stringify(actual)!==JSON.stringify(manifest.files))throw new Error('Artifact backup integrity failed.');
  if(manifest.graders){
    if(!Array.isArray(manifest.graders.images)||!manifest.graders.images.length||!manifest.graders.images.every(image=>/^[0-9a-f]{64}$/.test(image.build)&&/^sha256:[0-9a-f]{64}$/.test(image.id))||!/^[0-9a-f]{64}$/.test(manifest.graders.sha256))throw new Error('Invalid grader image inventory.');
    const archive=join(folder,'grader-images.tar');if((await lstat(archive)).isSymbolicLink()||(await lstat(archive)).size!==manifest.graders.size||await digest(archive)!==manifest.graders.sha256)throw new Error('Grader image backup integrity failed.');
  }
  if(manifest.identity)await verifyIdentity(join(folder,'identity'),manifest.identity);
  return manifest;
}
async function backup(folder){
  if(await exists(folder))throw new Error('Choose a new backup directory; existing backups are never overwritten.');
  if(!identity && await docker(['exec','-T','api','node','-e',"process.stdout.write(String(process.env.NETFORGE_OIDC_BACKCHANNEL_ORIGIN==='http://identity:8080'))"])==='true')throw new Error('The active school uses its private identity broker. Set NETFORGE_COMPOSE_IDENTITY=1 so accounts and signing keys are included.');
  await privateDirectory(folder,{recursive:true});await mkdir(join(folder,'artifacts'));
  const guard=await snapshot();
  try{
    const output=openSync(join(folder,'database.dump'),'wx');
    try{await docker(['exec','-T','db','pg_dump','-U','netforge_migrator','-d',database,'-Fc','--snapshot',guard.id],{output});}finally{closeSync(output);}
    const artifactRoot=await docker(['exec','-T','api','node','-e','process.stdout.write(process.env.NETFORGE_ARTIFACT_ROOT)']);
    if(!/^\/data\/(?:artifacts|restored)(?:\/[a-zA-Z0-9_-]+)*$/.test(artifactRoot))throw new Error('The configured artifact directory must be under /data/artifacts or /data/restored.');
    const artifactPaths=await referencedPaths(database,guard.id);
    await copySnapshotArtifacts(artifactRoot,join(folder,'artifacts'),artifactPaths);
    const migrations=JSON.parse(await sql('SELECT coalesce(json_agg(version ORDER BY version),\'[]\'::json) FROM schema_migrations'));
    const counts=JSON.parse(await sql(`BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ; SET TRANSACTION SNAPSHOT '${guard.id}'; ${countSql}; COMMIT;`));
    let graders;
    if(await sql("SELECT to_regclass('public.grading_builds') IS NOT NULL")==='t'){
      const builds=(await sql(`BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ; SET TRANSACTION SNAPSHOT '${guard.id}'; SELECT digest FROM grading_builds ORDER BY digest; COMMIT;`)).split('\n').filter(Boolean),images=[];
      for(const build of builds){
        if(!/^[0-9a-f]{64}$/.test(build))throw new Error('Invalid registered grader identity.');
        const id=await daemon(['image','inspect',`netforge-grader:${build}`,'--format','{{.Id}}']);
        if(!/^sha256:[0-9a-f]{64}$/.test(id))throw new Error('A registered grader image is unavailable.');images.push({build,id});
      }
      if(images.length){const archive=join(folder,'grader-images.tar');await daemon(['image','save','--output',archive,...images.map(image=>`netforge-grader:${image.build}`)]);graders={images,size:(await lstat(archive)).size,sha256:await digest(archive)};}
    }
    const identityBackup=identity?await backupIdentity(join(folder,'identity'),docker):undefined;
    const manifest={format:'netforge.school-backup/1',createdAt:new Date().toISOString(),database,migrations,counts,tableCounts:await tableCounts(database,guard.id),...(graders?{graders}:{}),...(identityBackup?{identity:identityBackup}:{}),databaseSha256:await digest(join(folder,'database.dump')),files:await files(join(folder,'artifacts'))};
    await writeFile(join(folder,'backup.json'),JSON.stringify(manifest,null,2)+'\n',{flag:'wx'});
  }finally{await guard.release();}
  await verify(folder);process.stdout.write(`Verified school backup: ${folder}\n`);
}
// Copy only immutable files referenced by the exported database snapshot. Concurrent saves may add new
// artifacts or temporary files; neither is part of this backup and neither can change an included file.
const artifactSender=artifactInfo.toString()+String.raw`
const fs=require('node:fs/promises'),path=require('node:path'),{once}=require('node:events');
(async()=>{
  const root=process.argv[1],chunks=[];let bytes=0;
  for await(const chunk of process.stdin){bytes+=chunk.length;if(bytes>16*1024*1024)throw new Error('inventory');chunks.push(chunk);}
  const paths=JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if(!Array.isArray(paths)||paths.length>100000)throw new Error('inventory');
  const emit=async value=>{if(!process.stdout.write(value))await once(process.stdout,'drain');};
  for(const name of paths){
    const expected=artifactInfo(name);
    const source=path.join(root,name),stat=await fs.lstat(source);
    if(!stat.isFile()||stat.size>expected.limit)throw new Error('artifact');
    await emit(Buffer.from(JSON.stringify({path:name,size:stat.size,sha256:expected.sha256})+'\n'));
    const file=await fs.open(source,'r');try{for await(const chunk of file.createReadStream({autoClose:false}))await emit(chunk);}finally{await file.close();}
  }
})().catch(()=>{console.error('Artifact export failed.');process.exitCode=1;});`;
async function copySnapshotArtifacts(root,folder,paths){
  if(paths.length>100000)throw new Error('Invalid snapshot artifact inventory.');
  const expected=paths.map(artifactInfo);
  const child=spawn('docker',[...compose,'exec','-T','api','node','-e',artifactSender,root],{stdio:['pipe','pipe','pipe'],windowsHide:true});
  let spawnError,exitCode,handle,current,hash,remaining=0,count=0,buffer=Buffer.alloc(0);
  const ended=new Promise(resolveDone=>{child.on('error',error=>{spawnError=error;resolveDone();});child.on('close',code=>{exitCode=code;resolveDone();});});
  child.stderr.on('data',()=>{});child.stdin.on('error',()=>{});child.stdin.end(JSON.stringify(paths));
  try{
    for await(const chunk of child.stdout){
      buffer=Buffer.concat([buffer,chunk]);
      while(buffer.length||(current&&remaining===0)){
        if(!current){
          const end=buffer.indexOf(10);if(end===-1){if(buffer.length>4096)throw new Error('Invalid artifact export header.');break;}
          current=JSON.parse(buffer.subarray(0,end).toString('utf8'));buffer=buffer.subarray(end+1);
          if(!expected[count]||current.path!==paths[count]||!Number.isSafeInteger(current.size)||current.size<0||current.size>expected[count].limit||current.sha256!==expected[count].sha256)throw new Error('Artifact export differs from the snapshot.');
          const target=resolve(folder,current.path),relativeTarget=relative(resolve(folder),target);
          if(relativeTarget.startsWith('..')||resolve(target)===resolve(folder))throw new Error('Invalid artifact destination.');
          await mkdir(resolve(target,'..'),{recursive:true});handle=await open(target,'wx',0o600);remaining=current.size;hash=createHash('sha256');
        }
        const size=Math.min(remaining,buffer.length);if(size){const part=buffer.subarray(0,size);await handle.writeFile(part);hash.update(part);buffer=buffer.subarray(size);remaining-=size;}
        if(remaining===0){await handle.sync();await handle.close();handle=undefined;if(hash.digest('hex')!==current.sha256)throw new Error('A snapshot artifact failed its integrity check.');current=undefined;count++;}
        else if(!buffer.length)break;
      }
    }
    await ended;if(spawnError||exitCode!==0||current||buffer.length||count!==paths.length)throw new Error('Snapshot artifact export did not complete.');
  }catch(error){child.kill();throw error;}finally{await handle?.close();}
}
// Restore files through the API container's ordinary account, so private 0600 artifacts remain readable there.
// The framed stream is generated only from a locally verified backup and rechecks every digest after writing.
const artifactReceiver=artifactInfo.toString()+String.raw`
const fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto');
(async()=>{
  const root=process.argv[1];if(!/^\/data\/restored\/netforge_restore_[0-9]+_[0-9a-f]{6}$/.test(root))throw new Error('target');
  await fs.mkdir(root,{recursive:true});let buffer=Buffer.alloc(0),current,handle,remaining=0,hash,count=0;
  try{
    for await(const chunk of process.stdin){
      buffer=Buffer.concat([buffer,chunk]);
      while(buffer.length||(current&&remaining===0)){
        if(!current){
          const end=buffer.indexOf(10);if(end===-1){if(buffer.length>4096)throw new Error('header');break;}
          current=JSON.parse(buffer.subarray(0,end).toString('utf8'));buffer=buffer.subarray(end+1);
          const expected=artifactInfo(current.path);
          if(!Number.isSafeInteger(current.size)||current.size<0||current.size>expected.limit||current.sha256!==expected.sha256)throw new Error('file');
          const target=path.resolve(root,current.path);if(!target.startsWith(root+'/'))throw new Error('path');
          await fs.mkdir(path.dirname(target),{recursive:true});handle=await fs.open(target,'wx',0o600);remaining=current.size;hash=crypto.createHash('sha256');
        }
        const size=Math.min(remaining,buffer.length);if(size){const part=buffer.subarray(0,size);await handle.writeFile(part);hash.update(part);buffer=buffer.subarray(size);remaining-=size;}
        if(remaining===0){await handle.sync();await handle.close();handle=undefined;if(hash.digest('hex')!==current.sha256)throw new Error('integrity');current=undefined;count++;}
        else if(!buffer.length)break;
      }
    }
    if(current||buffer.length)throw new Error('truncated');console.log(JSON.stringify({files:count}));
  }finally{await handle?.close();}
})().catch(()=>{console.error('Artifact restore failed.');process.exitCode=1;});`;
async function* artifactStream(folder,inventory){
  for(const file of inventory){yield Buffer.from(JSON.stringify(file)+'\n');for await(const chunk of createReadStream(join(folder,'artifacts',file.path)))yield chunk;}
}
async function restore(folder){
  const manifest=await verify(folder);
  if(manifest.identity&&!identity)throw new Error('This school backup includes its identity provider. Set NETFORGE_COMPOSE_IDENTITY=1 to restore both databases.');
  if(manifest.graders){
    for(const image of manifest.graders.images){const existing=await daemon(['image','inspect',`netforge-grader:${image.build}`,'--format','{{.Id}}']).catch(()=>null);if(existing&&existing!==image.id)throw new Error('An installed grader image conflicts with this backup. Restore on a separate Docker host to preserve both installations.');}
    await daemon(['image','load','--input',join(folder,'grader-images.tar')]);
    for(const image of manifest.graders.images)if(await daemon(['image','inspect',`netforge-grader:${image.build}`,'--format','{{.Id}}'])!==image.id)throw new Error('A restored grader image does not match the backup.');
  }
  const name=`netforge_restore_${Date.now()}_${randomBytes(3).toString('hex')}`;
  if(!/^netforge_restore_[0-9]+_[0-9a-f]{6}$/.test(name)||name===database)throw new Error('Invalid restore target.');
  // A new database and directory make restore verification reversible without replacing live school data.
  await docker(['exec','-T','db','createdb','-U','netforge_migrator',name]);
  await docker(['exec','-T','db','pg_restore','-U','netforge_migrator','-d',name,'--no-owner','--single-transaction','--exit-on-error'],{input:join(folder,'database.dump')});
  const migrations=JSON.parse(await sql('SELECT coalesce(json_agg(version ORDER BY version),\'[]\'::json) FROM schema_migrations',name));
  if(JSON.stringify(migrations)!==JSON.stringify(manifest.migrations))throw new Error(`Restored migration inventory differs in ${name}.`);
  if(manifest.counts&&JSON.stringify(JSON.parse(await sql(countSql,name)))!==JSON.stringify(manifest.counts))throw new Error(`Restored record counts differ in ${name}.`);
  if(manifest.tableCounts&&JSON.stringify(await tableCounts(name))!==JSON.stringify(manifest.tableCounts))throw new Error(`Restored classroom records differ in ${name}.`);
  const target='/data/restored/'+name;
  const copied=JSON.parse(await docker(['exec','-T','api','node','-e',artifactReceiver,target],{stream:Readable.from(artifactStream(folder,manifest.files))}));
  if(copied.files!==manifest.files.length)throw new Error('The restored artifact count differs.');
  const paths=await referencedPaths(name),available=new Set(manifest.files.map(file=>file.path));
  if(paths.some(path=>!available.has(path)))throw new Error(`A referenced artifact or retained engine is missing in ${name}.`);
  const restoredIdentity=manifest.identity?await restoreIdentity(join(folder,'identity'),manifest.identity,docker):undefined;
  process.stdout.write(JSON.stringify({verified:true,database:name,artifactRoot:target,migrations,graderImages:manifest.graders?.images.length??0,...(restoredIdentity?{identity:restoredIdentity}:{})},null,2)+'\n');
}

const [command,path]=process.argv.slice(2);
if(!path||!['backup','verify','restore'].includes(command))throw new Error('Usage: node scripts/school-backup.mjs backup|verify|restore <backup-directory>');
try{
  const folder=resolve(path);
  if(command==='backup')await backup(folder);
  else if(command==='restore')await restore(folder);
  else{await verify(folder);process.stdout.write('Backup integrity verified.\n');}
}catch(error){process.stderr.write((error instanceof Error?error.message:'Backup operation failed.')+'\n');process.exitCode=1;}
