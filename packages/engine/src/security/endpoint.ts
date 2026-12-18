import type {EndpointCheckpoint,EndpointEvent,EndpointFile,EndpointFixture,EndpointPolicy,EndpointProcess,EndpointResult,EndpointRight,EndpointSocket,EndpointUser,EndpointView} from '../contracts/security.js';
import {assertSimTime,type SimTime} from '../contracts/time.js';
import {ENDPOINT_LIMITS,endpointParent,endpointPath,parseEndpointCheckpoint,parseEndpointFixture} from './endpoint-schema.js';
import {endpointPermission,endpointRemoteMatches,validEndpointRemote} from './endpoint-policy.js';
import { custodyHolder, evidenceDigest, evidencePacket, retainedCustody, verifyEvidence } from './evidence.js';
import { formatHits, logReceipt, readSavedSearch, searchObservations } from './log-search.js';
import { controlReview, observationPath, reportPath } from './control-review.js';
import { availabilityPath, availabilityReport } from './availability-report.js';
import { providerPath, providerReport } from './provider-report.js';
import { overlayPath, overlayReport } from './overlay-report.js';
import { incidentDesk } from './incident-desk.js';
import type { EndpointIncident } from '../contracts/security.js';

const copy=<T>(value:T):T=>JSON.parse(JSON.stringify(value)) as T;
const success=<T>(value:T):EndpointResult<T>=>({ok:true,value});
/** A fixture computer. All processes, files, sockets and timestamps exist solely in this deterministic state machine. */
export class SecurityEndpoint {
  private fixture:EndpointFixture;
  private at:SimTime=0;
  private nextPid=1;
  private nextSocket=1;
  private sequence=0;
  private droppedEvents=0;
  private processes:EndpointProcess[]=[];
  private sockets:EndpointSocket[]=[];
  private events:EndpointEvent[]=[];
  private incidents: EndpointIncident[] = [];
  private pending=new Map<string,{nextAt:SimTime;remaining:number}>();
  private powered=true;
  private eventCharacters=0;
  private fixtureCharacters=0;
  private fixtureAdmission:((characters:number)=>boolean)|undefined;

