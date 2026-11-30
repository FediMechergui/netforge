/** Persistent, JSON-only contracts for a contained simulated security range. */
import type {SimTime} from './time.js';

export type RangeRole = 'red' | 'blue' | 'purple' | 'instructor';
export interface RangeActor {id:string; role:RangeRole; devices:readonly string[]}
export interface RangeTarget {device:string; label:string; actions:readonly string[]; principals:Readonly<Record<string,string>>}
export interface RangeDefinition {
  format:'netforge.range/1'; id:string; scopeVersion:number; title:string; purpose:string;
  actors:readonly RangeActor[]; targets:readonly RangeTarget[];
  /** Published default identity for learner work; classroom overrides require server authorization. */
  learnerActor:string;
  duration:SimTime; maxActions:number; maxConcurrent:number;
}
export interface RangeEvidence {at:SimTime; action:number; device:string; kind:string; message:string; visibility:'public'|'actor'|RangeRole; actor?:string}
export interface RangeAction {
  id:number; actor:string; family:string; source:string; target:string; startedAt:SimTime;
  status:'running'|'succeeded'|'failed'|'cancelled'|'timed-out'; reason:string; steps:number; nextAt?:SimTime; endedAt?:SimTime;
  /** Final simulated working directory for endpoint commands, visible with the owning actor's action. */
  cwd?:string;
}
export interface RangeCheckpoint {
  format:'netforge.range-state/1'; definition:RangeDefinition; startedAt:SimTime; at:SimTime;
  nextId:number; actions:readonly RangeAction[]; evidence:readonly RangeEvidence[];
  accepted:readonly string[]; paused:boolean; droppedEvidence:number;
  /** Each trusted driver validates its own pending state before restoring it. */
  pending:readonly {action:number; state:unknown}[];
}
export interface RangeView {
  id:string; title:string; at:SimTime; startedAt:SimTime; duration:SimTime; role:RangeRole;
  scopeAccepted:boolean; paused:boolean; targets:readonly {device:string; label:string}[];
  actions:readonly RangeAction[]; evidence:readonly RangeEvidence[]; droppedEvidence:number;
}
