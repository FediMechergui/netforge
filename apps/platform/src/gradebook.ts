import type { Transaction,TenantIdentity } from './db.ts';
import type { PlatformConfig } from './config.ts';
import type { LabContent } from './content-schema.ts';
import { assignmentAccess,type AssignmentRow } from './assignments.ts';
import { getSubmission } from './submissions.ts';
import { assessmentTime } from './assessment-schema.ts';
import { ApiError } from './errors.ts';

/** One score-selection implementation for the gradebook and learner-authorized legacy LMS return. */
export async function selectedAttempts(tx:Transaction,actor:TenantIdentity,config:PlatformConfig,assignment:AssignmentRow,userId:string,cache=new Map<string,LabContent>()){
  if(!assignment.can_manage&&userId!==actor.userId)throw new ApiError(403,'grade_owner','Only your own reviewed score can be returned.');
  let selected:Awaited<ReturnType<typeof getSubmission>>|undefined,attempts=0,pending=0,cursor:string|undefined;
  do{
    const page=await tx.query<{id:string}>(`SELECT s.id FROM submissions s WHERE s.tenant_id=$1 AND s.assignment_id=$2
      AND EXISTS(SELECT 1 FROM submission_participants p WHERE p.tenant_id=s.tenant_id AND p.submission_id=s.id AND p.user_id=$3)
      AND ($4::uuid IS NULL OR s.id>$4) ORDER BY s.id LIMIT 25`,[actor.tenantId,assignment.id,userId,cursor??null]);
    for(const row of page.rows){
      const attempt=await getSubmission(tx,actor,config,row.id,{summary:true,contentCache:cache});attempts++;
      if(attempt.score?.percent==null)pending++;
      const newer=!selected||assessmentTime(attempt.submitted_at)>assessmentTime(selected.submitted_at)||(assessmentTime(attempt.submitted_at)===assessmentTime(selected.submitted_at)&&(attempt.attempt>selected.attempt||attempt.attempt===selected.attempt&&attempt.id>selected.id));
      const best=selected?.score?.percent??-1,value=attempt.score?.percent??-1;
      if(!selected||(assignment.policy.scoreSelection==='latest'?newer:value>best||(value===best&&newer)))selected=attempt;
    }
    cursor=page.rows.length===25?page.rows.at(-1)!.id:undefined;
  }while(cursor);
  return {attempts,pending,selected:selected?{id:selected.id,attempt:selected.attempt,submitted_at:selected.submitted_at,status:selected.status,score:selected.score,tasks:selected.tasks,objectives:selected.objectives}:null};
}

/** Roster pages include learners with no attempt. Selection uses accepted attempts and their recorded scoring policy. */
export async function assignmentGradebook(tx:Transaction,actor:TenantIdentity,config:PlatformConfig,id:string,limit:number,after?:string){
  const assignment=await assignmentAccess(tx,actor,id,true);
  const roster=await tx.query<{user_id:string;display_name:string;state:string}>(`SELECT e.user_id,u.display_name,e.state FROM enrollments e JOIN users u ON u.id=e.user_id
    WHERE e.tenant_id=$1 AND e.class_id=$2 AND e.role='student' AND ($3::uuid IS NULL OR e.user_id>$3) ORDER BY e.user_id LIMIT $4`,[actor.tenantId,assignment.class_id,after??null,limit+1]);
  const cache=new Map<string,LabContent>(),items=[];
  for(const student of roster.rows.slice(0,limit)){
    items.push({...student,...await selectedAttempts(tx,actor,config,assignment,student.user_id,cache)});
  }
  return {assignment:{id:assignment.id,title:assignment.title,scoreSelection:assignment.policy.scoreSelection},items,next:roster.rows.length>limit?items.at(-1)!.user_id:null};
}
