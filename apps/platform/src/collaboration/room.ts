import { createHash,randomUUID } from 'node:crypto';
import type pg from 'pg';
import type { WebSocket } from 'ws';
import type { LabDocument,SimSnapshot,Topology,TraceEvent,SecurityCommand } from '../../../../packages/engine/src/index.js';
import type { EngineBatch } from '../../../web/src/bridge/protocol';
import { encodeRoom,decodeRoom,type DeviceLease,type RoomEvent,type RoomPeer,type RoomPolicy,type RoomState } from '../../../web/src/classroom/room-protocol.ts';
import { audit,withTenant,type TenantIdentity,type Transaction } from '../db.ts';
import type { PlatformConfig } from '../config.ts';
import type { SessionIdentity } from '../sessions.ts';
import { ApiError } from '../errors.ts';
import { workspaceAccess,assertWritable,type WorkspaceRow } from '../workspaces.ts';
import { revisionContent,type AssignmentRow } from '../assignments.ts';
import { readArtifact,storeArtifact } from '../artifacts.ts';
import { resolveClassroomRuntime } from '../runtime-archive.ts';
import { learnerFeedback } from '../assessment-feedback.ts';
import type { AutomaticGrade } from '../assessment-schema.ts';
import type { LabContent } from '../content-schema.ts';
import type { PrivateRuntime } from '../workspace-runtime.ts';
import { ClassroomRuntime,type RuntimeReply } from './runtime.ts';
import { captureMethods,clockMethods,deviceMethods,observationMethods,readMethods,sessionMethods,validateCall,type RoomInput } from './input.ts';
import { visibleEvent,visibleResult,visibleSnapshot } from './visibility.ts';
import { roomAccess } from './access.ts';
import type { ClassAction } from '../classroom-controls.ts';
import {recordLearningEvent} from '../analytics/capture.ts';
import {commandObservations,pendingCliInput} from '../analytics/commands.ts';

interface SavedRoom {epoch:string;sequence:string;persisted_sequence:string;base_digest:string;base_runtime_digest:string|null;base_generation:number;runtime:PrivateRuntime;document:Buffer;lease_token:string|null;lease_until:Date|null}
export interface Peer {
  id:string;identity:SessionIdentity;socket:Pick<WebSocket,'readyState'|'bufferedAmount'|'send'|'close'>;view:RoomPeer;policy:RoomPolicy;
  sessions:Map<string,string>;captures:Set<string>;lastSeen:number;pending:number;window:number;messages:number;bytes:number;
}
const publicTopology=(topology:Topology)=>{const copy={...topology};delete copy.lab;return copy;};
function failure(error:unknown):{code:string;message:string}{return error instanceof ApiError?{code:error.code,message:error.message}:{code:'room_action_failed',message:'The shared action could not complete. Reconnect to the latest saved state.'};}
export function sendPeer(peer:Peer,event:RoomEvent){
  if(peer.socket.readyState!==1)return;
  const message=encodeRoom(event);
  if(Buffer.byteLength(message)>12*1024*1024||peer.socket.bufferedAmount>12*1024*1024){peer.socket.close(1013,'The shared connection cannot keep up.');return;}
  peer.socket.send(message);
}

