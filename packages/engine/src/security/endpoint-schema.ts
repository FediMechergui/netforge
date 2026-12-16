import {z} from 'zod';
import type {EndpointCheckpoint,EndpointFixture,EndpointOs} from '../contracts/security.js';
import {validEndpointRemote} from './endpoint-policy.js';
import { incidentsSchema } from './incident-schema.js';

export const ENDPOINT_LIMITS = Object.freeze({users:64,groups:64,files:512,fileChars:65536,totalChars:2_097_152,processes:128,processArgumentChars:65536,sockets:256,events:2048,eventChars:131072,jobs:64,jobRuns:32,commandChars:4096});
function structureBudget(value:unknown,maxEntries:number,maxCharacters:number):void{
  let visited=0,characters=0;const seen=new Set<object>();
  function visit(v:unknown,depth:number):void{
    if(++visited>120_000||depth>16)throw new Error('Endpoint data exceeds its structure budget.');
    if(typeof v==='string'){characters+=v.length;if(characters>maxCharacters)throw new Error('Endpoint data exceeds its text budget.');}
    if(v&&typeof v==='object'){
      if(seen.has(v))throw new Error('Endpoint data cannot contain cycles.');seen.add(v);
      const descriptors=Object.getOwnPropertyDescriptors(v),keys=Object.keys(descriptors);if(keys.length>maxEntries+1)throw new Error('Endpoint collection is too large.');
      for(const key of keys){characters+=key.length;if(characters>maxCharacters)throw new Error('Endpoint data exceeds its text budget.');const property=descriptors[key]!;if(property.get||property.set)throw new Error('Endpoint data cannot contain accessors.');visit(property.value,depth+1);}seen.delete(v);
    }else if(typeof v==='function'||typeof v==='symbol'||typeof v==='bigint')throw new Error('Endpoint data must be serializable JSON.');
  }
  visit(value,0);
}
const id=z.string().min(1).max(64).regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/);
const path=z.string().min(1).max(512),rights=z.array(z.enum(['read','write','execute'])).max(3);
const attributes=z.record(id,z.string().max(128)).refine(v=>Object.keys(v).length<=16,'At most 16 attributes are permitted.');
const time=z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),port=z.number().int().min(1).max(65535);
const args=z.array(z.string().max(256).regex(/^[^\u0000-\u001f]*$/)).max(32);

