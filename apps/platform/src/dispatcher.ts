import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import pg from 'pg';
import { readArtifact } from './artifacts.ts';
import { reapExpiredGradingContainers,registerCurrentImage,runGradingContainer } from './grading-container.ts';
import {createRetentionWorker} from './retention.ts';

interface Job {tenant_id:string;id:string;generation:number;input_digest:string;engine_build:string}
export async function startDispatcher(env:NodeJS.ProcessEnv=process.env){
  const url=env.NETFORGE_DISPATCHER_DATABASE_URL??'postgres://netforge_dispatcher:netforge-local-dispatcher@localhost:54329/netforge';
  const connection=new URL(url);
  if(connection.username!=='netforge_dispatcher'||!['postgres:','postgresql:'].includes(connection.protocol))throw new Error('Use the restricted grading-dispatcher database account.');
  if(env.NODE_ENV==='production'&&(decodeURIComponent(connection.password).length<24||/netforge-local|password|change-me/i.test(decodeURIComponent(connection.password))))throw new Error('Production requires a unique dispatcher database credential.');
  const pool=new pg.Pool({connectionString:url,max:3,statement_timeout:10_000,connectionTimeoutMillis:5000,application_name:'netforge-grading-dispatcher'});
  const root=env.NETFORGE_ARTIFACT_ROOT??fileURLToPath(new URL('../../../.netforge/artifacts/',import.meta.url));
  const retention=createRetentionWorker(pool,root);
  let closing=false,ready=false,lastDatabase=Date.now(),lastSweep=0,lastRetention=0,current:Job|undefined;
  const server=createServer((request,response)=>{const healthy=request.url==='/health/live'||(ready&&!closing&&Date.now()-lastDatabase<60_000);response.writeHead(healthy?200:503,{'Content-Type':'application/json'});response.end(JSON.stringify({status:healthy?'ready':'unavailable',busy:!!current}));});
  const stop=()=>{closing=true;ready=false;};process.on('SIGTERM',stop);process.on('SIGINT',stop);
  await new Promise<void>(done=>server.listen(Number(env.NETFORGE_DISPATCHER_PORT??4002),env.NETFORGE_DISPATCHER_BIND??'127.0.0.1',done));
  try{
    const role=(await pool.query<{rolsuper:boolean;rolbypassrls:boolean}>('SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user')).rows[0];
    if(!role||role.rolsuper||role.rolbypassrls)throw new Error('The dispatcher must not bypass database policies.');
    const build=await registerCurrentImage();await pool.query('SELECT register_grading_build($1)',[build]);ready=true;
    while(!closing){
      const token=randomUUID();
      try{
        if(Date.now()-lastSweep>=15_000){await reapExpiredGradingContainers();lastSweep=Date.now();}
        if(Date.now()-lastRetention>=60_000){lastRetention=Date.now();try{const result=await retention.run();process.stdout.write(JSON.stringify({event:'retention_checked',...result})+'\n');}catch{process.stderr.write(JSON.stringify({event:'retention_retry_pending'})+'\n');}}
        current=(await pool.query<Job>('SELECT * FROM claim_grading_job($1)',[token])).rows[0];lastDatabase=Date.now();
        if(!current){await new Promise(done=>setTimeout(done,1000));continue;}
        const job=current,controller=new AbortController();let beating=false;
        const heartbeat=setInterval(()=>{if(beating)return;beating=true;void pool.query<{ok:boolean}>('SELECT heartbeat_grading_job($1,$2,$3,$4) AS ok',[job.tenant_id,job.id,job.generation,token]).then(result=>{lastDatabase=Date.now();if(!result.rows[0]?.ok)controller.abort();}).catch(()=>controller.abort()).finally(()=>{beating=false;});},10_000);
        try{
          const input=await readArtifact({artifactRoot:root},job.tenant_id,job.input_digest);
          const result=await runGradingContainer(job.engine_build,input,{signal:controller.signal,onStatic:async grade=>{
            const saved=await pool.query<{ok:boolean}>('SELECT save_static_grade($1,$2,$3,$4,$5,$6) AS ok',[job.tenant_id,job.id,job.generation,token,job.input_digest,grade]);
            if(!saved.rows[0]?.ok)throw new Error('Lease lost');
          }});
          const finished=await pool.query<{ok:boolean}>('SELECT finish_grading_job($1,$2,$3,$4,$5,$6,$7,$8) AS ok',[job.tenant_id,job.id,job.generation,token,job.input_digest,result.result,result.review,result.failure]);
          lastDatabase=Date.now();process.stdout.write(JSON.stringify({event:finished.rows[0]?.ok?'grading_finished':'stale_grading_discarded',job:job.id,generation:job.generation,review:result.review})+'\n');
        }finally{clearInterval(heartbeat);}
      }catch{process.stderr.write(JSON.stringify({event:'grading_retry_pending',job:current?.id??null})+'\n');await new Promise(done=>setTimeout(done,2000));}
      finally{current=undefined;}
    }
  }finally{ready=false;await retention.close();await new Promise<void>(done=>server.close(()=>done()));await pool.end();process.off('SIGTERM',stop);process.off('SIGINT',stop);}
}
if(process.argv[1]&&fileURLToPath(import.meta.url)===resolve(process.argv[1])){
  startDispatcher().catch(()=>{process.stderr.write('The grading dispatcher could not start. Check its database role, artifact volume and installed grader image.\n');process.exitCode=1;});
}
