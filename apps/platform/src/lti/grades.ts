import { createHash,randomUUID } from 'node:crypto';
import type pg from 'pg';
import { audit,transaction,type Transaction,type TenantIdentity,type Role } from '../db.ts';
import { ApiError,assertFound } from '../errors.ts';
import type { PlatformConfig } from '../config.ts';
import { assignmentAccess } from '../assignments.ts';
import { assignmentGradebook } from '../gradebook.ts';
import type { AssignmentPolicy } from '../assessment-schema.ts';
import { AGS,type LtiRegistration } from './types.ts';
import { serviceUrl,providerFetch } from './network.ts';
import { serviceToken } from './services.ts';
import { publicKeys } from './keys.ts';

interface Resource {tenant_id:string;id:string;assignment_id:string;registration_id:string;class_id:string;lineitem_url:string|null;scopes:string[];sync_by:string|null;sync_after:string|null}
interface Delivery {tenant_id:string;id:string;resource_id:string;user_id:string;created_by:string;payload:Record<string,unknown>;lineitem_url:string;attempts:number;lease_token:string}
export const gradesReleased=(policy:AssignmentPolicy)=>policy.feedback==='immediate'||policy.feedbackReleased||policy.feedback==='after-close'&&!!policy.closesAt&&Date.now()>=Date.parse(policy.closesAt);
export async function gradeResource(tx:Transaction,actor:TenantIdentity,id:string,delivery=true){
  const resource=assertFound((await tx.query<Resource>('SELECT r.*,c.registration_id,c.class_id FROM lti_resources r JOIN lti_contexts c ON c.tenant_id=r.tenant_id AND c.id=r.context_id WHERE r.tenant_id=$1 AND r.id=$2',[actor.tenantId,id])).rows[0]);
  const assignment=await assignmentAccess(tx,actor,resource.assignment_id,true),registration=assertFound((await tx.query<LtiRegistration>('SELECT * FROM lti_registrations WHERE tenant_id=$1 AND id=$2',[actor.tenantId,resource.registration_id])).rows[0]);
  if(delivery&&(!registration.enabled||!resource.lineitem_url||!resource.scopes.includes(AGS+'scope/score')))throw new ApiError(409,'lti_grades_unavailable','This LMS assignment needs an enabled connection and the score service scope. Open its resource link from the LMS with grade return enabled.');
  return {resource,assignment,registration};
}
export async function queueGradePage(tx:Transaction,actor:TenantIdentity,config:PlatformConfig,id:string,after?:string,retryFailed=false){
  const {resource,assignment,registration}=await gradeResource(tx,actor,id),empty={queued:0,retried:0,unchanged:0,pending:0,unmapped:0,next:null as string|null};
  if(!gradesReleased(assignment.policy))return {...empty,withheld:true};
  if(assignment.archived||assignment.class_archived)throw new ApiError(409,'assignment_archived','Restore this class and assignment before returning grades.');
  const lineitem=serviceUrl(config,registration,resource.lineitem_url),page=await assignmentGradebook(tx,actor,config,assignment.id,10,after),result={...empty,next:page.next,withheld:false};
  await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['lti-grade-queue:'+actor.tenantId]);
  let waiting=Number((await tx.query<{count:string}>("SELECT count(*) FROM lti_grade_deliveries WHERE tenant_id=$1 AND status IN ('queued','leased')",[actor.tenantId])).rows[0]!.count);
  for(const student of page.items){
    if(student.state!=='active')continue;
    const selected=student.selected;if(!selected||selected.score?.percent==null||selected.score.needsReview){result.pending++;continue;}
    const identity=(await tx.query<{subject:string}>(`SELECT i.subject FROM lti_identities i JOIN memberships m ON m.tenant_id=i.tenant_id AND m.user_id=i.user_id JOIN users u ON u.id=i.user_id WHERE i.tenant_id=$1 AND i.registration_id=$2 AND i.user_id=$3 AND m.state='active' AND u.state='active'`,[actor.tenantId,resource.registration_id,student.user_id])).rows[0];
    if(!identity){result.unmapped++;continue;}
    const fingerprint=createHash('sha256').update(JSON.stringify([selected.id,selected.score.percent,lineitem,identity.subject])).digest('hex');
    const previous=(await tx.query<{id:string;fingerprint:string;score_time:Date;status:string}>('SELECT id,fingerprint,score_time,status FROM lti_grade_deliveries WHERE tenant_id=$1 AND resource_id=$2 AND user_id=$3 ORDER BY score_time DESC LIMIT 1 FOR UPDATE',[actor.tenantId,id,student.user_id])).rows[0];
    if(previous?.fingerprint===fingerprint&&previous.status!=='superseded'){
      if(previous.status==='failed'&&retryFailed){if(waiting>=10000)throw new ApiError(409,'lti_queue_limit','Resolve pending deliveries before retrying more grades.');await tx.query("UPDATE lti_grade_deliveries SET status='queued',attempts=0,available_at=now(),last_error=NULL,created_by=$3 WHERE tenant_id=$1 AND id=$2",[actor.tenantId,previous.id,actor.userId]);result.retried++;waiting++;}
      else result.unchanged++;continue;
    }
    if(waiting>=10000)throw new ApiError(409,'lti_queue_limit','This school has 10,000 pending LMS grades. Resolve delivery failures before adding more.');
    const timestamp=new Date(Math.max(Date.now(),(previous?.score_time.getTime()??0)+1)).toISOString();
    const payload={userId:identity.subject,scoreGiven:selected.score.percent,scoreMaximum:100,activityProgress:'Completed',gradingProgress:'FullyGraded',timestamp};
    await tx.query("UPDATE lti_grade_deliveries SET status='superseded' WHERE tenant_id=$1 AND resource_id=$2 AND user_id=$3 AND status IN ('queued','failed')",[actor.tenantId,id,student.user_id]);
    await tx.query('INSERT INTO lti_grade_deliveries(tenant_id,id,resource_id,user_id,created_by,fingerprint,lineitem_url,score_time,payload) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',[actor.tenantId,randomUUID(),id,student.user_id,actor.userId,fingerprint,lineitem,timestamp,payload]);result.queued++;waiting++;
  }
  if(result.queued||result.retried)await audit(tx,actor,'lti.grades_queued',resource.assignment_id,{queued:result.queued,retried:result.retried});return result;
}
async function backgroundActor(tx:Transaction,tenant:string,user:string|null):Promise<TenantIdentity>{
  const row=(await tx.query<{role:Role}>("SELECT m.role FROM memberships m JOIN users u ON u.id=m.user_id WHERE m.tenant_id=$1 AND m.user_id=$2 AND m.state='active' AND u.state='active' AND m.role IN ('instructor','administrator')",[tenant,user])).rows[0];
  if(!row||!user)throw new ApiError(403,'lti_authorization_changed','The instructor’s school authorization changed.');
  return {tenantId:tenant,userId:user,role:row.role,sessionHash:'',mfa:false};
}
/** One queue item per call; the lease and the score timestamp survive process or network failure. */
export async function deliverOneGrade(pool:pg.Pool,config:PlatformConfig):Promise<boolean>{
  const lease=randomUUID(),job=(await pool.query<Delivery>('SELECT * FROM claim_lti_grade($1)',[lease])).rows[0];if(!job)return false;await publicKeys(pool);
  let status='delivered',failure:string|null=null,delay=0;
  try{
    await transaction(pool,async tx=>{
      await tx.query("SELECT set_config('netforge.tenant_id',$1,true)",[job.tenant_id]);const actor=await backgroundActor(tx,job.tenant_id,job.created_by);
      const {resource,registration,assignment}=await gradeResource(tx,actor,job.resource_id);
      if(!gradesReleased(assignment.policy)||resource.lineitem_url!==job.lineitem_url||assignment.archived||assignment.class_archived){status='superseded';failure='grade_withheld_or_replaced';return;}
      const identity=(await tx.query<{subject:string}>(`SELECT i.subject FROM lti_identities i JOIN enrollments e ON e.tenant_id=i.tenant_id AND e.user_id=i.user_id JOIN memberships m ON m.tenant_id=i.tenant_id AND m.user_id=i.user_id JOIN users u ON u.id=i.user_id WHERE i.tenant_id=$1 AND i.registration_id=$2 AND i.user_id=$3 AND e.class_id=$4 AND e.state='active' AND m.state='active' AND u.state='active'`,[job.tenant_id,registration.id,job.user_id,resource.class_id])).rows[0];
      if(identity?.subject!==job.payload.userId){status='superseded';failure='lms_membership_changed';return;}
      const token=await serviceToken(tx,registration,AGS+'scope/score'),url=new URL(serviceUrl(config,registration,job.lineitem_url));url.pathname=url.pathname.replace(/\/$/,'')+'/scores';
      const response=await providerFetch(url.href,{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/vnd.ims.lis.v1.score+json'},body:JSON.stringify(job.payload)});await response.body?.cancel().catch(()=>{});
      if(!response.ok){failure='http_'+response.status;const retry=[408,429,500,502,503,504].includes(response.status);status=retry&&job.attempts<5?'queued':'failed';const seconds=Number(response.headers.get('Retry-After'));delay=Number.isFinite(seconds)&&seconds>0?Math.min(seconds,300):Math.min(300,5*2**job.attempts);}
    });
  }catch(error){failure=error instanceof ApiError?error.code==='not_found'?'lti_authorization_changed':error.code:'lti_delivery_error';status=error instanceof ApiError&&error.status<500?'failed':job.attempts<5?'queued':'failed';delay=Math.min(300,5*2**job.attempts);}
  await transaction(pool,async tx=>{
    await tx.query("SELECT set_config('netforge.tenant_id',$1,true)",[job.tenant_id]);
    await tx.query(`UPDATE lti_grade_deliveries SET status=$4,last_error=$5,available_at=now()+($6*interval '1 second'),delivered_at=CASE WHEN $4='delivered' THEN now() ELSE delivered_at END,lease_token=NULL,lease_until=NULL WHERE tenant_id=$1 AND id=$2 AND lease_token=$3 AND status='leased'`,[job.tenant_id,job.id,lease,status,failure,delay]);
  });return true;
}
export async function synchronizeOneGradePage(pool:pg.Pool,config:PlatformConfig):Promise<boolean>{
  const lease=randomUUID(),row=(await pool.query<Resource>('SELECT * FROM claim_lti_sync($1)',[lease])).rows[0];if(!row)return false;
  let next:string|null=null,error:string|null=null;
  try{next=await transaction(pool,async tx=>{await tx.query("SELECT set_config('netforge.tenant_id',$1,true)",[row.tenant_id]);const actor=await backgroundActor(tx,row.tenant_id,row.sync_by);return (await queueGradePage(tx,actor,config,row.id,row.sync_after??undefined)).next;});}
  catch(cause){error=cause instanceof ApiError?cause.code:'lti_sync_error';}
  await transaction(pool,async tx=>{await tx.query("SELECT set_config('netforge.tenant_id',$1,true)",[row.tenant_id]);await tx.query(`UPDATE lti_resources SET sync_after=$4,sync_error=$5,next_sync_at=now()+($6*interval '1 second'),sync_lease=NULL,sync_lease_until=NULL WHERE tenant_id=$1 AND id=$2 AND sync_lease=$3`,[row.tenant_id,row.id,lease,next,error,next?0:60]);});return true;
}
export function startLtiWorker(pool:pg.Pool,config:PlatformConfig){
  let stopped=false,running:Promise<void>|undefined;
  const tick=()=>{if(stopped||running)return;running=(async()=>{await synchronizeOneGradePage(pool,config);for(let i=0;i<5&&!stopped;i++)if(!await deliverOneGrade(pool,config))break;})().catch(()=>{process.stderr.write('{"level":"error","event":"lti_worker_retry"}\n');}).finally(()=>{running=undefined;});};
  const timer=setInterval(tick,2000);timer.unref();tick();return {async stop(){stopped=true;clearInterval(timer);await running;}};
}