/** Resolves a simulated path only. Drive C is the single Windows volume; UNC, other drives and control bytes are refused. */
export function endpointPath(value:string,os:EndpointOs,cwd?:string):string {
  if(value.length>512||/[\u0000-\u001f\u007f]/.test(value))throw new Error('Invalid endpoint path.');
  let input=os==='windows'?value.replace(/\\/g,'/'):value;
  const root=os==='windows'?'C:/':'/';
  if(os==='windows'){
    if(input.startsWith('//')||/^[A-Za-z]:/.test(input)&&!/^c:\//i.test(input)||input.includes(':')&&!/^c:\//i.test(input))throw new Error('Only the simulated C: volume is available.');
    input=input.replace(/^c:\//i,'/').toLowerCase();
  }else if(input.includes('\\'))throw new Error('Use Linux path separators.');
  const base=cwd??root;
  if(!input.startsWith('/'))input=(os==='windows'?base.replace(/^C:/,''):base)+'/'+input;
  const parts:string[]=[];
  for(const part of input.split('/')){
    if(!part||part==='.')continue;
    if(part==='..'){if(!parts.length)throw new Error('The path escapes the simulated volume.');parts.pop();}
    else {if(part.length>128||os==='windows'&&/[<>:"|?*]/.test(part))throw new Error('Invalid endpoint path component.');parts.push(part);}
  }
  return root+parts.join('/');
}
export function endpointParent(path:string,os:EndpointOs):string|null {
  const root=os==='windows'?'C:/':'/';if(path===root)return null;
  const index=path.lastIndexOf('/');return index<root.length?root:path.slice(0,index);
}
const schema=z.object({
  format:z.literal('netforge.endpoint/1'),os:z.enum(['linux','windows']),hostname:id,
  users:z.array(z.object({id,name:z.string().min(1).max(100),groups:z.array(id).max(64),roles:z.array(id).max(32),clearance:z.number().int().min(0).max(3),administrator:z.boolean(),disabled:z.boolean(),attributes}).strict()).min(1).max(ENDPOINT_LIMITS.users),
  groups:z.array(id).max(ENDPOINT_LIMITS.groups),
  files:z.array(z.object({path,kind:z.enum(['file','directory']),owner:id,group:id,mode:z.number().int().min(0).max(511),classification:z.number().int().min(0).max(3),content:z.string().max(ENDPOINT_LIMITS.fileChars),acl:z.array(z.object({principal:z.string().min(1).max(133),allow:rights,deny:rights}).strict()).max(64),threat:id.optional(),quarantined:z.boolean()}).strict()).min(1).max(ENDPOINT_LIMITS.files),
  policy:z.object({
    accessModels:z.array(z.enum(['dac','mac','rbac','abac'])).min(1).max(4),
    roleRules:z.array(z.object({role:id,prefix:path,rights}).strict()).max(128),
    attributeRules:z.array(z.object({id,prefix:path,rights,attributes,hours:z.tuple([z.number().int().min(0).max(23),z.number().int().min(0).max(23)]).optional()}).strict()).max(128),
    applicationAllowlist:z.object({enabled:z.boolean(),paths:z.array(path).max(128)}).strict(),
    firewall:z.object({enabled:z.boolean(),defaultIn:z.enum(['allow','deny']),defaultOut:z.enum(['allow','deny']),rules:z.array(z.object({id,direction:z.enum(['in','out']),protocol:z.enum(['tcp','udp','icmp','any']),remote:z.string().min(1).max(64),localPort:port.optional(),remotePort:port.optional(),action:z.enum(['allow','deny'])}).strict()).max(256)}).strict(),
    protection:z.object({enabled:z.boolean(),quarantineOnExecute:z.boolean()}).strict(),
  }).strict(),
  services:z.array(z.object({id,executable:path,user:id,arguments:args,enabled:z.boolean(),listen:z.object({protocol:z.enum(['tcp','udp']),port}).strict().optional()}).strict()).max(64),
  jobs:z.array(z.object({id,user:id,executable:path,arguments:args,at:time,interval:time,runs:z.number().int().min(1).max(ENDPOINT_LIMITS.jobRuns),enabled:z.boolean()}).strict()).max(ENDPOINT_LIMITS.jobs),
}).strict();

/** Validate sizes and references before a runtime or a project can adopt the fixture. */
export function parseEndpointFixture(value:unknown):EndpointFixture {
  structureBudget(value,ENDPOINT_LIMITS.files,ENDPOINT_LIMITS.totalChars);const fixture=schema.parse(value);
  const unique=(values:readonly string[],what:string)=>{if(new Set(values).size!==values.length)throw new Error(`Duplicate ${what}.`);};
  unique(fixture.users.map(u=>u.id),'user');unique(fixture.groups,'group');unique(fixture.services.map(s=>s.id),'service');unique(fixture.jobs.map(j=>j.id),'job');unique(fixture.policy.attributeRules.map(r=>r.id),'attribute rule');unique(fixture.policy.firewall.rules.map(r=>r.id),'firewall rule');unique(fixture.policy.accessModels,'access model');
  const users=new Set(fixture.users.map(u=>u.id)),groups=new Set(fixture.groups);
  if(!fixture.users.some(u=>u.administrator&&!u.disabled))throw new Error('An endpoint requires an enabled administrator.');
  for(const user of fixture.users){unique(user.groups,'user group');unique(user.roles,'user role');for(const group of user.groups)if(!groups.has(group))throw new Error('Unknown user group.');}
  const files=new Map(fixture.files.map(f=>{f.path=endpointPath(f.path,fixture.os);return [f.path,f];}));
  if(files.size!==fixture.files.length)throw new Error('Duplicate endpoint path.');
  const root=fixture.os==='windows'?'C:/':'/';if(files.get(root)?.kind!=='directory')throw new Error('Endpoint root directory is missing.');
  for(const file of fixture.files){
    if(!users.has(file.owner)||!groups.has(file.group))throw new Error('Unknown file owner or group.');
    const parent=endpointParent(file.path,fixture.os);if(parent!==null&&files.get(parent)?.kind!=='directory')throw new Error('A file parent is missing or is not a directory.');
    if(file.kind==='directory'&&(file.content!==''||file.threat||file.quarantined))throw new Error('Directory content and quarantine are not supported.');
    for(const ace of file.acl){const [kind,key,extra]=ace.principal.split(':');if(ace.principal!=='everyone'&&(extra!==undefined||!((kind==='user'&&users.has(key!))||(kind==='group'&&groups.has(key!)))))throw new Error('Unknown ACL principal.');}
  }
  const referencePath=(raw:string)=>{const p=endpointPath(raw,fixture.os);if(files.get(p)?.kind!=='file')throw new Error('Executable must name a fixture file.');return p;};
  for(const rule of [...fixture.policy.roleRules,...fixture.policy.attributeRules])rule.prefix=endpointPath(rule.prefix,fixture.os);
  fixture.policy.applicationAllowlist.paths=fixture.policy.applicationAllowlist.paths.map(referencePath);
  for(const item of [...fixture.services,...fixture.jobs]){if(!users.has(item.user))throw new Error('Unknown service or job user.');item.executable=referencePath(item.executable);}
  for(const job of fixture.jobs)if((job.runs>1&&job.interval===0)||!Number.isSafeInteger(job.at+(job.runs-1)*job.interval))throw new Error('Invalid bounded job schedule.');
  for(const rule of fixture.policy.firewall.rules)if(!validEndpointRemote(rule.remote)||rule.protocol==='icmp'&&(rule.localPort!==undefined||rule.remotePort!==undefined))throw new Error('Invalid endpoint firewall address or port.');
  return fixture;
}

const counter=z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),short=z.string().max(512);
const checkpointSchema=z.object({
  incidents: incidentsSchema.optional(),
  format:z.literal('netforge.endpoint-state/1'),at:time,powered:z.boolean(),fixture:z.unknown(),nextPid:counter,nextSocket:counter,nextSequence:counter,
  processes:z.array(z.object({pid:counter,parent:counter.nullable(),user:id,executable:path,arguments:args,startedAt:time,endedAt:time.optional(),state:z.enum(['running','exited','killed','quarantined']),service:id.optional()}).strict()).max(ENDPOINT_LIMITS.processes),
  sockets:z.array(z.object({id:counter,pid:counter,protocol:z.enum(['tcp','udp']),localPort:port,remote:z.object({address:z.string().max(64),port}).strict().optional(),state:z.enum(['listening','requested','established'])}).strict()).max(ENDPOINT_LIMITS.sockets),
  events:z.array(z.object({sequence:counter,at:time,actor:z.string().max(64),action:z.string().max(64),target:short,outcome:z.enum(['allowed','denied','observed']),reason:short}).strict()).max(ENDPOINT_LIMITS.events),
  droppedEvents:z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),pendingJobs:z.array(z.object({id,nextAt:time,remaining:z.number().int().min(1).max(ENDPOINT_LIMITS.jobRuns)}).strict()).max(ENDPOINT_LIMITS.jobs),
}).strict();

/** A checkpoint must agree with its fixture and graph; malformed runtime objects are never installed. */
export function parseEndpointCheckpoint(value:unknown):EndpointCheckpoint{
  structureBudget(value,ENDPOINT_LIMITS.events,8_388_608);const raw=checkpointSchema.parse(value),fixture=parseEndpointFixture(raw.fixture),checkpoint={...raw,fixture};
  const processes=new Map(raw.processes.map(p=>[p.pid,p])),users=new Map(fixture.users.map(u=>[u.id,u]));
  for (const item of raw.incidents ?? []) {
    if (!users.has(item.owner) || endpointPath(item.log, fixture.os) !== item.log || item.history.at(-1)!.at > raw.at) {
      throw new Error('Invalid incident owner, source or review time.');
    }
  }
  if(raw.processes.reduce((sum,p)=>sum+p.arguments.join('').length,0)>ENDPOINT_LIMITS.processArgumentChars||raw.events.reduce((sum,event)=>sum+JSON.stringify(event).length,0)>ENDPOINT_LIMITS.eventChars)throw new Error('Endpoint checkpoint exceeds its retained text budget.');
  if(processes.size!==raw.processes.length||new Set(raw.sockets.map(s=>s.id)).size!==raw.sockets.length||new Set(raw.pendingJobs.map(j=>j.id)).size!==raw.pendingJobs.length)throw new Error('Duplicate checkpoint identifier.');
  const serviceIds=new Set<string>();
  for(const process of raw.processes){
    const file=fixture.files.find(f=>f.path===process.executable),user=users.get(process.user);
    if(endpointPath(process.executable,fixture.os)!==process.executable||file&&file.kind!=='file'||!user||process.pid>=raw.nextPid||process.startedAt>raw.at)throw new Error('Invalid checkpoint process reference.');
    if(process.state==='running'?(process.endedAt!==undefined||user.disabled||!file||file.quarantined||!raw.powered):(process.endedAt===undefined||process.endedAt<process.startedAt||process.endedAt>raw.at))throw new Error('Invalid checkpoint process lifetime.');
    const seen=new Set([process.pid]);let parent=process.parent;
    while(parent!==null){const ancestor=processes.get(parent);if(!ancestor||seen.has(parent)||ancestor.user!==process.user||ancestor.startedAt>process.startedAt||(process.state==='running'&&ancestor.state!=='running'))throw new Error('Invalid checkpoint process ancestry.');seen.add(parent);parent=ancestor.parent;}
    if(process.service){const service=fixture.services.find(s=>s.id===process.service);if(!service||service.executable!==process.executable||service.user!==process.user)throw new Error('Invalid checkpoint service process.');if(process.state==='running'){if(serviceIds.has(service.id))throw new Error('Duplicate running service.');serviceIds.add(service.id);}}
  }
  const listeners=new Set<string>();
  for(const socket of raw.sockets){
    const process=processes.get(socket.pid);if(!process||process.state!=='running'||socket.id>=raw.nextSocket)throw new Error('Invalid checkpoint socket owner.');
    if(socket.state==='listening'){
      const service=fixture.services.find(s=>s.id===process.service),key=socket.protocol+':'+socket.localPort;
      if(socket.remote||!service?.listen||service.listen.protocol!==socket.protocol||service.listen.port!==socket.localPort||listeners.has(key))throw new Error('Invalid checkpoint listener.');listeners.add(key);
    }else if(!socket.remote||!validEndpointRemote(socket.remote.address)||socket.remote.address==='any'||socket.remote.address.includes('/'))throw new Error('Invalid checkpoint socket address.');
  }
  let lastSequence=raw.droppedEvents,lastAt=0;
  for(const event of raw.events){if(event.sequence!==lastSequence+1||event.at<lastAt||event.at>raw.at)throw new Error('Invalid checkpoint event order.');lastSequence=event.sequence;lastAt=event.at;}
  if(raw.nextSequence!==lastSequence+1)throw new Error('Invalid checkpoint event counter.');
  for(const pending of raw.pendingJobs){
    const job=fixture.jobs.find(j=>j.id===pending.id),file=job&&fixture.files.find(f=>f.path===job.executable);
    if(!raw.powered||!job?.enabled||users.get(job.user)?.disabled||file?.quarantined||pending.remaining>job.runs||pending.nextAt<raw.at||pending.nextAt!==job.at+(job.runs-pending.remaining)*job.interval)throw new Error('Invalid checkpoint schedule.');
  }
  return checkpoint;
}
