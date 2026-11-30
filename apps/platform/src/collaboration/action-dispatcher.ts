import type pg from 'pg';
import type { SessionIdentity } from '../sessions.ts';
import type { PlatformConfig } from '../config.ts';
import { withTenant } from '../db.ts';
import { ApiError } from '../errors.ts';
import { classActionSchema } from '../classroom-controls.ts';
import { parse } from '../http.ts';
import type { ClassroomRoom } from './room.ts';

interface ActionJob {id:string;tenant_id:string;workspace_id:string;action_id:string;lease_token:string;actor_id:string;session_hash:string;mfa:boolean;display_name:string;expires_at:Date;kind:string;reason:string;payload:unknown;receipt_sequence:string|null}
export function classroomQueueUrl(config:PlatformConfig,env:NodeJS.ProcessEnv=process.env){
  const value=env.NETFORGE_COLLABORATION_QUEUE_DATABASE_URL;
  if(!value&&config.production)throw new Error('Configure the classroom queue account.');
  const url=new URL(value??config.databaseUrl);if(!value){url.username='netforge_collaboration';url.password='netforge-local-collaboration';}
  if(url.username!=='netforge_collaboration'||(config.production&&(decodeURIComponent(url.password).length<24||/netforge-local|password|change-me/i.test(decodeURIComponent(url.password)))))throw new Error('Use the separate restricted classroom queue account.');return url.href;
}
export function startActionDispatcher(queue:pg.Pool,application:pg.Pool,acquire:(tenant:string,id:string,identity:SessionIdentity)=>Promise<ClassroomRoom>){
  let stopped=false,pending:Promise<void>|undefined,lastSuccess=Date.now();
  async function processOne(){
    const job=(await queue.query<ActionJob>('SELECT * FROM claim_classroom_action()')).rows[0];lastSuccess=Date.now();if(!job)return;
    const identity:SessionIdentity={userId:job.actor_id,sessionHash:job.session_hash,mfa:job.mfa,displayName:job.display_name,expiresAt:new Date(job.expires_at).toISOString(),csrf:''};
    let room:ClassroomRoom|undefined,status:'queued'|'complete'|'failed'='complete',result:unknown;
    const applied=()=>job.receipt_sequence!==null?Promise.resolve({sequence:job.receipt_sequence}):withTenant(application,identity,job.tenant_id,async tx=>(await tx.query('SELECT sequence FROM classroom_action_receipts WHERE tenant_id=$1 AND workspace_id=$2 AND id=$3',[job.tenant_id,job.workspace_id,job.id])).rows[0]);
    try{
      const previous=await applied();if(previous)result={sequence:Number(previous.sequence),recovered:true};
      else{const action=parse(classActionSchema,job.payload);room=await acquire(job.tenant_id,job.workspace_id,identity);result=await room.enqueue(()=>room!.instructorAction(identity,job.id,action));}
    }catch(error){
      // A server may stop after committing its command but before acknowledging the queue. Never apply it twice.
      const previous=await applied().catch(()=>undefined);
      if(previous)result={sequence:Number(previous.sequence),recovered:true};
      else{status=error instanceof ApiError&&['room_capacity','room_starting','room_busy','room_closed','room_lease_lost'].includes(error.code)?'queued':'failed';result={code:error instanceof ApiError?error.code:'classroom_action_failed',message:error instanceof ApiError?error.message:'The classroom action could not finish. Inspect the workspace before sending another action.'};}
    }finally{if(room&&!room.peers.size)await room.close();}
    await queue.query('SELECT finish_classroom_action($1,$2,$3,$4,$5)',[job.tenant_id,job.id,job.lease_token,status,result]);lastSuccess=Date.now();
  }
  const tick=()=>{if(stopped||pending)return;pending=processOne().catch(()=>{process.stderr.write('{"level":"error","event":"classroom_dispatch_failed"}\n');}).finally(()=>{pending=undefined;});};
  const timer=setInterval(tick,1000);timer.unref();tick();
  return {healthy:()=>Date.now()-lastSuccess<180_000,async close(){stopped=true;clearInterval(timer);await pending;}};
}
