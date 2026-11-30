import type { Topology,SimJournal,JournalPosition } from '@netforge/engine';
import type { StudioContent } from './content-types';

export interface AssignmentPolicy {
  title:string;labRevisionId:string;opensAt:string|null;dueAt:string|null;closesAt:string|null;attemptLimit:number;
  hintsEnabled:boolean;liveFeedback:boolean;feedback:'immediate'|'after-close'|'manual';feedbackReleased:boolean;
  timeLimitMinutes:number|null;scoreSelection:'highest'|'latest';partialCredit:boolean;
  attemptPenaltyPercent:number;latePenaltyPercent:number;timeBonusPercent:number;archived:boolean;
}
export interface Assignment {id:string;class_id:string;title:string;lab_revision_id:string;policy:AssignmentPolicy;revision:number;archived:boolean;can_manage:boolean;engine_build:string;class_archived:boolean}
export interface StudentLab {title:string;instructions:string;labType:StudioContent['labType'];initial:Topology;estimatedMinutes:number;difficulty:string;
  sharedRequired?:boolean;
  objectives:StudioContent['objectives'];taskObjectives:StudioContent['taskObjectives'];attachments:StudioContent['attachments'];manualRubric:StudioContent['manualRubric'];
  tasks:{id:string;title:string;description:string;points:number;dependsOn:string[]}[];hints:{id:string;task:string;penalty:number}[];
}
export interface WorkspaceEvidence {journal:SimJournal;at:JournalPosition;topology:Topology}
export interface Workspace {id:string;assignment_id:string;lab_revision_id:string;owner_id:string;engine_build:string;revision:number;frozen:boolean;created_at:string;updated_at:string;can_edit:boolean;
  shared_runtime?:boolean;
  assignment:Assignment;content:{topology:Topology;evidence?:WorkspaceEvidence;responses?:Record<string,string>};hints:{hint_id:string;penalty:number}[];
}
export interface Score {automaticPoints:number;manualPoints:number;totalPoints:number;hintPenalty:number;attemptPenalty:number;latePenalty:number;timeBonus:number;percent:number|null;needsReview:boolean}
export interface TaskOutcome {id:string;title:string;points:number;total:number;pending:boolean;objectives:string[]}
export interface ObjectiveOutcome {id:string;description:string;points:number;total:number;pending:boolean}
export interface SubmissionSummary {id:string;workspace_id:string;owner_id:string;display_name:string;attempt:number;submitted_at:string;status:'queued'|'leased'|'complete'|'review'}
export interface Submission extends SubmissionSummary {assignment_id:string;lab_revision_id:string;engine_build:string;revision:number;can_manage:boolean;feedback_visible:boolean;failure_code?:string|null;policy?:AssignmentPolicy;
  responses?:Record<string,string>;
  score?:Score;manualRubric?:StudioContent['manualRubric'];tasks?:TaskOutcome[];objectives?:ObjectiveOutcome[];
  review?:{manual_scores:{criterion:string;points:number;feedback:string}[];override_percent:string|null;reason:string;created_at:string}|null;
  grade?:{score:number;total:number;review?:boolean;evidence?:unknown;results:{task:string;pass:boolean;points:number;status?:string;misconception?:string;assertions:{index:number;pass:boolean;detail?:string;status?:string}[]}[]}|null;
}
export interface GradebookRow {user_id:string;display_name:string;state:string;attempts:number;pending:number;selected:{id:string;attempt:number;submitted_at:string;status:string;score:Score;tasks:TaskOutcome[];objectives:ObjectiveOutcome[]}|null}
export interface GradebookPage {assignment:{id:string;title:string;scoreSelection:'highest'|'latest'};items:GradebookRow[];next:string|null}
export interface PracticeCheck {id:string;workspace_id:string;workspace_revision:number;status:SubmissionSummary['status'];grade:Submission['grade']}

export const defaultPolicy:AssignmentPolicy={title:'',labRevisionId:'',opensAt:null,dueAt:null,closesAt:null,attemptLimit:3,hintsEnabled:true,liveFeedback:true,feedback:'immediate',feedbackReleased:false,timeLimitMinutes:null,scoreSelection:'highest',partialCredit:false,attemptPenaltyPercent:0,latePenaltyPercent:0,timeBonusPercent:0,archived:false};
export const assessmentMessage=(error:unknown)=>error instanceof Error?error.message:'The classroom could not complete this action.';
export function downloadSchoolFile(name:string,value:unknown,type='application/json'){
  const url=URL.createObjectURL(new Blob([typeof value==='string'?value:JSON.stringify(value,null,2)],{type}));
  const a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