  /** New fixture job times are delays from creation; checkpoints store their absolute simulation times. */
  constructor(fixture:unknown,at:SimTime=0){
    assertSimTime(at);this.at=at;
    const parsed=parseEndpointFixture(fixture);
    this.fixture=at===0?parsed:parseEndpointFixture({...parsed,jobs:parsed.jobs.map(job=>({...job,at:at+job.at}))});
    this.fixtureCharacters=JSON.stringify(this.fixture).length+1024;
    for(const job of this.fixture.jobs)if(job.enabled)this.pending.set(job.id,{nextAt:job.at,remaining:job.runs});
    for(const service of this.fixture.services)if(service.enabled)this.startService(service.id);
  }
  snapshot():EndpointView{return copy({at:this.at,powered:this.powered,fixture:this.fixture,processes:this.processes,sockets:this.sockets,events:this.events,droppedEvents:this.droppedEvents,
    ...(this.incidents.length ? { incidents: this.incidents } : {}),
    pendingJobs:[...this.pending].map(([id,job])=>({id,...job})).sort((a,b)=>a.nextAt-b.nextAt||(a.id<b.id?-1:a.id>b.id?1:0))});}
  checkpoint():EndpointCheckpoint{return {...this.snapshot(),format:'netforge.endpoint-state/1',nextPid:this.nextPid,nextSocket:this.nextSocket,nextSequence:this.sequence+1};}
  static fromCheckpoint(value:unknown):SecurityEndpoint{
    const state=parseEndpointCheckpoint(value),endpoint=new SecurityEndpoint(state.fixture);
    endpoint.incidents = state.incidents?.slice() ?? [];
    endpoint.fixture=state.fixture;endpoint.at=state.at;endpoint.powered=state.powered;endpoint.processes=state.processes.slice();endpoint.sockets=state.sockets.slice();endpoint.events=state.events.slice();endpoint.droppedEvents=state.droppedEvents;
    endpoint.eventCharacters=state.events.reduce((sum,event)=>sum+JSON.stringify(event).length,0);endpoint.fixtureCharacters=JSON.stringify(state.fixture).length+1024;
    endpoint.nextPid=state.nextPid;endpoint.nextSocket=state.nextSocket;endpoint.sequence=state.nextSequence-1;endpoint.pending=new Map(state.pendingJobs.map(({id,...job})=>[id,job]));return endpoint;
  }
  nextWakeAt():SimTime|undefined{return this.powered&&this.pending.size?Math.min(...[...this.pending.values()].map(j=>j.nextAt)):undefined;}
  get fixtureSize():number{return this.fixtureCharacters;}
  get isPowered():boolean{return this.powered;}
  /** Shared world budget; callers can refuse a growing fixture before its state changes. */
  setFixtureAdmission(admit:(characters:number)=>boolean):void{this.fixtureAdmission=admit;}
  /** Synchronize between scheduler dispatches, without firing work due at this exact instant. */
  syncClock(at:SimTime):void{
    assertSimTime(at);const due=this.nextWakeAt();if(at<this.at||(due!==undefined&&due<at))throw new Error('Endpoint clock would skip pending work.');this.at=at;
  }
  /** Physical device power is trusted simulator input, distinct from a user's permission-checked shell command. */
  setDevicePower(on:boolean):void{
    if(this.powered===on)return;
    if(!on){for(const process of this.processes.filter(p=>p.state==='running'))this.endTree(process.pid,'killed','system');this.pending.clear();this.powered=false;}
    else{this.powered=true;for(const service of this.fixture.services)if(service.enabled)this.startService(service.id);}
    this.event('system','device.power','endpoint','observed',on?'The simulated device was powered on.':'The simulated device was powered off; owned work was cancelled.');
  }
  private event(actor:string,action:string,target:string,outcome:EndpointEvent['outcome'],reason:string):void{
    const event={sequence:++this.sequence,at:this.at,actor:actor.slice(0,64),action:action.slice(0,64),target:target.slice(0,512),outcome,reason:reason.slice(0,512)};
    this.events.push(event);this.eventCharacters+=JSON.stringify(event).length;
    while(this.events.length>ENDPOINT_LIMITS.events||this.eventCharacters>ENDPOINT_LIMITS.eventChars){this.eventCharacters-=JSON.stringify(this.events.shift()!).length;this.droppedEvents++;}
  }
  private deny<T>(actor:string,action:string,target:string,reason:string):EndpointResult<T>{this.event(actor,action,target,'denied',reason);return {ok:false,reason};}
  private user(id:string):EndpointUser|undefined{return this.fixture.users.find(u=>u.id===id&&!u.disabled);}
  private file(path:string):EndpointFile|undefined{return this.fixture.files.find(f=>f.path===path);}
  private admin(id:string):boolean{return this.powered&&!!this.user(id)?.administrator;}
  private path(raw:string):EndpointResult<string>{try{return success(endpointPath(raw,this.fixture.os));}catch(error){return {ok:false,reason:error instanceof Error?error.message:'Invalid endpoint path.'};}}
  private permission(actor:string,path:string,right:EndpointRight):string|null{
    if(!this.powered)return 'The endpoint is powered off.';
    const user=this.user(actor);if(!user)return 'An enabled endpoint user is required.';
    const file=this.file(path);if(!file)return 'No such endpoint file.';
    const parents:string[]=[];for(let p=endpointParent(path,this.fixture.os);p!==null;p=endpointParent(p,this.fixture.os))parents.push(p);
    for(const p of parents.reverse()){const parent=this.file(p);if(!parent||parent.kind!=='directory')return 'A parent directory is unavailable.';const reason=endpointPermission(this.fixture.policy,user,parent,'execute',this.at);if(reason)return `${p}: ${reason}`;}
    return endpointPermission(this.fixture.policy,user,file,right,this.at);
  }
  private adopt(next:EndpointFixture):EndpointResult<void>{try{
    const parsed=parseEndpointFixture(next),characters=JSON.stringify(parsed).length+1024;
    if(this.fixtureAdmission&&!this.fixtureAdmission(characters))return {ok:false,reason:'The shared endpoint storage budget is full.'};
    this.fixture=parsed;this.fixtureCharacters=characters;return success(undefined);
  }catch(error){return {ok:false,reason:error instanceof Error?error.message:'Invalid endpoint state.'};}}

