/** Scope, roles and finite scheduling. Drivers are trusted simulator modules, never uploaded code. */
import {assertSimTime,type SimTime} from '../contracts/time.js';
import type {EndpointResult} from '../contracts/security.js';
import type {RangeRole,RangeAction,RangeDefinition,RangeEvidence,RangeCheckpoint,RangeView} from '../contracts/security-range.js';
import {parseRangeDefinition,parseRangeCheckpoint,rangeInputBudget,RANGE_EVIDENCE_CHARS} from './range-schema.js';
export type * from '../contracts/security-range.js';
export {parseRangeDefinition,rangeInputBudget} from './range-schema.js';

export interface RangeContext {readonly now:SimTime;readonly action:Readonly<RangeAction>;readonly principal:string|undefined}
export interface RangeStep {evidence?:readonly Omit<RangeEvidence,'at'|'action'>[];nextAt?:SimTime;finished?:{success:boolean;reason:string;cwd?:string}}
export interface RangeDriver {
  readonly family:string;readonly roles:readonly RangeRole[];
  validate(input:unknown):unknown;
  start(context:RangeContext,input:unknown):RangeStep;
  step(context:RangeContext):RangeStep;
  /** Must cancel all driver-owned timers and pending simulated network work. Called for every termination. */
  close(context:RangeContext):void;
  /** Required for a driver with pending work in a saved world; never rerun start() during restoration. */
  checkpoint?(context:RangeContext):unknown;
  validateCheckpoint?(context:RangeContext,value:unknown):unknown;
  restore?(context:RangeContext,state:unknown):void;
}
const copy=<T>(value:T):T=>JSON.parse(JSON.stringify(value)) as T;
const compare=(a:string,b:string)=>a<b?-1:a>b?1:0;

