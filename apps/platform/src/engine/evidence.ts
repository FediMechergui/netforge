import { z } from 'zod';
import type { SimJournal,JournalPosition } from '../../../../packages/engine/src/contracts/journal.js';
import type { LabDocument } from '../../../../packages/engine/src/contracts/lab-document.js';
import type { Topology } from '../../../../packages/engine/src/contracts/topology.js';
import { createReplay } from '../../../../packages/engine/src/sim/replay.js';
import { parseTopology } from '../../../../packages/engine/src/io/schema.js';
import { canonicalJson } from '../../../../packages/engine/src/sim/lab-checks/core.js';
import {securityCommandSchema} from '../../../../packages/engine/src/security/commands.js';

const count=z.number().int().min(0).max(10_000_000),time=z.number().int().min(0).max(86_400e9);
const position=z.object({dispatched:z.number().int().min(0).max(1_000_000),now:time}).strict();
const name=z.string().min(1).max(1000),data=z.record(z.string(),z.unknown());
const ops=z.discriminatedUnion('op',[
  z.object({op:z.literal('securityCommand'),request:securityCommandSchema}).strict(),
  z.object({op:z.literal('addDevice'),spec:data}).strict(),z.object({op:z.literal('removeDevice'),id:name}).strict(),
  z.object({op:z.literal('renameDevice'),id:name,name}).strict(),z.object({op:z.literal('moveDevice'),id:name,position:z.object({x:z.number().finite(),y:z.number().finite()}).strict()}).strict(),
  z.object({op:z.literal('setPower'),id:name,on:z.boolean()}).strict(),z.object({op:z.literal('addLink'),spec:data}).strict(),z.object({op:z.literal('removeLink'),id:name}).strict(),
  z.object({op:z.literal('setImpairments'),id:name,imp:data}).strict(),z.object({op:z.literal('injectFault'),at:time,fault:data}).strict(),
  z.object({op:z.literal('configure'),device:name,commands:z.array(z.string().max(4096)).max(4096),opts:data.optional()}).strict(),
  z.object({op:z.literal('insertModule'),device:name,slot:name,module:name}).strict(),z.object({op:z.literal('removeModule'),device:name,slot:name}).strict(),
  z.object({op:z.literal('setDeviceUi'),device:name,ui:data}).strict(),z.object({op:z.literal('setCanvasScale'),metresPerUnit:z.number().finite().positive().max(1e6)}).strict(),
  z.object({op:z.literal('hostRequest'),device:name,req:data}).strict(),z.object({op:z.literal('cliOpen'),device:name,via:z.enum(['console','vty'])}).strict(),
  z.object({op:z.literal('cliExec'),session:name,line:z.string().max(4096)}).strict(),
  z.object({op:z.literal('cliInterrupt'),session:name}).strict(),z.object({op:z.literal('cliClose'),session:name}).strict(),z.object({op:z.literal('cliBreak'),session:name}).strict(),
]);
const schema=z.object({journal:z.object({version:z.literal(1),origin:z.object({seed:z.number().int(),mode:z.enum(['realtime','simulation','turbo']),profile:z.enum(['P1','P2','P3']),topology:z.unknown(),
  counters:z.object({traceHead:count,sessions:count,headless:count,requests:count,topologyVersion:count,remote:count.optional()}).strict()}).strict(),
  entries:z.array(z.object({at:position,op:ops,traceHead:count,threw:z.literal(true).optional()}).strict()).max(10_000)}).strict(),at:position,topology:z.unknown()}).strict();