  read(actor:string,raw:string):EndpointResult<string>{
    const p=this.path(raw);if(!p.ok)return this.deny(actor,'file.read',raw,p.reason);const reason=this.permission(actor,p.value,'read'),file=this.file(p.value);
    if(reason||file?.kind!=='file')return this.deny(actor,'file.read',p.value,reason??'The path is a directory.');
    this.event(actor,'file.read',p.value,'allowed','File content read.');return success(file.content);
  }
  hashFile(actor: string, raw: string): EndpointResult<{ path: string; digest: string }> {
    const path = this.path(raw);
    if (!path.ok) return this.deny(actor, 'file.hash', raw, path.reason);
    const file = this.read(actor, path.value);
    if (!file.ok) return this.deny(actor, 'file.hash', path.value, file.reason);
    const digest = evidenceDigest(file.value);
    this.event(actor, 'file.hash', path.value, 'allowed', 'SHA-256 ' + digest);
    return success({ path: path.value, digest });
  }
  evidence(actor: string, action: 'collect' | 'note' | 'handoff' | 'export' | 'verify', raw: string, detail = ''): EndpointResult<string> {
    const operation = 'evidence.' + action;
    const path = this.path(raw);
    if (!path.ok) return this.deny(actor, operation, raw, path.reason);
    const denied = (reason: string): EndpointResult<string> => this.deny(actor, operation, path.value, reason);
    const file = this.read(actor, path.value);
    if (!file.ok) return denied(file.reason);
    const done = (reason: string, message: string): EndpointResult<string> => {
      this.event(actor, operation, path.value, 'allowed', reason);
      return success(message);
    };
    if (action === 'verify') {
      try {
        const packet = verifyEvidence(file.value);
        return done(packet.manifestSha256, 'Verified SHA-256 ' + packet.sha256 + ' and ' + packet.custody.length + ' custody entries.');
      } catch (error) { return denied(error instanceof Error ? error.message : 'Invalid evidence package.'); }
    }
    const custody = retainedCustody(this.events, path.value);
    if (action === 'collect') {
      if (custody.length) return denied('This source already has a retained collection receipt.');
      const digest = evidenceDigest(file.value);
      return done(digest, 'Collected ' + path.value + ' with SHA-256 ' + digest);
    }
    if (!custody.length) return denied('A retained collection receipt is required for this source.');
    if (custodyHolder(custody) !== actor) return denied('Only the current custodian may record this action.');
    if (evidenceDigest(file.value) !== custody[0]!.detail) return denied('The source has changed since collection.');
    if (action === 'note') {
      if (!detail.trim() || detail.length > 256 || /[\u0000-\u001f]/.test(detail)) return denied('Use an annotation of 1 to 256 printable characters.');
      return done(detail.trim(), 'Recorded custody note.');
    }
    if (action === 'handoff') {
      if (detail === actor || !this.user(detail)) return denied('Select a different enabled endpoint account.');
      if (this.permission(detail, path.value, 'read')) return denied('The recipient needs read access to the original.');
      return done(detail, 'Custody transferred to ' + detail + '.');
    }
    const destination = this.path(detail);
    if (!destination.ok) return denied(destination.reason);
    if (this.file(destination.value)) return denied('Export to a new file so the original and earlier packages are preserved.');
    const packet = evidencePacket(this.fixture.hostname, path.value, file.value, custody, actor, this.at);
    const saved = this.write(actor, destination.value, JSON.stringify(packet, null, 2));
    if (!saved.ok) return denied(saved.reason);
    this.event(actor, 'evidence.seal', destination.value, 'allowed', packet.manifestSha256);
    return done(destination.value, 'Exported ' + destination.value + ' with ' + custody.length + ' custody entries.');
  }
  availability(actor: string, args: readonly string[]): EndpointResult<string> {
    return this.comparison(actor, args, 'availability', availabilityPath, availabilityReport);
  }
  provider(actor: string, args: readonly string[]): EndpointResult<string> {
    return this.comparison(actor, args, 'provider', providerPath, providerReport);
  }
  overlay(actor: string, args: readonly string[]): EndpointResult<string> {
    return this.comparison(actor, args, 'overlay', overlayPath('overlay'), overlayReport('overlay'));
  }
  fabric(actor: string, args: readonly string[]): EndpointResult<string> {
    return this.comparison(actor, args, 'fabric', overlayPath('fabric'), overlayReport('fabric'));
  }
  private comparison(actor: string, args: readonly string[], tool: string, path: string,
                     compare: typeof availabilityReport | typeof providerReport | ReturnType<typeof overlayReport>): EndpointResult<string> {
    const denied = (why: string) => this.deny<string>(actor, tool, path, why);
    const file = this.read(actor, path);
    if (!file.ok) return denied(file.reason);
    try {
      const result = compare(file.value, actor, this.at, this.events, args);
      if (result.write) {
        const changed = this.write(actor, path, result.write);
        if (!changed.ok) return denied(changed.reason);
      }
      this.event(actor, result.action, path, 'allowed', result.receipt);
      return success(JSON.stringify(result.view));
    } catch (error) {
      return denied(error instanceof Error ? error.message : 'The comparison could not be recorded.');
    }
  }
  assess(actor: string, args: readonly string[]): EndpointResult<string> {
    const denied = (why: string) => this.deny<string>(actor, 'assess', observationPath, why);
    const source = this.read(actor, observationPath);
    if (!source.ok) return denied(source.reason);
    const saved = this.read(actor, reportPath);
    if (!saved.ok) return denied(saved.reason);
    try {
      const result = controlReview(source.value, saved.value, actor, this.at, this.events, args);
      const output = JSON.stringify(result.data);
      if (output.length > 65536) return denied('Review exceeds the endpoint output limit.');
      if (result.write) {
        const written = this.write(actor, reportPath, result.write);
        if (!written.ok) return denied(written.reason);
      }
      this.event(actor, result.action, result.write ? reportPath : observationPath, 'allowed', result.receipt);
      return success(output);
    } catch (error) {
      return denied(error instanceof Error ? error.message : 'Invalid control review.');
    }
  }
  desk(actor: string, action: Parameters<typeof incidentDesk>[0], path: string, args: readonly string[]): EndpointResult<string> {
    const operation = 'siem.' + action;
    const log = this.path(path);
    if (!log.ok) return this.deny(actor, operation, path, log.reason);
    const source = this.read(actor, log.value);
    if (!source.ok) return this.deny(actor, operation, log.value, source.reason);
    try {
      const { data, target, receipt, update } = incidentDesk(action, log.value, source.value, args, actor, this.at, this.incidents);
      const output = JSON.stringify(data);
      if (output.length > 65536) return this.deny(actor, operation, target, 'Result exceeds the endpoint output limit.');
      if (update) {
        const index = this.incidents.findIndex(item => item.owner === actor && item.id === update.id);
        if (index < 0) this.incidents.push(update);
        else this.incidents[index] = update;
      }
      this.event(actor, operation, target, 'allowed', receipt);
      return success(output);
    } catch (error) {
      return this.deny(actor, operation, log.value, error instanceof Error ? error.message : 'Invalid incident command.');
    }
  }
  logSearch(actor: string, action: 'find' | 'save' | 'run', path: string, terms: readonly string[], destination?: string): EndpointResult<string> {
    const operation = 'siem.' + action;
    const target = destination ?? path;
    const denied = (reason: string) => this.deny<string>(actor, operation, target, reason);
    let log = path;
    try {
      if (action === 'run') {
        const file = this.read(actor, path);
        if (!file.ok) return denied(file.reason);
        const search = readSavedSearch(file.value);
        const resolved = this.path(search.log);
        if (!resolved.ok) return denied(resolved.reason);
        log = resolved.value;
        terms = search.terms;
      }
      const source = this.read(actor, log);
      if (!source.ok) return denied(source.reason);
      const hits = searchObservations(source.value, terms);
      if (action === 'save') {
        if (!destination || destination === log) return denied('Choose a separate destination for the saved search.');
        const write = this.write(actor, destination, JSON.stringify({ format: 'netforge.log-search/1', log, terms }));
        if (!write.ok) return denied(write.reason);
      }
      this.event(actor, operation, target, 'allowed', logReceipt(log, source.value, hits));
      const summary = action === 'save' ? `Saved ${destination}\n` : '';
      return success(summary + formatHits(hits));
    } catch (error) {
      return denied(error instanceof Error ? error.message : 'Invalid log search.');
    }
  }
  list(actor:string,raw:string):EndpointResult<readonly Omit<EndpointFile,'content'|'threat'>[]>{
    const p=this.path(raw);if(!p.ok)return this.deny(actor,'directory.list',raw,p.reason);const reason=this.permission(actor,p.value,'read')??this.permission(actor,p.value,'execute');
    if(reason||this.file(p.value)?.kind!=='directory')return this.deny(actor,'directory.list',p.value,reason??'The path is not a directory.');
    return success(copy(this.fixture.files.filter(f=>endpointParent(f.path,this.fixture.os)===p.value).map(({content,threat,...metadata})=>metadata)));
  }
  write(actor:string,raw:string,content:string):EndpointResult<void>{
    const p=this.path(raw);if(!p.ok)return this.deny(actor,'file.write',raw,p.reason);
    if(typeof content!=='string'||content.length>ENDPOINT_LIMITS.fileChars)return this.deny(actor,'file.write',p.value,'File content exceeds its limit.');
    const existing=this.file(p.value),parent=endpointParent(p.value,this.fixture.os),user=this.user(actor);
    const reason=existing?this.permission(actor,p.value,'write'):parent?this.permission(actor,parent,'write')??this.permission(actor,parent,'execute'):'The root cannot be replaced.';
    if(reason||!user||existing?.kind==='directory')return this.deny(actor,'file.write',p.value,reason??'A regular file and enabled user are required.');
    const file:EndpointFile=existing?{...existing,content}:{path:p.value,kind:'file',owner:actor,group:user.groups[0]??this.fixture.groups[0]!,mode:0o640,classification:user.clearance,content,acl:[],quarantined:false};
    const result=this.adopt({...this.fixture,files:existing?this.fixture.files.map(f=>f.path===p.value?file:f):[...this.fixture.files,file]});
    if(!result.ok)return this.deny(actor,'file.write',p.value,result.reason);this.event(actor,'file.write',p.value,'allowed',existing?'File replaced.':'File created.');return result;
  }
  remove(actor:string,raw:string):EndpointResult<void>{
    const p=this.path(raw);if(!p.ok)return this.deny(actor,'file.remove',raw,p.reason);const parent=endpointParent(p.value,this.fixture.os),file=this.file(p.value);
    if(!parent||!file||file.quarantined)return this.deny(actor,'file.remove',p.value,'The root, missing files and quarantined originals cannot be removed.');
    const reason=this.permission(actor,parent,'write')??this.permission(actor,parent,'execute');if(reason)return this.deny(actor,'file.remove',p.value,reason);
    if(this.fixture.files.some(f=>endpointParent(f.path,this.fixture.os)===p.value))return this.deny(actor,'file.remove',p.value,'The directory is not empty.');
    if(this.processes.some(p=>p.executable===file.path&&p.state==='running'))return this.deny(actor,'file.remove',p.value,'Stop processes using this executable first.');
    const result=this.adopt({...this.fixture,files:this.fixture.files.filter(f=>f.path!==p.value)});if(!result.ok)return this.deny(actor,'file.remove',p.value,result.reason);
    this.event(actor,'file.remove',p.value,'allowed','Removed from the simulated filesystem.');return result;
  }
  chmod(actor:string,raw:string,mode:number):EndpointResult<void>{
    const p=this.path(raw);if(!p.ok)return this.deny(actor,'file.chmod',raw,p.reason);const f=this.file(p.value);
    if(!this.powered||!this.user(actor)||!f||f.quarantined||!(this.admin(actor)||f.owner===actor))return this.deny(actor,'file.chmod',p.value,'Only the owner or administrator can change permissions.');
    if(!Number.isInteger(mode)||mode<0||mode>0o777)return this.deny(actor,'file.chmod',p.value,'Use a permission mode from 000 to 777.');
    this.fixture={...this.fixture,files:this.fixture.files.map(file=>file.path===p.value?{...file,mode}:file)};this.event(actor,'file.chmod',p.value,'allowed',`Mode changed to ${mode.toString(8).padStart(3,'0')}.`);return success(undefined);
  }
  setFileAccess(actor:string,raw:string,access:Pick<EndpointFile,'owner'|'group'|'mode'|'classification'|'acl'>):EndpointResult<void>{
    const p=this.path(raw);if(!p.ok)return this.deny(actor,'file.access',raw,p.reason);const file=this.file(p.value);
    if(!this.admin(actor)||!file||file.quarantined)return this.deny(actor,'file.access',p.value,'Administrator access and a non-quarantined file are required.');
    const result=this.adopt({...this.fixture,files:this.fixture.files.map(f=>f.path===p.value?{...f,owner:access.owner,group:access.group,mode:access.mode,classification:access.classification,acl:access.acl}:f)});
    if(!result.ok)return this.deny(actor,'file.access',p.value,result.reason);this.event(actor,'file.access',p.value,'allowed','File ownership, permissions and classification updated.');return result;
  }
  mkdir(actor:string,raw:string):EndpointResult<void>{
    const p=this.path(raw);if(!p.ok)return this.deny(actor,'directory.create',raw,p.reason);const parent=endpointParent(p.value,this.fixture.os),user=this.user(actor);
    if(!user||!parent||this.file(p.value))return this.deny(actor,'directory.create',p.value,'An enabled user and a new directory path are required.');
    const reason=this.permission(actor,parent,'write')??this.permission(actor,parent,'execute');if(reason)return this.deny(actor,'directory.create',p.value,reason);
    const directory:EndpointFile={path:p.value,kind:'directory',owner:actor,group:user.groups[0]??this.fixture.groups[0]!,mode:0o750,classification:this.file(parent)!.classification,content:'',acl:[],quarantined:false};
    const result=this.adopt({...this.fixture,files:[...this.fixture.files,directory]});if(!result.ok)return this.deny(actor,'directory.create',p.value,result.reason);this.event(actor,'directory.create',p.value,'allowed','Directory created.');return result;
  }
  removeScheduledJob(actor:string,id:string):EndpointResult<void>{
    if(!this.admin(actor)||!this.fixture.jobs.some(j=>j.id===id))return this.deny(actor,'job.remove',id,'Administrator access and a known scheduled job are required.');
    this.pending.delete(id);this.fixture={...this.fixture,jobs:this.fixture.jobs.filter(j=>j.id!==id)};this.event(actor,'job.remove',id,'allowed','Scheduled job removed; no future execution remains.');return success(undefined);
  }
  setPolicy(actor:string,policy:unknown):EndpointResult<void>{
    if(!this.admin(actor))return this.deny(actor,'policy.change','endpoint','Administrator access is required.');
    const result=this.adopt({...this.fixture,policy:policy as EndpointPolicy});if(!result.ok)return this.deny(actor,'policy.change','endpoint',result.reason);
    this.event(actor,'policy.change','endpoint','allowed','Endpoint protection policy changed.');return result;
  }
  setUserDisabled(actor:string,userId:string,disabled:boolean):EndpointResult<void>{
    if(!this.admin(actor))return this.deny(actor,'user.change',userId,'Administrator access is required.');
    if(!this.fixture.users.some(u=>u.id===userId))return this.deny(actor,'user.change',userId,'Unknown endpoint user.');
    const result=this.adopt({...this.fixture,users:this.fixture.users.map(u=>u.id===userId?{...u,disabled}:u)});if(!result.ok)return this.deny(actor,'user.change',userId,result.reason);
    if(disabled){for(const p of this.processes.filter(p=>p.user===userId&&p.state==='running'))this.endTree(p.pid,'killed',actor);for(const j of this.fixture.jobs)if(j.user===userId)this.pending.delete(j.id);}
    this.event(actor,'user.change',userId,'allowed',disabled?'User disabled and owned work cancelled.':'User enabled.');return result;
  }

