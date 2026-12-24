import { z } from 'zod';
import { uuidSchema } from './http.ts';
import type { LabTrafficTrial } from '../../../packages/engine/src/contracts/scenario.js';

const date=z.string().datetime({offset:true}).nullable().default(null);
const assignmentFields=z.object({
  title:z.string().trim().min(1).max(160),labRevisionId:uuidSchema,
  opensAt:date,dueAt:date,closesAt:date,
  attemptLimit:z.number().int().min(1).max(100).default(3),
  hintsEnabled:z.boolean().default(true),liveFeedback:z.boolean().default(true),
  feedback:z.enum(['immediate','after-close','manual']).default('immediate'),feedbackReleased:z.boolean().default(false),
  timeLimitMinutes:z.number().int().min(1).max(1440).nullable().default(null),
  scoreSelection:z.enum(['highest','latest']).default('highest'),partialCredit:z.boolean().default(false),
  attemptPenaltyPercent:z.number().min(0).max(100).default(0),latePenaltyPercent:z.number().min(0).max(100).default(0),timeBonusPercent:z.number().min(0).max(20).default(0),
  archived:z.boolean().default(false),
}).strict();
export const assignmentSchema=assignmentFields.superRefine((value,context)=>{
  if(value.opensAt&&value.dueAt&&Date.parse(value.opensAt)>Date.parse(value.dueAt))context.addIssue({code:'custom',path:['dueAt'],message:'The due time must follow the opening time.'});
  if(value.closesAt&&((value.dueAt&&Date.parse(value.closesAt)<Date.parse(value.dueAt))||(value.opensAt&&Date.parse(value.closesAt)<Date.parse(value.opensAt))))context.addIssue({code:'custom',path:['closesAt'],message:'The close time must follow the opening and due times.'});
  if(value.feedback==='after-close'&&!value.closesAt)context.addIssue({code:'custom',path:['closesAt'],message:'A close time is required for delayed feedback.'});
  if(value.timeBonusPercent&&!value.timeLimitMinutes)context.addIssue({code:'custom',path:['timeLimitMinutes'],message:'Set a timed limit before awarding a time bonus.'});
});
export type AssignmentPolicy=z.infer<typeof assignmentSchema>;
export const workspaceSaveSchema=z.object({topology:z.unknown(),evidence:z.unknown().optional(),responses:z.record(z.string().min(1).max(100),z.string().max(12000)).refine(v=>Object.keys(v).length<=100,'Too many rubric responses.').optional()}).strict();
export const submissionSchema=z.object({workspaceId:uuidSchema,workspaceRevision:z.number().int().positive()}).strict();
export const gradeReviewSchema=z.object({reason:z.string().trim().min(8).max(4000),
  manualScores:z.array(z.object({criterion:z.string().min(1).max(100),points:z.number().min(0).max(1000),feedback:z.string().max(4000).default('')}).strict()).max(100),
  overridePercent:z.number().min(0).max(100).nullable().default(null),
}).strict();
export const regradeSchema=z.object({labRevisionId:uuidSchema.optional(),reason:z.string().trim().min(8).max(4000)}).strict();

export interface GradeTask {task:string;pass:boolean;points:number;assertions:{index:number;pass:boolean;detail?:string;status?:string;trial?:LabTrafficTrial}[];status?:string;misconception?:string}
export interface AutomaticGrade {score:number;total:number;results:GradeTask[];notGradableHeadless?:number;review?:boolean;evidence?:unknown}
export interface ScoreResult {automaticPoints:number;manualPoints:number;totalPoints:number;hintPenalty:number;attemptPenalty:number;latePenalty:number;timeBonus:number;percent:number|null;needsReview:boolean}
/** pg returns Date objects; parsing their display string would discard milliseconds. */
export const assessmentTime=(value:string|Date):number=>value instanceof Date?value.getTime():Date.parse(value);
/** Pure scoring of the recorded policy and timestamps. A later policy edit never rewrites an accepted attempt. */
export function calculateScore(input:{grade:AutomaticGrade|null;automaticTasks:readonly {id:string;points:number}[];manualRubric:readonly {id:string;points:number}[];manualScores:readonly {criterion:string;points:number}[];overridePercent:number|null;hintPenalty:number;attempt:number;policy:AssignmentPolicy;startedAt:string;submittedAt:string}):ScoreResult {
  const {grade,policy}=input;
  const manualTotal=input.manualRubric.reduce((n,t)=>n+t.points,0);
  const automaticTotal=input.automaticTasks.reduce((n,t)=>n+t.points,0);
  const totalPoints=automaticTotal+manualTotal;
  const missingManual=input.manualRubric.some(r=>!input.manualScores.some(s=>s.criterion===r.id));
  const runtimePending=!!grade&&(!!grade.review||!!grade.notGradableHeadless||grade.results.some(r=>r.status==='needs-review'||r.assertions.some(a=>a.status)));
  const automaticPoints=grade?(policy.partialCredit?input.automaticTasks.reduce((n,task)=>{const result=grade.results.find(t=>t.task===task.id);return n+(result?.assertions.length?task.points*result.assertions.filter(a=>a.pass&&!a.status).length/result.assertions.length:0);},0):grade.score):0;
  const manualPoints=input.manualRubric.reduce((n,r)=>n+Math.min(r.points,Math.max(0,input.manualScores.find(s=>s.criterion===r.id)?.points??0)),0);
  const hintPenalty=Math.max(0,input.hintPenalty),attemptPenalty=totalPoints*policy.attemptPenaltyPercent/100*Math.max(0,input.attempt-1);
  const latePenalty=policy.dueAt&&assessmentTime(input.submittedAt)>Date.parse(policy.dueAt)?totalPoints*policy.latePenaltyPercent/100:0;
  const elapsed=Math.max(0,assessmentTime(input.submittedAt)-assessmentTime(input.startedAt));
  const timeBonus=policy.timeLimitMinutes?totalPoints*policy.timeBonusPercent/100*Math.max(0,1-elapsed/(policy.timeLimitMinutes*60_000)):0;
  const needsReview=!grade||missingManual||runtimePending;
  const calculated=totalPoints>0?Math.max(0,Math.min(100,(automaticPoints+manualPoints-hintPenalty-attemptPenalty-latePenalty+timeBonus)/totalPoints*100)):0;
  return {automaticPoints,manualPoints,totalPoints,hintPenalty,attemptPenalty,latePenalty,timeBonus,percent:input.overridePercent??(needsReview?null:Math.round(calculated*100)/100),needsReview:input.overridePercent===null&&needsReview};
}