/** One serialized command stream, one simulator and one durable checkpoint per workspace. */
export class ClassroomRoom {
  readonly peers=new Map<string,Peer>();readonly leases=new Map<string,DeviceLease>();readonly token=randomUUID();
  epoch:string=randomUUID();sequence=0;persistedSequence=0;workspace!:WorkspaceRow;assignment!:AssignmentRow;content!:LabContent;
  snapshot!:SimSnapshot;document!:Uint8Array;runtime!:ClassroomRuntime;playing=false;rate=1;takeover:string|null=null;
  private runtimeSource:URL|undefined;
  assigned:Record<string,string>={};private serial=Promise.resolve();private queueLength=0;private closed=false;private lastFeedback=0;private lastActivity=Date.now();private tickBusy=false;
  private ownerIdentity:SessionIdentity|undefined;private operationChanged=false;
  private feedbackPending=false;
  private notices:{author:string;message:string}[]=[];
  private abandonedSessions=new Set<string>();private abandonedCaptures=new Set<string>();
  private timer:ReturnType<typeof setInterval>|undefined;
  private stopping:Promise<void>=Promise.resolve();
  readonly tenant:string;readonly id:string;private pool:pg.Pool;private config:PlatformConfig;private onClose:()=>void;
  constructor(tenant:string,id:string,pool:pg.Pool,config:PlatformConfig,onClose:()=>void){this.tenant=tenant;this.id=id;this.pool=pool;this.config=config;this.onClose=onClose;}
  async open(identity:SessionIdentity){
    this.ownerIdentity=identity;
    try{
      await withTenant(this.pool,identity,this.tenant,async(tx,actor)=>{
        const access=await roomAccess(tx,actor,this.id,false,true);this.workspace=access.workspace;this.assignment=access.assignment;
        this.runtimeSource=await resolveClassroomRuntime(tx,this.config,access.workspace.engine_build);
        this.runtime=new ClassroomRuntime(this.runtimeSource);
        this.content=await revisionContent(tx,actor,this.config,access.workspace.lab_revision_id);
        await tx.query('UPDATE workspaces SET server_required=true WHERE tenant_id=$1 AND id=$2',[this.tenant,this.id]);this.workspace.server_required=true;
        const previous=(await tx.query<SavedRoom>('SELECT * FROM collaboration_rooms WHERE tenant_id=$1 AND workspace_id=$2 FOR UPDATE',[this.tenant,this.id])).rows[0];
        if(previous?.lease_until&&previous.lease_until.getTime()>Date.now())throw new ApiError(503,'room_starting','The previous shared session is finishing. Reconnect in a moment.');
        const reusable=previous&&previous.base_digest===access.workspace.content_digest&&previous.base_runtime_digest===access.workspace.runtime_digest&&previous.base_generation===access.workspace.runtime_generation;
        const saved=reusable?previous.runtime:access.workspace.runtime_digest?await readArtifact(this.config,this.tenant,access.workspace.runtime_digest) as PrivateRuntime:undefined;
        if(reusable){this.sequence=Number(previous.sequence);this.persistedSequence=Number(previous.persisted_sequence);}
        const publicWork=await readArtifact(this.config,this.tenant,access.workspace.content_digest);
        this.snapshot=await this.runtime.value<SimSnapshot>('initialize',this.content.document,saved,publicWork,reusable?previous.document:saved?.sharedDocument?Buffer.from(saved.sharedDocument,'base64'):undefined);
        this.document=await this.runtime.value<Uint8Array>('document');const state=await this.runtime.value<PrivateRuntime>('checkpoint');this.sequence++;
        await tx.query(`INSERT INTO collaboration_rooms(tenant_id,workspace_id,epoch,sequence,persisted_sequence,base_digest,base_runtime_digest,runtime,document,lease_token,lease_until,updated_by,base_generation)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now()+interval '60 seconds',$11,$12)
          ON CONFLICT(tenant_id,workspace_id) DO UPDATE SET epoch=excluded.epoch,sequence=excluded.sequence,persisted_sequence=excluded.persisted_sequence,base_digest=excluded.base_digest,base_runtime_digest=excluded.base_runtime_digest,base_generation=excluded.base_generation,runtime=excluded.runtime,document=excluded.document,lease_token=excluded.lease_token,lease_until=excluded.lease_until,connections=0,feedback=NULL,updated_by=excluded.updated_by,updated_at=now()`,
        [this.tenant,this.id,this.epoch,this.sequence,this.persistedSequence,access.workspace.content_digest,access.workspace.runtime_digest,state,Buffer.from(this.document),this.token,actor.userId,access.workspace.runtime_generation]);
        await audit(tx,actor,'collaboration.opened',this.id,{resumed:!!saved});
      });
      this.timer=setInterval(()=>{if(this.tickBusy||this.closed)return;this.tickBusy=true;void this.enqueue(()=>this.tick()).catch(()=>this.close()).finally(()=>{this.tickBusy=false;});},1000);
    }catch(error){this.close();throw error;}
  }
  enqueue<T>(action:()=>Promise<T>):Promise<T>{
    if(this.closed)return Promise.reject(new ApiError(503,'room_closed','Reconnect to the shared workspace.'));
    if(this.queueLength>=40)return Promise.reject(new ApiError(429,'room_busy','Wait for the current shared actions to finish.'));
    this.queueLength++;const next=this.serial.then(action);this.serial=next.then(()=>undefined,()=>undefined).finally(()=>{this.queueLength--;});return next;
  }
  private policy(access:Awaited<ReturnType<typeof workspaceAccess>>):RoomPolicy{
    let closed=false;try{assertWritable({...access.workspace,frozen:false},access.assignment);}catch{closed=true;}
    return {canEdit:access.canEdit,canManage:access.assignment.can_manage,frozen:access.workspace.frozen,closed,liveFeedback:access.assignment.policy.liveFeedback,takeover:this.takeover,assigned:this.assigned};
  }
  private async authorize(tx:Transaction,actor:TenantIdentity,peer:Peer,edit=false){
    const access=await roomAccess(tx,actor,this.id,edit,true);
    if(access.workspace.content_digest!==this.workspace.content_digest||access.workspace.runtime_digest!==this.workspace.runtime_digest||access.workspace.runtime_generation!==this.workspace.runtime_generation){this.close();throw new ApiError(409,'room_replaced','A checkpoint or import replaced this workspace. Reconnect to the new saved state.');}
    const lease=await tx.query('UPDATE collaboration_rooms SET lease_until=now()+interval \'60 seconds\',connections=$4 WHERE tenant_id=$1 AND workspace_id=$2 AND lease_token=$3 AND lease_until>now() RETURNING workspace_id',[this.tenant,this.id,this.token,this.peers.size]);
    if(!lease.rowCount)throw new ApiError(409,'room_lease_lost','The shared session moved to another server. Reconnect.');
    this.workspace=access.workspace;this.assignment=access.assignment;
    this.assigned=Object.fromEntries((await tx.query<{device_id:string;user_id:string}>('SELECT device_id,user_id FROM workspace_device_assignments WHERE tenant_id=$1 AND workspace_id=$2',[this.tenant,this.id])).rows.map(r=>[r.device_id,r.user_id]));
    peer.policy=this.policy(access);peer.view.editing=access.canEdit;peer.view.instructor=access.assignment.can_manage;
    this.ownerIdentity=peer.identity;
    if(edit&&this.takeover&&this.takeover!==peer.id)throw new ApiError(423,'instructor_control','The instructor currently controls this workspace.');
    return access;
  }
  async join(peer:Peer){
    if(this.peers.size>=50)throw new ApiError(429,'room_capacity','This workspace already has 50 connected participants.');
    await withTenant(this.pool,peer.identity,this.tenant,async(tx,actor)=>{const scope=await this.authorize(tx,actor,peer);await recordLearningEvent(tx,actor,scope,'workspace-opened','open:'+this.id);});
    this.peers.set(peer.id,peer);this.lastActivity=Date.now();
    sendPeer(peer,{type:'hello',peer:peer.id,user:peer.identity.userId,state:this.state(peer),batch:this.batch(peer,[]),document:this.document});
    await this.publishState();
  }
  state(peer:Peer):RoomState{return {workspace:this.id,epoch:this.epoch,sequence:this.sequence,workspaceRevision:this.workspace.revision,policy:{...peer.policy,takeover:this.takeover,assigned:this.assigned},peers:[...this.peers.values()].map(p=>p.view),leases:[...this.leases.values()],playing:this.playing,rate:this.rate,dirty:this.sequence>this.persistedSequence};}
  private batch(peer:Peer,events:TraceEvent[],source?:EngineBatch):EngineBatch{
    source??=this.runtime.latestBatch;
    const visible=events.filter(event=>visibleEvent(event,peer.sessions));
    return {...source,epoch:source?.epoch??1,now:this.snapshot.now,events:visible,snapshot:visibleSnapshot(this.snapshot,peer.sessions),delta:undefined,lab:null,
      playing:this.playing,rate:this.rate,effectiveRate:this.rate*1e6,dropped:source?.dropped??0};
  }
  private async refreshPeers(){
    for(const peer of [...this.peers.values()]){
      if(peer.socket.readyState!==1||Date.now()-peer.lastSeen>35000){this.remove(peer);continue;}
      try{await withTenant(this.pool,peer.identity,this.tenant,async(tx,actor)=>{const access=await roomAccess(tx,actor,this.id);peer.policy=this.policy(access);peer.view.editing=access.canEdit;peer.view.instructor=access.assignment.can_manage;
        if(access.workspace.content_digest!==this.workspace.content_digest||access.workspace.runtime_digest!==this.workspace.runtime_digest||access.workspace.runtime_generation!==this.workspace.runtime_generation){this.close();throw new ApiError(409,'room_replaced','The workspace was restored. Reconnect.');}
      });}catch{peer.socket.close(1008,'Workspace access changed. Reconnect.');this.remove(peer);}
    }
  }
  private async publishState(events:TraceEvent[]=[],source?:EngineBatch){
    await this.refreshPeers();
    for(const peer of this.peers.values()){sendPeer(peer,{type:'state',state:this.state(peer)});if(source)sendPeer(peer,{type:'batch',sequence:this.sequence,batch:this.batch(peer,events,source)});}
  }
  private lease(peer:Peer,device:string){
    if(!this.snapshot.devices.some(d=>d.id===device))throw new ApiError(404,'device_unavailable','This device is no longer in the shared workspace.');
    if(this.assigned[device]&&this.assigned[device]!==peer.identity.userId&&!peer.policy.canManage)throw new ApiError(403,'device_assigned','Your instructor assigned this device to another learner.');
    const current=this.leases.get(device);if(current&&current.expires>Date.now()&&current.peer!==peer.id)throw new ApiError(423,'device_leased',`${current.name} is editing this device. Ask them to release it, or let the instructor take control.`);
    this.leases.set(device,{device,peer:peer.id,user:peer.identity.userId,name:peer.identity.displayName,expires:Date.now()+30000});
  }
  private async persist(tx:Transaction,actor:TenantIdentity){
    const runtime=await this.runtime.value<PrivateRuntime>('checkpoint');this.snapshot=await this.runtime.value<SimSnapshot>('snapshot');this.document=await this.runtime.value<Uint8Array>('document');
    if(Buffer.byteLength(JSON.stringify(runtime))>24*1024*1024)throw new ApiError(413,'room_size','The shared history reached its storage limit. Reconnect to the last durable state.');
    const changed=await tx.query(`UPDATE collaboration_rooms SET sequence=$4,persisted_sequence=$5,runtime=$6,document=$7,base_digest=$8,base_runtime_digest=$9,base_generation=$12,lease_until=now()+interval '60 seconds',connections=$10,updated_by=$11,updated_at=now()
      WHERE tenant_id=$1 AND workspace_id=$2 AND lease_token=$3 AND lease_until>now()`,[this.tenant,this.id,this.token,this.sequence,this.persistedSequence,runtime,Buffer.from(this.document),this.workspace.content_digest,this.workspace.runtime_digest,this.peers.size,actor.userId,this.workspace.runtime_generation]);
    if(!changed.rowCount)throw new ApiError(409,'room_lease_lost','This simulation no longer owns the shared workspace. Reconnect.');
  }
  private async saved(tx:Transaction,actor:TenantIdentity,input:unknown){
    const previous=await readArtifact(this.config,this.tenant,this.workspace.content_digest) as {responses?:Record<string,string>};
    const responses=(input as {responses?:Record<string,string>}|undefined)?.responses??previous.responses??{};
    if(Object.keys(responses).length>100||Object.keys(responses).some(id=>!this.content.manualRubric.some(c=>c.id===id)))throw new ApiError(400,'rubric_response','Respond only to this assignment’s rubric criteria.');
    this.operationChanged=true;this.playing=false;await this.runtime.value('leaveReview');const runtime=await this.runtime.value<PrivateRuntime>('checkpoint');
    runtime.sharedDocument=Buffer.from(await this.runtime.value<Uint8Array>('document')).toString('base64');
    const contentDigest=await storeArtifact(tx,actor,this.config,{topology:publicTopology(runtime.evidence.topology),responses}),runtimeDigest=await storeArtifact(tx,actor,this.config,runtime);
    await tx.query('UPDATE workspaces SET content_digest=$3,runtime_digest=$4,revision=revision+1,updated_at=now() WHERE tenant_id=$1 AND id=$2',[this.tenant,this.id,contentDigest,runtimeDigest]);
    this.workspace={...this.workspace,content_digest:contentDigest,runtime_digest:runtimeDigest,revision:this.workspace.revision+1};
    await audit(tx,actor,'collaboration.saved',this.id,{sequence:this.sequence+1});return {id:this.id,revision:this.workspace.revision};
  }
  private async call(tx:Transaction,actor:TenantIdentity,peer:Peer,method:string,args:unknown[]):Promise<RuntimeReply<unknown>>{
    if(method==='classroomMessage'){
      if(!peer.policy.canManage)throw new ApiError(403,'instructor_required','Only an instructor may broadcast to this workspace.');
      const text=String(args[0]);if(text.length>4000)throw new ApiError(400,'message_limit','Use a message of at most 4000 characters.');
      this.notices.push({author:peer.identity.displayName,message:text});return {ok:true,result:{delivered:true},batches:[]};
    }
    if(method==='classroomTopology'){
      if(!peer.policy.canManage)throw new ApiError(403,'instructor_required','Only an instructor may replace the shared topology.');
      if((this.content.document as LabDocument).faults?.length)throw new ApiError(409,'fault_origin_required','This fault scenario must retain its published initial topology. Use a checkpoint to restore it.');
      if(Number((await tx.query<{count:string}>('SELECT count(*) FROM workspace_checkpoints WHERE tenant_id=$1 AND workspace_id=$2',[this.tenant,this.id])).rows[0]!.count)>=200)throw new ApiError(409,'checkpoint_limit','This workspace has reached its checkpoint limit.');
      await this.saved(tx,actor,undefined);
      await tx.query(`INSERT INTO workspace_checkpoints(tenant_id,id,workspace_id,created_by,name,description,lab_revision_id,engine_build,content_digest,runtime_digest,workspace_revision)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,[this.tenant,randomUUID(),this.id,actor.userId,'Before instructor topology',String(args[1]),this.workspace.lab_revision_id,this.workspace.engine_build,this.workspace.content_digest,this.workspace.runtime_digest,this.workspace.revision]);
      const replacement=new ClassroomRuntime(this.runtimeSource);let snapshot:SimSnapshot;
      try{snapshot=await replacement.value<SimSnapshot>('initialize',this.content.document,undefined,{topology:args[0]});}catch(error){replacement.close();throw error;}
      this.runtime.close();this.runtime=replacement;this.snapshot=snapshot;this.epoch=randomUUID();this.leases.clear();this.takeover=null;this.abandonedSessions.clear();this.abandonedCaptures.clear();
      for(const member of this.peers.values()){member.sessions.clear();member.captures.clear();}
      const result=await this.saved(tx,actor,undefined);await audit(tx,actor,'collaboration.topology_broadcast',this.id,{reason:String(args[1])});
      this.notices.push({author:peer.identity.displayName,message:'A new class topology is ready. Reconnect to open it. The previous network is preserved in workspace history.'});return {ok:true,result,batches:[]};
    }
    if(observationMethods.has(method))return {ok:true,result:undefined,batches:[]};
    if(method==='lease'){this.lease(peer,String(args[0]));return {ok:true,result:true,batches:[]};}
    if(method==='releaseLease'){const device=String(args[0]);if(this.leases.get(device)?.peer===peer.id)this.leases.delete(device);return {ok:true,result:true,batches:[]};}
    if(method==='takeover'){
      if(!peer.policy.canManage)throw new ApiError(403,'instructor_required','Only the instructor can take over a workspace.');
      const body=args[0] as {enabled:boolean;reason:string};
      this.operationChanged=true;
      if(body.enabled){this.takeover=peer.id;this.leases.clear();this.playing=false;}else if(this.takeover===peer.id||peer.policy.canManage)this.takeover=null;
      await audit(tx,actor,body.enabled?'collaboration.takeover':'collaboration.control_released',this.id,{reason:body.reason});
      this.notices.push({author:peer.identity.displayName,message:body.enabled?'The instructor has taken control of this workspace.':'The instructor released control of this workspace.'});
      return {ok:true,result:true,batches:[]};
    }
    if(method==='assignDevices'){
      if(!peer.policy.canManage)throw new ApiError(403,'instructor_required','Only the instructor can assign devices.');
      const changes=args[0] as Record<string,string|null>;
      const eligible=new Set((await tx.query<{user_id:string}>(`SELECT e.user_id FROM enrollments e JOIN memberships m ON m.tenant_id=e.tenant_id AND m.user_id=e.user_id WHERE e.tenant_id=$1 AND e.class_id=$2 AND e.state='active' AND m.state='active'
        AND (e.user_id=$3 OR EXISTS(SELECT 1 FROM workspace_members w WHERE w.tenant_id=e.tenant_id AND w.workspace_id=$4 AND w.user_id=e.user_id AND w.role='editor'))`,[this.tenant,this.assignment.class_id,this.workspace.owner_id,this.id])).rows.map(r=>r.user_id));
      for(const [device,user] of Object.entries(changes)){if(!this.snapshot.devices.some(d=>d.id===device)||user&&!eligible.has(user))throw new ApiError(400,'device_assignment','Assign existing devices to active editors of this workspace.');}
      this.operationChanged=true;for(const [device,user] of Object.entries(changes)){
        if(user)await tx.query('INSERT INTO workspace_device_assignments(tenant_id,workspace_id,device_id,user_id,assigned_by) VALUES($1,$2,$3,$4,$5) ON CONFLICT(tenant_id,workspace_id,device_id) DO UPDATE SET user_id=excluded.user_id,assigned_by=excluded.assigned_by,created_at=now()',[this.tenant,this.id,device,user,actor.userId]);
        else await tx.query('DELETE FROM workspace_device_assignments WHERE tenant_id=$1 AND workspace_id=$2 AND device_id=$3',[this.tenant,this.id,device]);
        this.leases.delete(device);if(user)this.assigned[device]=user;else delete this.assigned[device];
      }
      await audit(tx,actor,'collaboration.devices_assigned',this.id,{count:Object.keys(changes).length});return {ok:true,result:true,batches:[]};
    }
    if(method==='save')return {ok:true,result:await this.saved(tx,actor,args[0]),batches:[]};
    if(method==='checkLab'){
      if(!peer.policy.liveFeedback&&!peer.policy.canManage)throw new ApiError(403,'practice_disabled','Practice feedback is disabled for this assignment.');
      const grade=await this.runtime.value<AutomaticGrade>('evaluate');return {ok:true,result:peer.policy.canManage?grade:learnerFeedback(grade,this.content.document as Parameters<typeof learnerFeedback>[1]),batches:[]};
    }
    if(method==='fault'){
      if(!peer.policy.canManage)throw new ApiError(403,'instructor_required','Only the instructor can inject a classroom fault.');
      const body=args[0] as {delay?:number;fault:unknown;reason:string};
      if(!body||!Number.isFinite(body.delay??0)||(body.delay??0)<0||(body.delay??0)>3600e9||typeof body.reason!=='string'||!body.reason.trim()||body.reason.length>2000)throw new ApiError(400,'fault_input','Choose a bounded delay, fault and reason.');
      const fault=body.fault as {kind?:unknown;target?:{device?:unknown;link?:unknown;port?:unknown}}|null,target=fault?.target;
      if(!target||typeof target!=='object')throw new ApiError(400,'fault_input','Choose a fault target.');
      const device=typeof target.device==='string'?this.snapshot.devices.find(d=>d.id===target.device):undefined;
      if(target.device!==undefined&&!device||target.link!==undefined&&!this.snapshot.links.some(link=>link.id===target.link)||target.port!==undefined&&(!device||!device.ports.some(port=>port.id===target.port)))throw new ApiError(422,'simulation_refused','The classroom fault target does not exist in this workspace.');
      if(['power-loss','config-fragment'].includes(String(fault?.kind))&&!target.device||fault?.kind==='cable-cut'&&!target.link)throw new ApiError(400,'fault_input','This fault needs a device or link target.');
      this.operationChanged=true;const result=await this.runtime.call('fault',this.snapshot.now+(body.delay??0),body.fault);if(result.ok)await audit(tx,actor,'collaboration.fault_injected',this.id,{reason:body.reason});return result;
    }
    if(sessionMethods.has(method)){const device=peer.sessions.get(String(args[0]));if(!device)throw new ApiError(403,'session_owner','Open your own CLI session for this device.');if(!readMethods.has(method))this.lease(peer,device);}
    if(method==='securityCommand'){
      const command=args[0] as SecurityCommand,savedScope=(this.content.document as LabDocument).topology.security?.range,scope=savedScope?.format==='netforge.range-state/1'?savedScope.definition:savedScope;
      if(scope&&(command.kind==='endpoint-command'||command.actor!==scope.learnerActor||command.kind==='range.pause'))throw new ApiError(403,'range_identity','Use the learner identity assigned by this exercise.');
      if(command.kind==='endpoint-command')this.lease(peer,command.device);
      if(command.kind==='range.start'){this.lease(peer,command.source);if(command.target!==command.source)this.lease(peer,command.target);}
      if(command.kind==='range.cancel'){
        const response=await this.runtime.call('exportTopology');if(!response.ok)throw new ApiError(409,'range_state','The current range state is unavailable.');
        const range=(response.result as Topology).security?.range,action=range?.format==='netforge.range-state/1'?range.actions.find(a=>a.id===command.action):undefined;
        if(!action||action.actor!==command.actor)throw new ApiError(403,'range_action_owner','Choose an action owned by the assigned learner actor.');
        this.lease(peer,action.source);if(action.target!==action.source)this.lease(peer,action.target);
      }
    }
    if(method==='addDevice'&&(args[0] as {endpoint?:unknown})?.endpoint!==undefined)throw new ApiError(403,'range_identity','Endpoint identities must come from the published exercise.');
    if(deviceMethods.has(method)||method==='removeDevice')this.lease(peer,String(args[0]));
    if(method==='addLink'){const spec=args[0] as {a?:{device?:string};b?:{device?:string}};this.lease(peer,String(spec?.a?.device));this.lease(peer,String(spec?.b?.device));}
    if(method==='removeLink'||method==='setImpairments'){const link=this.snapshot.links.find(l=>l.id===args[0]);if(!link)throw new ApiError(404,'link_unavailable','This link is no longer in the shared workspace.');this.lease(peer,link.a.device);this.lease(peer,link.b.device);}
    if(method==='addDevice'&&this.snapshot.devices.length>=200||method==='addLink'&&this.snapshot.links.length>=1000)throw new ApiError(409,'topology_limit','The shared workspace reached its topology limit.');
    if(captureMethods.has(method)&&!peer.captures.has(String(args[0]))&&!peer.policy.canManage)throw new ApiError(403,'capture_owner','Choose a capture opened in your session.');
    if(['startCapture','importCapture'].includes(method)&&peer.captures.size>=10)throw new ApiError(409,'capture_limit','Remove an existing capture before opening another.');
    if(method==='play'){this.operationChanged=true;this.playing=true;return {ok:true,result:undefined,batches:[]};}
    if(method==='pause'){this.operationChanged=true;this.playing=false;return this.runtime.call('pause');}
    if(method==='setRate'){this.operationChanged=true;this.rate=args[0] as number;return {ok:true,result:undefined,batches:[]};}
    if(clockMethods.has(method))this.playing=false;
    if(!readMethods.has(method))this.operationChanged=true;const result=await this.runtime.call(method,...args);
    if(result.ok){
      if(method==='cliOpen')peer.sessions.set((result.result as {id:string}).id,String(args[0]));
      if(method==='cliClose')peer.sessions.delete(String(args[0]));
      if(['startCapture','importCapture'].includes(method))peer.captures.add((result.result as {id:string}).id);
      if(method==='removeCapture')peer.captures.delete(String(args[0]));
      if(method==='captures'||method==='listCaptures')result.result=(result.result as {id:string}[]).filter(c=>peer.captures.has(c.id)||peer.policy.canManage);
      if(method==='exportTopology')result.result=publicTopology(result.result as Topology);
      result.result=visibleResult(method,result.result,peer.sessions);
    }
    return result;
  }
  async message(peer:Peer,input:RoomInput,instructorOnly=false){
    peer.lastSeen=Date.now();this.lastActivity=Date.now();
    if(input.kind==='heartbeat'||input.kind==='presence'){
      await withTenant(this.pool,peer.identity,this.tenant,async(tx,actor)=>{await this.authorize(tx,actor,peer);});
      if(input.kind==='presence'){peer.view.selected=input.selected;peer.view.cursor=input.cursor;}
      for(const lease of this.leases.values())if(lease.peer===peer.id)lease.expires=Date.now()+30000;
      // Presence is coalesced into the next room tick; a pointer move does not trigger fifty authorization queries.
      return;
    }
    if(input.epoch!==this.epoch)throw new ApiError(409,'room_epoch','The shared workspace changed. Reconnect before applying local edits.');
    if(input.kind==='call')validateCall(input.method,input.args);
    const method=input.kind==='edit'?'edit':input.method,read=input.kind==='call'&&(readMethods.has(method)||observationMethods.has(method)||method==='checkLab');
    let changed=false,reply:RuntimeReply<unknown>|undefined;this.operationChanged=false;this.notices=[];const previousLeases=new Map(this.leases);
    const hash=createHash('sha256').update(encodeRoom(input)).digest('hex');
    try{
      await withTenant(this.pool,peer.identity,this.tenant,async(tx,actor)=>{
        const management=method==='takeover'||method==='assignDevices'||method==='classroomMessage';await this.authorize(tx,actor,peer,!read&&!management);
        if(instructorOnly&&!peer.policy.canManage)throw new ApiError(403,'instructor_required','This classroom action no longer has an authorized instructor.');
        const previous=(await tx.query<{user_id:string;request_hash:string;response:unknown}>('SELECT user_id,request_hash,response FROM collaboration_commands WHERE tenant_id=$1 AND workspace_id=$2 AND epoch=$3 AND id=$4',[this.tenant,this.id,this.epoch,input.id])).rows[0];
        if(previous){
          if(previous.user_id!==actor.userId||previous.request_hash!==hash)throw new ApiError(409,'command_conflict','This shared request identifier was used for another action.');
          const cached=decodeRoom(JSON.stringify(previous.response)) as RuntimeReply<unknown>&{snapshotResult?:'direct'|'nested'};
          if(cached.snapshotResult){const snapshot=visibleSnapshot(this.snapshot,peer.sessions);cached.result=cached.snapshotResult==='direct'?{...snapshot,...cached.result as object}:{...cached.result as object,snapshot};}
          reply=cached;return;
        }
        const pendingInput=input.kind==='call'&&method==='cliExec'&&pendingCliInput(this.snapshot.sessions,String(input.args[0]));
        if(input.kind==='edit'){
          const proposed=await this.runtime.value<{devices:string[];notes:{id:string;owner:string|null}[]}>('prepareDocument',input.update);
          if(proposed.notes.some(note=>note.owner&&note.owner!==actor.userId&&!peer.policy.canManage))throw new ApiError(403,'note_owner','Only the note author or instructor can edit this note.');
          for(const device of proposed.devices)this.lease(peer,device);
          this.operationChanged=true;reply=await this.runtime.call('commitDocument',actor.userId,peer.policy.canManage);
        }else{
          if(instructorOnly&&['stepTime','fault'].includes(method))this.notices.push({author:peer.identity.displayName,message:method==='stepTime'?'The instructor advanced the shared simulation.':'The instructor updated the classroom exercise.'});
          reply=await this.call(tx,actor,peer,method,input.args);
          if(reply.ok){let index=0;for(const observation of commandObservations(method,input.args,reply.result,pendingInput))await recordLearningEvent(tx,actor,{workspace:this.workspace,assignment:{...this.assignment,can_manage:peer.policy.canManage}},'command',`room:${this.epoch}:${input.id}:${index++}`,observation.label,observation.error);}
        }
        const wasClean=this.sequence===this.persistedSequence;
        changed=!read;if(changed)this.sequence++;
        if(method==='save'||method==='classroomTopology'||wasClean&&['lease','releaseLease','takeover','assignDevices','classroomMessage'].includes(method))this.persistedSequence=this.sequence;
        if(changed){
          await this.persist(tx,actor);
          // Store the acknowledgement, not a second full network snapshot for every clock tick.
          const cached:RuntimeReply<unknown>&{snapshotResult?:'direct'|'nested'}={...reply!,batches:[]};
          if(cached.result&&typeof cached.result==='object'){
            if('sessions' in cached.result&&'devices' in cached.result){cached.snapshotResult='direct';cached.result='runStopped' in cached.result?{runStopped:cached.result.runStopped}:{};}
            else if('snapshot' in cached.result){const {snapshot:_,...rest}=cached.result;cached.snapshotResult='nested';cached.result=rest;}
          }
          if(Buffer.byteLength(encodeRoom(cached))>900_000){cached.result=undefined;cached.ok=false;cached.message='The action completed, but its response exceeded the retry cache limit. Inspect the current workspace before repeating it.';}
          await tx.query('INSERT INTO collaboration_commands(tenant_id,workspace_id,epoch,id,user_id,sequence,request_hash,response) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',[this.tenant,this.id,this.epoch,input.id,actor.userId,this.sequence,hash,JSON.parse(encodeRoom(cached))]);
          if(instructorOnly&&reply?.ok)await tx.query('INSERT INTO classroom_action_receipts(tenant_id,id,workspace_id,sequence,created_by) VALUES($1,$2,$3,$4,$5)',[this.tenant,input.id,this.id,this.sequence,actor.userId]);
          await tx.query("DELETE FROM collaboration_commands WHERE tenant_id=$1 AND workspace_id=$2 AND (epoch<>$3 OR created_at<now()-interval '1 hour')",[this.tenant,this.id,this.epoch]);
        }
      });
    }catch(error){if(changed||this.operationChanged)this.close();else{this.leases.clear();for(const [id,lease] of previousLeases)this.leases.set(id,lease);}throw error;}
    if(!reply)throw new Error('Missing shared response');
    sendPeer(peer,{type:'response',id:input.id,ok:reply.ok,...(reply.ok?{result:reply.result}:{code:'simulation_refused',message:reply.message})});
    if(changed){
      if(method==='classroomTopology'){await this.refreshPeers();for(const target of this.peers.values())for(const notice of this.notices)sendPeer(target,{type:'notice',...notice});void this.close();return reply;}
      const events=reply.batches.flatMap(b=>b.events).slice(-2048),source=reply.batches.at(-1)??{epoch:1,now:this.snapshot.now,events:[],playing:false,rate:this.rate,effectiveRate:this.rate*1e6,dropped:0};
      await this.publishState(events,source);for(const target of this.peers.values())sendPeer(target,{type:'document',sequence:this.sequence,document:this.document});
      for(const target of this.peers.values())for(const notice of this.notices)sendPeer(target,{type:'notice',...notice});
      if(method==='save')for(const target of this.peers.values())sendPeer(target,{type:'saved',workspace:this.id,revision:this.workspace.revision});
      await this.feedback();
    }
    return reply;
  }
  /** Called by the leased classroom queue, using the instructor's revalidated identity. Never a public RPC. */
  async instructorAction(identity:SessionIdentity,id:string,action:ClassAction){
    const peer:Peer={id:randomUUID(),identity,socket:{readyState:0,bufferedAmount:0,send(){},close(){}},view:{id:'',user:identity.userId,name:identity.displayName,instructor:true,editing:true,selected:null,cursor:null},policy:{canEdit:true,canManage:true,frozen:false,closed:false,liveFeedback:false,takeover:null,assigned:{}},sessions:new Map(),captures:new Set(),lastSeen:Date.now(),pending:0,window:Date.now(),messages:0,bytes:0};
    let method:string,args:unknown[];
    if(action.kind==='message'){method='classroomMessage';args=[action.text];}
    else if(action.kind==='step'){method='stepTime';args=[action.seconds*1e9];}
    else if(action.kind==='fault'){method='fault';args=[{reason:action.reason,delay:action.delay*1e9,fault:action.fault}];}
    else if(action.kind==='topology'){method='classroomTopology';args=[action.topology,action.reason];}
    else throw new ApiError(400,'action_kind','This classroom action is handled by the HTTP API.');
    const reply=await this.message(peer,{kind:'call',id,epoch:this.epoch,method,args},true);
    if(!reply?.ok)throw new ApiError(422,'simulation_refused',reply?.message??'The classroom action was refused.');
    return {sequence:this.sequence,workspaceRevision:this.workspace.revision};
  }
  private async feedback(){
    if(!this.assignment.policy.liveFeedback){this.feedbackPending=false;return;}
    if(Date.now()-this.lastFeedback<2000){this.feedbackPending=true;return;}
    this.feedbackPending=false;this.lastFeedback=Date.now();
    try{const grade=await this.runtime.value<AutomaticGrade>('evaluate');
      if(this.ownerIdentity)await withTenant(this.pool,this.ownerIdentity,this.tenant,async tx=>{await tx.query('UPDATE collaboration_rooms SET feedback=$4 WHERE tenant_id=$1 AND workspace_id=$2 AND lease_token=$3 AND sequence=$5',[this.tenant,this.id,this.token,{score:grade.score,total:grade.total,sequence:this.sequence},this.sequence]);});
      for(const peer of this.peers.values())if(peer.policy.liveFeedback||peer.policy.canManage)sendPeer(peer,{type:'feedback',sequence:this.sequence,grade:peer.policy.canManage?grade:learnerFeedback(grade,this.content.document as Parameters<typeof learnerFeedback>[1])});}
    catch{for(const peer of this.peers.values())sendPeer(peer,{type:'notice',message:'Live feedback is temporarily unavailable. Save and submit for isolated assessment.'});}
  }
  private async tick(){
    await this.refreshPeers();for(const [id,lease] of this.leases)if(lease.expires<=Date.now())this.leases.delete(id);
    if(!this.peers.size){this.playing=false;if(this.abandonedSessions.size||Date.now()-this.lastActivity>15000)this.close();return;}
    const peer=[...this.peers.values()].find(p=>p.policy.canEdit&&!p.policy.frozen&&!p.policy.closed&&(!this.takeover||this.takeover===p.id))??this.peers.values().next().value!;
    if(peer.policy.frozen||peer.policy.closed||!peer.policy.canEdit)this.playing=false;
    let reply:RuntimeReply<unknown>|undefined;
    await withTenant(this.pool,peer.identity,this.tenant,async(tx,actor)=>{
      await this.authorize(tx,actor,peer,this.playing);
      if(this.abandonedSessions.size||this.abandonedCaptures.size){
        for(const id of this.abandonedSessions)await this.runtime.value('cliClose',id);
        for(const id of this.abandonedCaptures)await this.runtime.value('removeCapture',id);
        this.abandonedSessions.clear();this.abandonedCaptures.clear();this.sequence++;await this.persist(tx,actor);
      }
      if(this.playing){reply=await this.runtime.call('advance',Math.min(90e9,1e9*this.rate));if(!reply.ok)throw new ApiError(422,'simulation_refused',reply.message??'The clock could not advance.');this.sequence++;await this.persist(tx,actor);}
    });
    if(reply){await this.publishState(reply.batches.flatMap(b=>b.events).slice(-2048),reply.batches.at(-1));await this.feedback();}else{await this.publishState();if(this.feedbackPending)await this.feedback();}
  }
  remove(peer:Peer){
    this.peers.delete(peer.id);for(const [id,lease] of this.leases)if(lease.peer===peer.id)this.leases.delete(id);
    if(this.takeover===peer.id){this.takeover=null;this.playing=false;}
    if(peer.socket.readyState===1)peer.socket.close(1000,'Shared session ended.');
    for(const id of peer.sessions.keys())this.abandonedSessions.add(id);for(const id of peer.captures)this.abandonedCaptures.add(id);
  }
  close():Promise<void>{if(this.closed)return this.stopping;this.closed=true;if(this.timer)clearInterval(this.timer);this.playing=false;this.runtime?.close();
    const identity=this.ownerIdentity;for(const peer of this.peers.values()){sendPeer(peer,{type:'notice',message:'The shared simulation stopped. Reconnect to its last durable state.'});peer.socket.close(1012,'Reconnect to the saved shared state.');}this.peers.clear();this.onClose();
    if(identity)this.stopping=withTenant(this.pool,identity,this.tenant,async tx=>{await tx.query('UPDATE collaboration_rooms SET lease_until=now(),connections=0 WHERE tenant_id=$1 AND workspace_id=$2 AND lease_token=$3',[this.tenant,this.id,this.token]);}).catch(()=>{});return this.stopping;
  }
  report(peer:Peer,input:RoomInput,error:unknown){const detail=failure(error);if('id' in input)sendPeer(peer,{type:'response',id:input.id,ok:false,...detail});else{sendPeer(peer,{type:'notice',message:detail.message});if(error instanceof ApiError&&[401,403,404].includes(error.status))peer.socket.close(1008,'Workspace access changed.');}}
}
