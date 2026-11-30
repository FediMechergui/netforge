import {randomUUID} from 'node:crypto';
import type {Transaction,TenantIdentity} from '../db.ts';
import type {AssignmentRow} from '../assignments.ts';
import type {WorkspaceRow} from '../workspaces.ts';
import {schoolSettings,type AnalyticsKind} from './settings.ts';
import type {CommandError} from './commands.ts';

export interface LearningScope {assignment:AssignmentRow;workspace:WorkspaceRow}
async function collectionSubject(tx:Transaction,actor:TenantIdentity,scope:LearningScope,kind:AnalyticsKind,userId=actor.userId){
  const settings=await schoolSettings(tx,actor,true);
  if(!settings.analytics||!settings.analyticsEvents.includes(kind))return null;
  const eligible=await tx.query(`SELECT 1 FROM enrollments e JOIN memberships m ON m.tenant_id=e.tenant_id AND m.user_id=e.user_id
    JOIN users u ON u.id=e.user_id WHERE e.tenant_id=$1 AND e.class_id=$2 AND e.user_id=$3 AND e.state='active' AND e.role='student' AND m.state='active' AND u.state='active'`,[actor.tenantId,scope.assignment.class_id,userId]);
  if(!eligible.rowCount)return null;
  await tx.query('INSERT INTO learning_preferences(tenant_id,user_id) VALUES($1,$2) ON CONFLICT DO NOTHING',[actor.tenantId,userId]);
  const preferences=(await tx.query<{enabled:boolean}>('SELECT enabled FROM learning_preferences WHERE tenant_id=$1 AND user_id=$2 FOR SHARE',[actor.tenantId,userId])).rows[0];
  if(!preferences?.enabled)return null;
  await tx.query('INSERT INTO learning_subjects(tenant_id,id,user_id) VALUES($1,$2,$3) ON CONFLICT(tenant_id,user_id) DO NOTHING',[actor.tenantId,randomUUID(),userId]);
  return (await tx.query<{id:string}>('SELECT id FROM learning_subjects WHERE tenant_id=$1 AND user_id=$2',[actor.tenantId,userId])).rows[0]!.id;
}
async function insertEvent(tx:Transaction,actor:TenantIdentity,scope:LearningScope,subject:string,kind:Exclude<AnalyticsKind,'outcome'>,key:string,label='',amount=1,error:CommandError|null=null){
  const result=await tx.query(`INSERT INTO learning_events(tenant_id,subject_id,class_id,assignment_id,workspace_id,lab_revision_id,source_key,kind,label,amount,error_code)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT(tenant_id,subject_id,source_key) DO NOTHING RETURNING id`,[actor.tenantId,subject,scope.assignment.class_id,scope.assignment.id,scope.workspace.id,scope.workspace.lab_revision_id,key,kind,label,amount,error]);
  return !!result.rowCount;
}
/** Call only after authorizing the workspace; institutional and individual choices serialize against collection. */
export async function recordLearningEvent(tx:Transaction,actor:TenantIdentity,scope:LearningScope,kind:Exclude<AnalyticsKind,'outcome'>,key:string,label='',error:CommandError|null=null){
  if(scope.assignment.can_manage)return false;
  const subject=await collectionSubject(tx,actor,scope,kind);if(!subject)return false;
  if(kind==='command'){
    await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['learning-command:'+actor.tenantId+':'+subject]);
    const count=await tx.query<{n:number}>("SELECT count(*)::integer AS n FROM (SELECT 1 FROM learning_events WHERE tenant_id=$1 AND subject_id=$2 AND kind='command' AND occurred_at>=now()-interval '1 hour' LIMIT 10000) recent",[actor.tenantId,subject]);
    if(count.rows[0]!.n>=10000)return false;
  }
  return insertEvent(tx,actor,scope,subject,kind,key,label,1,error);
}
export async function recordLearningAttempt(tx:Transaction,actor:TenantIdentity,scope:LearningScope,submission:string,participants:string[]){
  for(const userId of [...participants].sort()){
    const subject=await collectionSubject(tx,actor,scope,'outcome',userId);if(!subject)continue;
    await tx.query(`INSERT INTO learning_attempts(tenant_id,subject_id,submission_id,class_id,assignment_id,lab_revision_id,shared)
      VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING`,[actor.tenantId,subject,submission,scope.assignment.class_id,scope.assignment.id,scope.workspace.lab_revision_id,participants.length>1||!participants.includes(actor.userId)]);
  }
}
/** Server wall time bounds credit, including multiple tabs. A first pulse and gaps over 45s earn no time. */
export async function recordActiveTime(tx:Transaction,actor:TenantIdentity,scope:LearningScope){
  const {workspace,assignment}=scope,now=Date.now();
  if(assignment.can_manage||workspace.frozen||workspace.lab_revision_id!==assignment.lab_revision_id||assignment.archived||assignment.class_archived||assignment.policy.opensAt&&now<Date.parse(assignment.policy.opensAt)||assignment.policy.closesAt&&now>=Date.parse(assignment.policy.closesAt)||assignment.policy.timeLimitMinutes&&now>=new Date(workspace.created_at).getTime()+assignment.policy.timeLimitMinutes*60000)return {collected:false,seconds:0};
  const subject=await collectionSubject(tx,actor,scope,'active-time');if(!subject)return {collected:false,seconds:0};
  const started=await tx.query('INSERT INTO learning_clocks(tenant_id,subject_id,received_at) VALUES($1,$2,clock_timestamp()) ON CONFLICT DO NOTHING RETURNING subject_id',[actor.tenantId,subject]);
  if(started.rowCount)return {collected:true,seconds:0};
  const previous=(await tx.query<{received_at:Date;now:Date}>('SELECT received_at,clock_timestamp() AS now FROM learning_clocks WHERE tenant_id=$1 AND subject_id=$2 FOR UPDATE',[actor.tenantId,subject])).rows[0]!;
  const elapsed=(previous.now.getTime()-previous.received_at.getTime())/1000;
  if(elapsed<10)return {collected:true,seconds:0};
  const seconds=elapsed<=45?Math.min(30,Math.floor(elapsed)):0;
  await tx.query('UPDATE learning_clocks SET received_at=$3 WHERE tenant_id=$1 AND subject_id=$2',[actor.tenantId,subject,previous.now]);
  if(seconds)await insertEvent(tx,actor,scope,subject,'active-time','active:'+Math.floor(previous.now.getTime()/1000),'',seconds);
  return {collected:true,seconds};
}
