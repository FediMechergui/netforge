import type { LabDocument,LabTask,Topology,SimJournal,JournalPosition } from '@netforge/engine';

export interface StudioContent {
  document:LabDocument;solution?:Topology;
  solutionEvidence?:{journal:SimJournal;at:JournalPosition;topology:Topology};
  labType:'guided'|'build'|'troubleshoot'|'design'|'challenge'|'concept'|'cyber-range';
  objectives:{id:string;description:string}[];
  taskObjectives:Record<string,string[]>;
  manualRubric:{id:string;title:string;description:string;points:number;objective?:string}[];
  attachments:{title:string;url:string;alternative:string}[];
  hints:{id:string;task:string;text:string;penalty:number}[];
  difficulty:'beginner'|'intermediate'|'advanced';estimatedMinutes:number;
}
export interface LabDraft {id:string;title:string;author_id:string;draft:StudioContent;revision:number;archived:boolean;updated_at:string}
export interface LabSummary {id:string;title:string;revision:number;archived:boolean;published_revisions:number}
export interface PublishedLab {id:string;number:number;title:string;engine_build:string;published_at:string}
export interface DraftValidation {ready:boolean;issues:string[];warnings:string[];initial:{score:number;total:number};solution:{score:number;total:number}|null;manualPoints:number}
export interface Proposals {tasks:LabTask[];warnings:string[]}