/** The actor identifier comes from the caller's assigned exercise identity, not a role supplied with an action. */
export class SecurityRange {
  readonly definition:RangeDefinition;
  private now:SimTime=0;
  private nextId=1;
  private actions:RangeAction[]=[];
  private evidence:RangeEvidence[]=[];
  private accepted=new Set<string>();
  private drivers:Map<string,RangeDriver>;
  private paused=false;
  private droppedEvidence=0;
  private evidenceCharacters=0;
  private startedAt:SimTime;
  constructor(value:unknown,devices:readonly string[],drivers:readonly RangeDriver[],at:SimTime=0){
    assertSimTime(at);this.startedAt=at;this.now=at;
    this.drivers=new Map(drivers.map(d=>[d.family,d]));if(this.drivers.size!==drivers.length)throw new Error('Duplicate range driver.');
    this.definition=deepFreeze(parseRangeDefinition(value,devices,[...this.drivers.keys()]));
    assertSimTime(at+this.definition.duration,'Range deadline');
  }
  checkpoint():RangeCheckpoint{
    const pending=this.actions.filter(a=>a.status==='running').map(action=>{
      const driver=this.drivers.get(action.family)!;
      if(!driver.checkpoint||!driver.validateCheckpoint||!driver.restore)throw new Error(`The ${action.family} action cannot be saved while running.`);
      const state=driver.checkpoint(this.context(action));rangeInputBudget(state);
      return {action:action.id,state:driver.validateCheckpoint(this.context(action),state)};
    });
    return copy({format:'netforge.range-state/1',definition:this.definition,startedAt:this.startedAt,at:this.now,nextId:this.nextId,actions:this.actions,evidence:this.evidence,accepted:[...this.accepted].sort(compare),paused:this.paused,droppedEvidence:this.droppedEvidence,pending});
  }
  static fromCheckpoint(value:unknown,devices:readonly string[],drivers:readonly RangeDriver[]):SecurityRange{
    const state=parseRangeCheckpoint(value,devices,drivers.map(d=>d.family)),runtime=new SecurityRange(state.definition,devices,drivers,state.startedAt);
    runtime.now=state.at;runtime.nextId=state.nextId;runtime.actions=copy([...state.actions]);runtime.evidence=copy([...state.evidence]);runtime.accepted=new Set(state.accepted);runtime.paused=state.paused;runtime.droppedEvidence=state.droppedEvidence;
    runtime.evidenceCharacters=state.evidence.reduce((sum,item)=>sum+JSON.stringify(item).length,0);
    for(const action of runtime.actions){const role=runtime.definition.actors.find(a=>a.id===action.actor)!.role;if(!runtime.permitted(runtime.drivers.get(action.family)!,role))throw new Error('Unauthorized checkpoint action role.');}
    // Parse every driver state before restoring any of them. An invalid import has no partial effects.
    const pending=state.pending.map(item=>{
      const action=runtime.actions.find(a=>a.id===item.action)!,driver=runtime.drivers.get(action.family)!,context=runtime.context(action),role=runtime.definition.actors.find(a=>a.id===action.actor)!.role;
      if(!runtime.permitted(driver,role)||!driver.validateCheckpoint||!driver.restore)throw new Error('Unavailable or unauthorized pending range action.');
      rangeInputBudget(item.state);return {driver,context,state:driver.validateCheckpoint(context,item.state)};
    });
    try{for(const item of pending)item.driver.restore!(item.context,item.state);}catch(error){runtime.dispose();throw error;}
    return runtime;
  }
  private permitted(driver:RangeDriver,role:RangeRole):boolean{return driver.roles.includes(role)||role==='instructor'||role==='purple'&&(driver.roles.includes('red')||driver.roles.includes('blue'));}
  /** Synchronize the facade clock without running an event still pending at this instant. */
  syncClock(at:SimTime):void{assertSimTime(at);const due=this.nextWakeAt();if(at<this.now||(due!==undefined&&due<at))throw new Error('Range clock would skip pending work.');this.now=at;}
  acceptScope(actor:string,version:number,confirmation:boolean):EndpointResult<void>{
    if(!this.definition.actors.some(a=>a.id===actor)||version!==this.definition.scopeVersion||confirmation!==true)return {ok:false,reason:'Accept the current simulated scope before using this range.'};
    this.accepted.add(actor);return {ok:true,value:undefined};
  }
  private context(action:RangeAction):RangeContext{return {now:this.now,action:copy(action),principal:this.definition.targets.find(t=>t.device===action.target)?.principals[action.actor]};}
  private close(action:RangeAction,status:Exclude<RangeAction['status'],'running'>,reason:string):void{
    try{this.drivers.get(action.family)!.close(this.context(action));}catch{status='failed';reason='The simulator action could not finish its cleanup.';}
    action.status=status;action.reason=reason.slice(0,1000);action.endedAt=this.now;delete action.nextAt;
  }
  private consume(action:RangeAction,step:RangeStep):void{
    if(step.evidence){
      if(step.evidence.length>32){this.close(action,'failed','The simulator action exceeded its evidence budget.');return;}
      for(const item of step.evidence){
        if(!this.definition.targets.some(t=>t.device===item.device)||item.kind.length>64||item.message.length>4000||!['public','actor','red','blue','purple','instructor'].includes(item.visibility)||(item.visibility==='actor'&&item.actor!==action.actor)){
          this.close(action,'failed','The simulator action returned invalid evidence.');return;
        }
      }
      for(const item of step.evidence){
        const evidence={...copy(item),at:this.now,action:action.id};this.evidence.push(evidence);this.evidenceCharacters+=JSON.stringify(evidence).length;
        while(this.evidence.length>4096||this.evidenceCharacters>RANGE_EVIDENCE_CHARS){this.evidenceCharacters-=JSON.stringify(this.evidence.shift()!).length;this.droppedEvidence++;}
      }
    }
    if(step.finished){
      if(step.nextAt!==undefined){this.close(action,'failed','The simulator action returned contradictory state.');return;}
      if(step.finished.cwd!==undefined){if(step.finished.cwd.length>512||/[\u0000-\u001f]/.test(step.finished.cwd)){this.close(action,'failed','The simulator returned an invalid directory.');return;}action.cwd=step.finished.cwd;}
      this.close(action,step.finished.success?'succeeded':'failed',step.finished.reason);return;
    }
    if(step.nextAt===undefined||!Number.isSafeInteger(step.nextAt)||step.nextAt<=this.now){this.close(action,'failed','The simulator action returned an invalid next time.');return;}
    action.nextAt=step.nextAt;
  }
  start(actorId:string,family:string,source:string,target:string,input:unknown):EndpointResult<number>{
    const actor=this.definition.actors.find(a=>a.id===actorId),scope=this.definition.targets.find(t=>t.device===target),driver=this.drivers.get(family);
    if(!actor||!this.accepted.has(actorId))return {ok:false,reason:'Accept the current simulated scope first.'};
    if(this.paused||this.now>=this.startedAt+this.definition.duration)return {ok:false,reason:'The range is paused or its time budget has ended.'};
    if(!actor.devices.includes(source)||!scope?.actions.includes(family)||!driver)return {ok:false,reason:'This source, target or action is outside the simulated scope.'};
    const permitted=this.permitted(driver,actor.role);
    if(!permitted)return {ok:false,reason:'This action is not permitted for the assigned exercise role.'};
    if(this.actions.length>=this.definition.maxActions||this.actions.filter(a=>a.status==='running').length>=this.definition.maxConcurrent)return {ok:false,reason:'The range action budget is full.'};
    let parsed:unknown;try{rangeInputBudget(input);parsed=driver.validate(input);}catch(error){return {ok:false,reason:error instanceof Error?error.message:'Invalid range input.'};}
    const action:RangeAction={id:this.nextId++,actor:actorId,family,source,target,startedAt:this.now,status:'running',reason:'',steps:1};this.actions.push(action);
    try{this.consume(action,driver.start(this.context(action),parsed));}catch{this.close(action,'failed','The simulator action failed to start.');}
    return {ok:true,value:action.id};
  }
  cancel(actorId:string,id:number):EndpointResult<void>{
    const actor=this.definition.actors.find(a=>a.id===actorId),action=this.actions.find(a=>a.id===id);
    if(!actor||!action||(actor.role!=='instructor'&&action.actor!==actorId))return {ok:false,reason:'Only the action owner or instructor can cancel it.'};
    if(action.status==='running')this.close(action,'cancelled','Cancelled by '+actorId+'.');return {ok:true,value:undefined};
  }
  setPaused(actorId:string,paused:boolean):EndpointResult<void>{
    if(this.definition.actors.find(a=>a.id===actorId)?.role!=='instructor')return {ok:false,reason:'Only the instructor can freeze the range.'};
    // Pause stops all pending work instead of leaving delayed effects to escape a classroom freeze.
    if(paused)for(const action of this.actions)if(action.status==='running')this.close(action,'cancelled','Cancelled when the instructor froze the range.');
    this.paused=paused;return {ok:true,value:undefined};
  }
  advance(at:SimTime):void{
    assertSimTime(at);if(at<this.now)throw new Error('Range time cannot move backwards.');
    const end=this.startedAt+this.definition.duration,until=Math.min(at,end);
    for(;;){
      const next=this.actions.filter(a=>a.status==='running'&&a.nextAt!==undefined&&a.nextAt<=until).sort((a,b)=>a.nextAt!-b.nextAt!||a.id-b.id)[0];if(!next)break;
      this.now=next.nextAt!;if(++next.steps>1024){this.close(next,'timed-out','The action exhausted its step budget.');continue;}
      try{this.consume(next,this.drivers.get(next.family)!.step(this.context(next)));}catch{this.close(next,'failed','The simulator action failed during its next step.');}
    }
    this.now=Math.max(this.now,until);if(at>=end)for(const action of this.actions)if(action.status==='running')this.close(action,'timed-out','The range time budget ended.');
    this.now=at;
  }
  nextWakeAt():SimTime|undefined{const times=this.actions.filter(a=>a.status==='running').map(a=>a.nextAt!).filter(t=>t!==undefined);return times.length?Math.min(this.startedAt+this.definition.duration,...times):undefined;}
  view(actorId:string):RangeView{
    const actor=this.definition.actors.find(a=>a.id===actorId);if(!actor)throw new Error('Unknown exercise actor.');const all=actor.role==='instructor'||actor.role==='purple';
    return copy({id:this.definition.id,title:this.definition.title,at:this.now,startedAt:this.startedAt,duration:this.definition.duration,role:actor.role,scopeAccepted:this.accepted.has(actorId),paused:this.paused,
      targets:this.definition.targets.map(t=>({device:t.device,label:t.label})).sort((a,b)=>compare(a.device,b.device)),actions:this.actions.filter(a=>all||a.actor===actorId),
      evidence:this.evidence.filter(e=>all||e.visibility==='public'||e.visibility===actor.role||(e.visibility==='actor'&&e.actor===actorId)),droppedEvidence:this.droppedEvidence});
  }
  cancelDevice(device:string):void{for(const action of this.actions)if(action.status==='running'&&(action.source===device||action.target===device))this.close(action,'cancelled','The source or target was powered off.');}
  dispose():void{for(const action of this.actions)if(action.status==='running')this.close(action,'cancelled','The range was reset.');this.paused=true;}
}
function deepFreeze<T>(value:T):T{if(value&&typeof value==='object'){Object.freeze(value);for(const v of Object.values(value))deepFreeze(v);}return value;}
