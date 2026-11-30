import type {LabDocument} from '../../../packages/engine/src/contracts/lab-document.js';
import type {LabContent} from './content-schema.ts';
import {calculateScore,type AutomaticGrade,type AssignmentPolicy} from './assessment-schema.ts';

export interface ProjectedReview {manual_scores:{criterion:string;points:number;feedback:string}[];override_percent:string|null}
export function projectAssessment(content:Pick<LabContent,'document'|'objectives'|'taskObjectives'|'manualRubric'>,submission:{policy:AssignmentPolicy;hint_penalty:number;attempt:number;started_at:string;submitted_at:string},grade:AutomaticGrade|null,review?:ProjectedReview){
  const document=content.document as LabDocument;
  const score=calculateScore({grade,automaticTasks:document.tasks,manualRubric:content.manualRubric,manualScores:review?.manual_scores??[],overridePercent:review?.override_percent==null?null:Number(review.override_percent),hintPenalty:submission.hint_penalty,attempt:submission.attempt,policy:submission.policy,startedAt:submission.started_at,submittedAt:submission.submitted_at});
  const automatic=document.tasks.map(task=>{
    const checked=grade?.results.find(r=>r.task===task.id),pending=!checked||!!checked.status||checked.assertions.some(a=>!!a.status);
    const points=submission.policy.partialCredit&&checked?.assertions.length?task.points*checked.assertions.filter(a=>a.pass&&!a.status).length/checked.assertions.length:checked?.pass?task.points:0;
    return {id:task.id,title:task.title,points:Math.round(points*100)/100,total:task.points,pending,objectives:content.taskObjectives?.[task.id]??[]};
  });
  const manual=content.manualRubric.map(r=>{const scored=review?.manual_scores.find(s=>s.criterion===r.id);return {id:r.id,title:r.title,points:scored?.points??0,total:r.points,pending:!scored,objectives:r.objective?[r.objective]:[]};});
  const tasks=[...automatic,...manual];
  const objectives=content.objectives.map(objective=>{const linked=tasks.filter(t=>t.objectives.includes(objective.id));return {...objective,points:linked.reduce((n,t)=>n+t.points,0),total:linked.reduce((n,t)=>n+t.total,0),pending:linked.some(t=>t.pending)};});
  return {score,tasks,objectives};
}
