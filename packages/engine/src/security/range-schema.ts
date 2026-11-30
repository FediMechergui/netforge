import {z} from 'zod';
import {SEC} from '../contracts/time.js';
import type {RangeDefinition,RangeCheckpoint} from '../contracts/security-range.js';
export const RANGE_EVIDENCE_CHARS=1_048_576;

const id=z.string().min(1).max(100).regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/),time=z.number().int().min(1).max(3600*SEC);
const definition=z.object({format:z.literal('netforge.range/1'),id,scopeVersion:z.number().int().min(1).max(1_000_000),title:z.string().min(1).max(160),purpose:z.string().min(1).max(4000),
  actors:z.array(z.object({id,role:z.enum(['red','blue','purple','instructor']),devices:z.array(id).min(1).max(32)}).strict()).min(1).max(64),
  targets:z.array(z.object({device:id,label:z.string().min(1).max(160),actions:z.array(id).min(1).max(64),principals:z.record(id,id)}).strict()).min(1).max(100),
  learnerActor:id,duration:time,maxActions:z.number().int().min(1).max(1000),maxConcurrent:z.number().int().min(1).max(32),
}).strict();

/** Reject malformed or oversized JSON before handing it to any driver or schema. */
export function rangeInputBudget(value:unknown, checkpoint=false):void{
  let entries=0,text=0;const seen=new Set<object>();
  function visit(v:unknown,depth:number):void{
    if(++entries>(checkpoint?250_000:20_000)||depth>(checkpoint?16:12))throw new Error('Range input exceeds its structure budget.');
    if(typeof v==='string'){text+=v.length;if(text>(checkpoint?17_000_000:262144))throw new Error('Range input exceeds its text budget.');}
    if(typeof v==='number'&&!Number.isFinite(v))throw new Error('Range numbers must be finite.');
    if(v&&typeof v==='object'){
      if(seen.has(v))throw new Error('Range input cannot contain cycles.');seen.add(v);const descriptors=Object.getOwnPropertyDescriptors(v),keys=Object.keys(descriptors);
      if(keys.length>(checkpoint?8193:1001))throw new Error('Range input collection is too large.');
      for(const key of keys){text+=key.length;if(text>(checkpoint?17_000_000:262144))throw new Error('Range input exceeds its text budget.');const field=descriptors[key]!;if(field.get||field.set)throw new Error('Range input cannot contain accessors.');visit(field.value,depth+1);}seen.delete(v);
    }else if(!['undefined','string','number','boolean'].includes(typeof v)&&v!==null)throw new Error('Range input must be JSON data.');
  }
  visit(value,0);
}
export function parseRangeDefinition(value:unknown,devices:readonly string[],families:readonly string[]):RangeDefinition{
  rangeInputBudget(value);const range=definition.parse(value),known=new Set(devices),supported=new Set(families);
  const unique=(items:readonly string[])=>new Set(items).size===items.length;
  if(!unique(range.actors.map(a=>a.id))||!unique(range.targets.map(t=>t.device)))throw new Error('Duplicate range actor or target.');
  const actors=new Set(range.actors.map(a=>a.id));
  if(!range.actors.some(a=>a.id===range.learnerActor&&a.role!=='instructor'))throw new Error('A range must assign a non-instructor learner identity.');
  for(const actor of range.actors)if(!unique(actor.devices)||actor.devices.some(d=>!known.has(d)))throw new Error('A range actor names an unknown or duplicate source device.');
  for(const target of range.targets){
    if(!known.has(target.device)||!unique(target.actions)||target.actions.some(f=>!supported.has(f)))throw new Error('A target names an unknown device or unavailable simulator action.');
    if(Object.keys(target.principals).some(a=>!actors.has(a)))throw new Error('A target principal names an unknown actor.');
  }
  if(range.maxConcurrent>range.maxActions)throw new Error('Concurrent actions exceed the total action budget.');return range;
}

