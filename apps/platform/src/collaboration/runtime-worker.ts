import { parentPort } from 'node:worker_threads';
import { api,classroomRuntime } from '../../../web/src/bridge/worker/index';
import type { EngineApi,EngineBatch } from '../../../web/src/bridge/protocol';
import type { LabDocument,SimTime,Topology } from '../../../../packages/engine/src/index.js';
import { evaluateLab,parseLabDocument,parseSavedLabState,scenarioOf } from '../../../../packages/engine/src/index.js';
import { parseEvidence,replayEvidence } from '../engine/evidence.ts';
import type { PrivateRuntime } from '../workspace-runtime.ts';
import { SharedDocument } from './shared-document.ts';
import { canonicalJson } from '../../../../packages/engine/src/sim/lab-checks/core.js';
import { withoutLab } from '../engine/evidence.ts';

if(!parentPort)throw new Error('A classroom simulation requires a worker.');
let document:LabDocument,authorizedOrigin:Topology|undefined,instructorFaults:NonNullable<PrivateRuntime['instructorFaults']>=[],batches:EngineBatch[]=[];
const shared=new SharedDocument();
await api.subscribe(batch=>{batches.push(batch);if(batches.length>16)batches.shift();},{maxEventsPerBatch:2048});
async function invoke(method:string,args:unknown[]):Promise<unknown>{
  if(method==='initialize'){
    document=parseLabDocument(args[0]);const saved=args[1] as PrivateRuntime|undefined,publicWork=args[2] as {topology:unknown;evidence?:unknown}|undefined;
    await api.init({seed:document.meta.seed,profile:document.topology.profile??'P1'});
    if(saved){replayEvidence(document,saved.evidence,saved.evidence.topology,saved.instructorFaults,saved.authorizedOrigin);await api.resumeEvidence(saved.evidence);instructorFaults=saved.instructorFaults??[];authorizedOrigin=saved.authorizedOrigin;}
    else if(publicWork?.evidence){const evidence=parseEvidence(publicWork.evidence);replayEvidence(document,evidence,evidence.topology);await api.resumeEvidence(evidence);}
    else{
      const original=canonicalJson(withoutLab((publicWork?.topology??document.topology) as Topology))===canonicalJson(withoutLab(document.topology));
      if(!original){if(document.faults?.length)throw new Error('Open this fault scenario from its initial state to establish a shared action history.');authorizedOrigin={...publicWork!.topology as Topology,seed:document.meta.seed};await api.loadTopology(authorizedOrigin);authorizedOrigin=(await api.captureEvidence()).journal.origin.topology!;}
      else await api.loadLabDocument(document);
    }
    await api.pause();classroomRuntime.clearAssessment();
    // Reconnecting peers open new sessions; no caller inherits a previous participant's console.
    for(const session of (await api.snapshot()).sessions)await api.cliClose(session.id);
    shared.load(args[3] as Uint8Array|undefined,await api.exportTopology());
    return api.snapshot();
  }
  if(method==='document') {shared.sync(await api.exportTopology());return shared.encode();}
  if(method==='prepareDocument')return shared.prepare(args[0] as Uint8Array,await api.exportTopology());
  if(method==='commitDocument'){for(const position of shared.commit(args[0] as string,args[1] as boolean))await api.moveDevice(position.device as Parameters<EngineApi['moveDevice']>[0],{x:position.x,y:position.y});return true;}
  if(method==='checkpoint'){
    const evidence=await api.captureEvidence();
    if(evidence.journal.entries.length>10000||evidence.at.dispatched>1_000_000||evidence.at.now>86_400e9||evidence.topology.devices.length>200||evidence.topology.links.length>1000)throw new Error('The shared simulation has reached its event, time or topology limit. Reopen the last saved checkpoint.');
    return {evidence,instructorFaults,...(authorizedOrigin?{authorizedOrigin}:{})};
  }
  if(method==='evaluate')return evaluateLab(classroomRuntime.simulation(),scenarioOf(document));
  if(method==='fault'){
    if(instructorFaults.length>=100)throw new Error('This workspace has reached its instructor fault limit.');
    const at=args[0] as number,fault=parseSavedLabState({lab:{pendingFaults:[{at,fault:args[1]}]}}).pendingFaults[0]!.fault;
    const current=await api.snapshot(),target=fault.target,device=target.device?current.devices.find(d=>d.id===target.device):undefined;
    if(target.device&&!device||target.link&&!current.links.some(link=>link.id===target.link)||target.port&&(!device||!device.ports.some(port=>port.id===target.port)))throw new Error('The classroom fault target does not exist in this workspace.');
    if(['power-loss','config-fragment'].includes(fault.kind)&&!target.device||fault.kind==='cable-cut'&&!target.link)throw new Error('This fault needs a device or link target.');
    const sim=classroomRuntime.simulation(),index=sim.journal().entries.length;sim.injectFault(at as SimTime,fault);
    instructorFaults.push({index,entry:sim.journal().entries[index]});classroomRuntime.post();return {scheduled:true,at};
  }
  if(method==='advance'){
    const sim=classroomRuntime.simulation(),dt=args[0] as number;
    sim.runUntil(Math.min(86_400e9,sim.now+dt) as SimTime,{maxEvents:20_000});classroomRuntime.post();return api.snapshot();
  }
  if(method==='stepTime')return invoke('advance',args);
  const member=(api as unknown as Record<string,unknown>)[method];if(typeof member!=='function')throw new Error('Unsupported simulation command.');
  return member(...args);
}
let queue=Promise.resolve();
parentPort.on('message',(message:{id:number;method:string;args:unknown[]})=>{
  queue=queue.then(async()=>{
    batches=[];
    try{const result=await invoke(message.method,message.args);parentPort!.postMessage({id:message.id,ok:true,result,batches});}
    catch(error){parentPort!.postMessage({id:message.id,ok:false,message:error instanceof Error?error.message.slice(0,2000):'The simulation refused this action.',batches});}
  });
});