  execute(actor:string,raw:string,args:readonly string[]=[],parent:number|null=null):EndpointResult<number>{
    const p=this.path(raw);if(!p.ok)return this.deny(actor,'process.start',raw,p.reason);const reason=this.permission(actor,p.value,'execute'),file=this.file(p.value);
    if(reason||file?.kind!=='file')return this.deny(actor,'process.start',p.value,reason??'The path is not an executable file.');
    if(args.length>32||args.some(a=>typeof a!=='string'||a.length>256||/[\u0000-\u001f]/.test(a)))return this.deny(actor,'process.start',p.value,'Invalid simulated process arguments.');
    if(parent!==null&&!this.processes.some(p=>p.pid===parent&&p.user===actor&&p.state==='running'))return this.deny(actor,'process.start',p.value,'A parent must be a running process owned by this user.');
    if(this.fixture.policy.applicationAllowlist.enabled&&!this.fixture.policy.applicationAllowlist.paths.includes(p.value))return this.deny(actor,'process.start',p.value,'Application allowlisting blocked this executable.');
    if(file.threat&&this.fixture.policy.protection.enabled){if(this.fixture.policy.protection.quarantineOnExecute)this.quarantineFile(file.path,actor);return this.deny(actor,'process.start',p.value,'Protection detected an authored threat indicator.');}
    while(this.processes.length>=ENDPOINT_LIMITS.processes||this.processes.reduce((sum,process)=>sum+process.arguments.join('').length,args.join('').length)>ENDPOINT_LIMITS.processArgumentChars){
      const old=this.processes.findIndex(p=>p.state!=='running'&&!this.processes.some(c=>c.parent===p.pid));if(old>=0)this.processes.splice(old,1);else return this.deny(actor,'process.start',p.value,'The process table or its argument budget is full.');
    }
    const pid=this.nextPid++;this.processes.push({pid,parent,user:actor,executable:p.value,arguments:[...args],startedAt:this.at,state:'running'});this.event(actor,'process.start',String(pid),'allowed',`Started ${p.value}; parent ${parent??'none'}.`);return success(pid);
  }
  private endTree(pid:number,state:'killed'|'quarantined'|'exited',actor:string):void{
    const ids=new Set([pid]);for(let i=0;i<this.processes.length;i++)for(const p of this.processes)if(p.parent!==null&&ids.has(p.parent))ids.add(p.pid);
    for(const p of this.processes)if(ids.has(p.pid)&&p.state==='running'){p.state=state;p.endedAt=this.at;this.event(actor,'process.stop',String(p.pid),'allowed',state);}
    this.sockets=this.sockets.filter(s=>!ids.has(s.pid));
  }
  kill(actor:string,pid:number):EndpointResult<void>{
    const p=this.processes.find(p=>p.pid===pid&&p.state==='running');if(!this.powered||!this.user(actor)||!p||(!this.admin(actor)&&p.user!==actor))return this.deny(actor,'process.stop',String(pid),'A running owned process or administrator access is required.');
    this.endTree(pid,'killed',actor);return success(undefined);
  }
  private quarantineFile(path:string,actor:string):void{
    this.fixture={...this.fixture,files:this.fixture.files.map(f=>f.path===path?{...f,quarantined:true}:f)};
    for(const p of this.processes.filter(p=>p.executable===path&&p.state==='running'))this.endTree(p.pid,'quarantined',actor);
    for(const job of this.fixture.jobs)if(job.executable===path)this.pending.delete(job.id);
    this.event(actor,'file.quarantine',path,'allowed','Original content preserved; processes, sockets and scheduled executions cancelled.');
  }
  quarantine(actor:string,raw:string):EndpointResult<void>{
    const p=this.path(raw);if(!p.ok)return this.deny(actor,'file.quarantine',raw,p.reason);
    if(!this.admin(actor)||this.file(p.value)?.kind!=='file')return this.deny(actor,'file.quarantine',p.value,'Administrator access and a regular file are required.');
    this.quarantineFile(p.value,actor);return success(undefined);
  }
  releaseQuarantine(actor:string,raw:string):EndpointResult<void>{
    const p=this.path(raw);if(!p.ok)return this.deny(actor,'file.release',raw,p.reason);
    if(!this.admin(actor)||!this.file(p.value)?.quarantined)return this.deny(actor,'file.release',p.value,'Administrator access and a quarantined file are required.');
    this.fixture={...this.fixture,files:this.fixture.files.map(f=>f.path===p.value?{...f,quarantined:false}:f)};this.event(actor,'file.release',p.value,'allowed','Original file released; cancelled processes and jobs remain stopped.');return success(undefined);
  }
  scan(actor:string):EndpointResult<readonly string[]>{
    if(!this.admin(actor)||!this.fixture.policy.protection.enabled)return this.deny(actor,'protection.scan','endpoint','Enabled protection and administrator access are required.');
    const paths=this.fixture.files.filter(f=>f.threat&&!f.quarantined).map(f=>f.path);for(const path of paths)this.quarantineFile(path,actor);
    this.event(actor,'protection.scan','endpoint','observed',`${paths.length} authored indicators quarantined.`);return success(paths);
  }
  private startService(id:string):EndpointResult<void>{
    const service=this.fixture.services.find(s=>s.id===id)!;if(this.processes.some(p=>p.service===id&&p.state==='running'))return success(undefined);
    if(service.listen&&this.sockets.some(s=>s.state==='listening'&&s.protocol===service.listen!.protocol&&s.localPort===service.listen!.port))return this.deny(service.user,'service.start',id,'The listening port is already in use.');
    if(service.listen&&this.sockets.length>=ENDPOINT_LIMITS.sockets)return this.deny(service.user,'service.start',id,'The socket table is full.');
    const result=this.execute(service.user,service.executable,service.arguments);if(!result.ok)return result;
    this.processes.find(p=>p.pid===result.value)!.service=id;if(service.listen)this.sockets.push({id:this.nextSocket++,pid:result.value,protocol:service.listen.protocol,localPort:service.listen.port,state:'listening'});
    this.event(service.user,'service.start',id,'allowed','Service is running in the simulated endpoint.');return success(undefined);
  }
  service(actor:string,id:string,operation:'start'|'stop'|'restart'):EndpointResult<void>{
    if(!this.admin(actor)||!this.fixture.services.some(s=>s.id===id))return this.deny(actor,'service.'+operation,id,'Administrator access and a known service are required.');
    if(operation!=='start')for(const p of this.processes.filter(p=>p.service===id&&p.state==='running'))this.endTree(p.pid,'killed',actor);
    this.fixture={...this.fixture,services:this.fixture.services.map(s=>s.id===id?{...s,enabled:operation!=='stop'}:s)};
    return operation==='stop'?success(undefined):this.startService(id);
  }
  firewall(direction:'in'|'out',protocol:'tcp'|'udp'|'icmp',remote:string,localPort?:number,remotePort?:number):{allowed:boolean;rule:string}{
    if(!this.powered||!validEndpointRemote(remote)||remote==='any'||remote.includes('/'))return {allowed:false,rule:'invalid-or-offline'};
    const policy=this.fixture.policy.firewall;if(!policy.enabled)return {allowed:true,rule:'disabled'};
    const match=policy.rules.find(r=>r.direction===direction&&(r.protocol==='any'||r.protocol===protocol)&&endpointRemoteMatches(r.remote,remote)&&(r.localPort===undefined||r.localPort===localPort)&&(r.remotePort===undefined||r.remotePort===remotePort));
    const allowed=(match?.action??(direction==='in'?policy.defaultIn:policy.defaultOut))==='allow',rule=match?.id??'default-'+direction;
    this.event('system','firewall.'+direction,remote,allowed?'allowed':'denied',rule);return {allowed,rule};
  }
  connect(actor:string,pid:number,remote:string,port:number,protocol:'tcp'|'udp'='tcp'):EndpointResult<number>{
    const process=this.processes.find(p=>p.pid===pid&&p.user===actor&&p.state==='running');
    if(!this.user(actor)||!process||!Number.isInteger(port)||port<1||port>65535)return this.deny(actor,'socket.connect',remote,'A running owned process and valid destination port are required.');
    if(this.sockets.length>=ENDPOINT_LIMITS.sockets)return this.deny(actor,'socket.connect',remote,'The socket table is full.');
    const localPort=49152+(this.nextSocket%16384),decision=this.firewall('out',protocol,remote,localPort,port);if(!decision.allowed)return this.deny(actor,'socket.connect',remote,'Host firewall: '+decision.rule);
    const id=this.nextSocket++;this.sockets.push({id,pid,protocol,localPort,remote:{address:remote,port},state:'requested'});this.event(actor,'socket.connect',remote,'allowed',`Requested simulated ${protocol} socket ${id} to port ${port}.`);return success(id);
  }
  /** Called by the simulated transport adapter after its real handshake or failure, never by the learner shell. */
  connectionResult(id:number,connected:boolean):boolean{
    const socket=this.sockets.find(s=>s.id===id&&s.state==='requested');if(!socket)return false;
    if(connected)socket.state='established';else this.sockets=this.sockets.filter(s=>s.id!==id);
    this.event('system','socket.result',String(id),'observed',connected?'Simulated transport established.':'Simulated transport failed.');return true;
  }
  advance(at:SimTime):void{
    assertSimTime(at);if(at<this.at)throw new Error('Endpoint time cannot move backwards.');
    if(this.powered)for(;;){
      const ready=[...this.pending].filter(([,j])=>j.nextAt<=at).sort((a,b)=>a[1].nextAt-b[1].nextAt||(a[0]<b[0]?-1:a[0]>b[0]?1:0))[0];if(!ready)break;
      const [id,pending]=ready,job=this.fixture.jobs.find(j=>j.id===id)!;this.at=pending.nextAt;
      pending.remaining--;if(!pending.remaining)this.pending.delete(id);else pending.nextAt+=job.interval;
      this.execute(job.user,job.executable,job.arguments);this.event(job.user,'job.run',id,'observed','Bounded scheduled execution attempted.');
    }
    this.at=at;
  }
  shutdown(actor:string):EndpointResult<void>{
    if(!this.admin(actor))return this.deny(actor,'endpoint.shutdown','endpoint','Administrator access is required.');
    for(const p of this.processes.filter(p=>p.state==='running'))this.endTree(p.pid,'killed',actor);this.pending.clear();this.powered=false;this.event(actor,'endpoint.shutdown','endpoint','allowed','Owned processes, sockets and pending jobs cancelled.');return success(undefined);
  }
  restart(actor:string):EndpointResult<void>{
    if(!this.user(actor)?.administrator)return this.deny(actor,'endpoint.restart','endpoint','Administrator access is required.');
    for(const p of this.processes.filter(p=>p.state==='running'))this.endTree(p.pid,'killed',actor);this.powered=true;
    for(const service of this.fixture.services)if(service.enabled)this.startService(service.id);
    this.event(actor,'endpoint.restart','endpoint','allowed','Enabled services restarted; completed or cancelled jobs stay cancelled.');return success(undefined);
  }
}