const instant=z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),counter=z.number().int().min(1).max(1001);
const checkpointSchema=z.object({
  format:z.literal('netforge.range-state/1'),definition:z.unknown(),startedAt:instant,at:instant,nextId:counter,
  actions:z.array(z.object({id:counter,actor:id,family:id,source:id,target:id,startedAt:instant,
    status:z.enum(['running','succeeded','failed','cancelled','timed-out']),reason:z.string().max(1000),steps:z.number().int().min(1).max(1025),nextAt:instant.optional(),endedAt:instant.optional(),cwd:z.string().min(1).max(512).regex(/^[^\u0000-\u001f]*$/).optional(),
  }).strict()).max(1000),
  evidence:z.array(z.object({at:instant,action:counter,device:id,kind:z.string().min(1).max(64),message:z.string().max(4000),visibility:z.enum(['public','actor','red','blue','purple','instructor']),actor:id.optional()}).strict()).max(4096),
  accepted:z.array(id).max(64),paused:z.boolean(),droppedEvidence:instant,
  pending:z.array(z.object({action:counter,state:z.unknown()}).strict()).max(32),
}).strict();

/** Validate relationships before any driver or endpoint is allowed to adopt runtime state. */
export function parseRangeCheckpoint(value:unknown,devices:readonly string[],families:readonly string[]):RangeCheckpoint{
  rangeInputBudget(value,true);
  const raw=checkpointSchema.parse(value),definition=parseRangeDefinition(raw.definition,devices,families),end=raw.startedAt+definition.duration;
  if(raw.evidence.reduce((sum,item)=>sum+JSON.stringify(item).length,0)>RANGE_EVIDENCE_CHARS)throw new Error('Range evidence exceeds its retained text budget.');
  if(!Number.isSafeInteger(end)||raw.at<raw.startedAt)throw new Error('Invalid range checkpoint clock.');
  const actors=new Map(definition.actors.map(a=>[a.id,a])),targets=new Map(definition.targets.map(t=>[t.device,t]));
  if(new Set(raw.accepted).size!==raw.accepted.length||raw.accepted.some(a=>!actors.has(a)))throw new Error('Invalid accepted scope identities.');
  if(raw.actions.length>definition.maxActions||raw.nextId!==raw.actions.length+1)throw new Error('Invalid range action counter.');
  let previousStart=raw.startedAt;
  for(const [index,action] of raw.actions.entries()){
    const actor=actors.get(action.actor),target=targets.get(action.target);
    if(action.id!==index+1||!actor?.devices.includes(action.source)||!target?.actions.includes(action.family)||!raw.accepted.includes(action.actor))throw new Error('Invalid checkpoint action scope.');
    if(action.startedAt<previousStart||action.startedAt>raw.at||action.startedAt>=end)throw new Error('Invalid checkpoint action start.');
    previousStart=action.startedAt;
    if(action.status==='running'){
      if(raw.paused||raw.at>end||action.endedAt!==undefined||action.nextAt===undefined||action.nextAt<raw.at||action.steps>1024)throw new Error('Invalid pending range action.');
    }else if(action.nextAt!==undefined||action.endedAt===undefined||action.endedAt<action.startedAt||action.endedAt>Math.min(raw.at,end))throw new Error('Invalid checkpoint action end.');
  }
  const running=raw.actions.filter(a=>a.status==='running');
  if(running.length>definition.maxConcurrent||raw.pending.length!==running.length||new Set(raw.pending.map(p=>p.action)).size!==raw.pending.length||raw.pending.some(p=>!running.some(a=>a.id===p.action)))throw new Error('Invalid pending driver inventory.');
  let lastAt=raw.startedAt;
  for(const item of raw.evidence){
    const action=raw.actions.find(action=>action.id===item.action);
    if(!action||item.at<action.startedAt||item.at>(action.endedAt??raw.at)||item.at<lastAt||item.at>Math.min(raw.at,end)||!targets.has(item.device)||(item.actor!==undefined&&!actors.has(item.actor))||(item.visibility==='actor'&&item.actor!==action.actor))throw new Error('Invalid range evidence reference or order.');
    lastAt=item.at;
  }
  return {...raw,definition};
}