export interface Evidence {journal:SimJournal;at:JournalPosition;topology:Topology}
export function withoutLab(t:Topology):Topology{const copy=structuredClone(t);delete copy.lab;return copy;}
function boundedJson(value:unknown,depth=0):void {
  if(depth>24)throw new Error('Replay data is nested too deeply.');
  if(typeof value==='number'&&!Number.isFinite(value))throw new Error('Replay numbers must be finite.');
  if(typeof value==='string'&&value.length>256*1024)throw new Error('A replay field is too large.');
  if(value&&typeof value==='object'){
    if(Array.isArray(value)){if(value.length>10_000)throw new Error('A replay list is too large.');for(const entry of value)boundedJson(entry,depth+1);}
    else for(const [key,item] of Object.entries(value)){if(['__proto__','constructor','prototype'].includes(key))throw new Error('Unsafe replay key.');boundedJson(item,depth+1);}
  }
}
export function parseEvidence(value:unknown):Evidence {
  boundedJson(value);const result=schema.parse(value);
  if(!result.journal.origin.topology)throw new Error('Recorded work must start from a loaded lab state.');
  const origin=parseTopology(result.journal.origin.topology),topology=parseTopology(result.topology);
  let previous={dispatched:0,now:0},deviceAdds=origin.devices.length,linkAdds=origin.links.length;
  for(const entry of result.journal.entries){
    if(entry.at.dispatched<previous.dispatched||entry.at.now<previous.now||entry.at.dispatched>result.at.dispatched||entry.at.now>result.at.now)throw new Error('Replay positions are out of order.');
    previous=entry.at;
    if(entry.op.op==='addDevice'&&++deviceAdds>400)throw new Error('The replay creates too many devices.');
    if(entry.op.op==='addLink'&&++linkAdds>2000)throw new Error('The replay creates too many links.');
  }
  return {...result,journal:{...result.journal,origin:{...result.journal.origin,topology:origin}} as SimJournal,topology};
}
/** An input journal proves only simulator actions. Scores and saved runtime tables from a client are never trusted. */
export function replayEvidence(document:LabDocument,value:unknown,submission:Topology,instructorFaults:unknown=[],authorizedOrigin?:unknown){
  const evidence=parseEvidence(value),origin=evidence.journal.origin;
  if(authorizedOrigin&&document.faults?.length)throw new Error('A fault scenario must start from its published initial state.');
  const initial=authorizedOrigin?parseTopology(authorizedOrigin):document.topology;
  if(origin.seed!==document.meta.seed||origin.profile!==(initial.profile??'P1')||canonicalJson(withoutLab(origin.topology!))!==canonicalJson(withoutLab(initial)))throw new Error('Replay does not start from this published lab. Load its initial state before recording work.');
  const publishedRange=document.topology.security?.range;
  const assigned=publishedRange?.format==='netforge.range-state/1'?publishedRange.definition:publishedRange;
  for(const {op} of evidence.journal.entries){
    if(op.op==='securityCommand'){
      const command=op.request;
      if(command.kind==='endpoint-command'){
        if(assigned)throw new Error('Range evidence must use the published learner identity.');
      }else if(!assigned||command.actor!==assigned.learnerActor||command.kind==='range.pause')throw new Error('The replay contains an unauthorized range actor or instructor action.');
    }
    // A published scope and its endpoint identities are immutable. New network devices cannot supply forged endpoints.
    if(op.op==='addDevice'&&op.spec.endpoint!==undefined)throw new Error('A learner replay cannot add endpoint identities or checkpoint state.');
  }
  // This allowlist is loaded only from the server's private room artifact, never from a student workspace body.
  boundedJson(instructorFaults);
  const approved=z.array(z.object({index:z.number().int().min(0).max(9999),entry:z.unknown()}).strict()).max(100).parse(instructorFaults),indices=new Set<number>();
  for(const item of approved){const actual=evidence.journal.entries[item.index];if(indices.has(item.index)||actual?.op.op!=='injectFault'||canonicalJson(actual)!==canonicalJson(item.entry))throw new Error('Instructor fault approval does not match the recorded action.');indices.add(item.index);}
  const faults=evidence.journal.entries.filter((e,index)=>e.op.op==='injectFault'&&!indices.has(index)).map(e=>{if(e.at.dispatched!==0||e.at.now!==0||e.op.op!=='injectFault')throw new Error('A replay cannot add unscheduled faults.');return {at:e.op.at,fault:e.op.fault};});
  if(canonicalJson(faults)!==canonicalJson(document.faults??[]))throw new Error('Replay faults do not match the published lab.');
  const replay=createReplay(evidence.journal,{traceCapacity:4096,pduRegistryLimit:4096});
  const result=replay.advance(evidence.at,{maxEvents:1_000_000});
  if(!result.reached||replay.applied!==evidence.journal.entries.length)throw new Error('The replay did not reach the submitted position within its event budget.');
  const actual=canonicalJson(withoutLab(replay.sim.exportTopology()));
  if(actual!==canonicalJson(withoutLab(submission))||actual!==canonicalJson(withoutLab(evidence.topology)))throw new Error('The submitted topology does not match its recorded actions.');
  return replay;
}
