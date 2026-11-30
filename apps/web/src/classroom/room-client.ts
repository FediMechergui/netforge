import * as Y from 'yjs';
import type { EngineApi,EngineBatch } from '../bridge/protocol';
import { applySharedBatch,enterSharedEngine,initEngine,leaveSharedEngine } from '../bridge/client';
import { store } from '../store/store';
import { decodeRoom,encodeRoom,type RoomEvent,type RoomState } from './room-protocol';
import { clearSharedRoom,getSharedRoom,updateSharedRoom,type RoomNote } from './room-state';
import { schoolPath,schoolRequest } from './client';
import type { Workspace } from './assessment-types';

const personalOnly=new Set(['init','reset','loadTopology','loadLabDocument','loadLab','loadScenario','resumeEvidence','captureEvidence','subscribe','unsubscribe']);
export class RoomClient {
  socket:WebSocket|undefined;state:RoomState|undefined;peer='';user='';document=new Y.Doc();batch:EngineBatch|undefined;
  readonly api:EngineApi;private connected=false;private heartbeat:ReturnType<typeof setInterval>|undefined;private unsent:unknown[]=[];
  private pending=new Map<string,{resolve:(value:unknown)=>void;reject:(error:Error)=>void;timer:ReturnType<typeof setTimeout>}>();
  private edits:Promise<unknown>=Promise.resolve();private stopPresence:(()=>void)|undefined;private presenceAt=0;
  constructor(readonly school:string,readonly workspace:string,readonly title:string){
    this.api=new Proxy({} as EngineApi,{get:(_target,property)=>{
      if(property==='then'||typeof property!=='string')return undefined;
      if(personalOnly.has(property))return ()=>Promise.reject(new Error('Leave the shared workspace before loading other content. Save your classroom work first.'));
      if(property==='moveDevice')return (device:string,position:{x:number;y:number})=>this.edit(doc=>doc.getMap('layout').set(device,position));
      return (...args:unknown[])=>this.call(property,...args);
    }});
  }
  async connect(){
    this.connected=false;updateSharedRoom({client:this,status:'connecting',state:null,notes:[],feedback:null,error:'',notice:''});
    const url=new URL(`/collaboration/v1/schools/${encodeURIComponent(this.school)}/workspaces/${encodeURIComponent(this.workspace)}`,location.origin);url.protocol=url.protocol==='https:'?'wss:':'ws:';
    const socket=this.socket=new WebSocket(url,'netforge.room.v1');
    await new Promise<void>((resolve,reject)=>{
      const deadline=setTimeout(()=>{socket.close();reject(new Error('The shared workspace did not open in time. Check your school connection.'));},35_000);let ready=false;
      socket.addEventListener('message',event=>{
        if(socket!==this.socket)return;
        try{
          const message=decodeRoom(String(event.data)) as RoomEvent;
          if(message.type==='hello'){
            clearTimeout(deadline);ready=true;this.connected=true;this.state=message.state;this.peer=message.peer;this.user=message.user;this.batch=message.batch;
            this.document.destroy();this.document=new Y.Doc();Y.applyUpdate(this.document,message.document,'server');this.publishDocument();updateSharedRoom({status:'connected',state:this.state,error:''});resolve();return;
          }
          this.receive(message);
        }catch{updateSharedRoom({error:'The shared service sent an unreadable update. Reconnect to restore the latest state.'});socket.close(1002);}
      });
      socket.addEventListener('close',()=>{
        clearTimeout(deadline);if(socket!==this.socket)return;this.connected=false;this.stopPresence?.();if(this.heartbeat)clearInterval(this.heartbeat);
        const error=new Error('The shared connection ended. A pending action may have been accepted. Reconnect and inspect the server state before repeating it.');
        for(const request of this.pending.values()){clearTimeout(request.timer);request.reject(error);}this.pending.clear();
        if(getSharedRoom().client===this)updateSharedRoom({status:'disconnected',error:ready?error.message:'The shared workspace could not open. Sign in again, check access, and retry.'});
        if(!ready)reject(error);
      });
      socket.addEventListener('error',()=>{});
    });
    this.heartbeat=setInterval(()=>this.send({kind:'heartbeat'}),10_000);
    this.stopPresence=store.subscribe((state,previous)=>{if(state.selection!==previous.selection)this.presence();});this.presence();
  }
  private receive(event:RoomEvent){
    if(event.type==='state'){this.state=event.state;updateSharedRoom({state:event.state});}
    if(event.type==='batch'){this.batch=event.batch;applySharedBatch(event.batch);}
    if(event.type==='document'){Y.applyUpdate(this.document,event.document,'server');this.publishDocument();}
    if(event.type==='feedback')updateSharedRoom({feedback:event.grade});
    if(event.type==='notice')updateSharedRoom({notice:(event.author?event.author+': ':'')+event.message});
    if(event.type==='saved'){if(this.state)this.state={...this.state,workspaceRevision:event.revision};updateSharedRoom({state:this.state??null,notice:'Shared workspace saved at revision '+event.revision+'.'});window.dispatchEvent(new CustomEvent('netforge:workspace-saved',{detail:{school:this.school,id:event.workspace,revision:event.revision}}));}
    if(event.type==='response'){
      const request=this.pending.get(event.id);if(!request)return;clearTimeout(request.timer);this.pending.delete(event.id);
      if(event.ok)request.resolve(event.result);else request.reject(new Error(event.message??'The shared action was refused.'));
    }
  }
  private publishDocument(){updateSharedRoom({notes:[...this.document.getMap<Omit<RoomNote,'id'>>('notes')].map(([id,note])=>({id,...note}))});}
  private send(value:unknown){if(this.socket?.readyState===WebSocket.OPEN)this.socket.send(encodeRoom(value));}
  private request(input:Record<string,unknown>):Promise<unknown>{
    if(!this.connected||!this.state)return Promise.reject(new Error('Reconnect to the shared workspace before editing.'));
    if(this.pending.size>=16)return Promise.reject(new Error('Wait for the current shared actions to finish.'));
    const id=crypto.randomUUID();return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{this.pending.delete(id);reject(new Error('The shared action has not been acknowledged. Reconnect and inspect the saved state before repeating it.'));this.socket?.close();},35_000);
      this.pending.set(id,{resolve,reject,timer});this.send({...input,id,epoch:this.state!.epoch});
    });
  }
  call(method:string,...args:unknown[]){return this.request({kind:'call',method,args});}
  edit(action:(doc:Y.Doc)=>void):Promise<void>{
    const operation=async()=>{
      const candidate=new Y.Doc();Y.applyUpdate(candidate,Y.encodeStateAsUpdate(this.document));const vector=Y.encodeStateVector(candidate);
      try{action(candidate);const update=Y.encodeStateAsUpdate(candidate,vector);await this.request({kind:'edit',update});Y.applyUpdate(this.document,update,'accepted');this.publishDocument();}
      catch(error){this.unsent.push(candidate.toJSON());if(this.unsent.length>20)this.unsent.shift();updateSharedRoom({error:error instanceof Error?error.message:'This edit was not accepted.'});throw error;}
      finally{candidate.destroy();}
    };
    const next=this.edits.then(operation);this.edits=next.catch(()=>{});return next;
  }
  note(note:RoomNote|null,id=note?.id??''){return this.edit(doc=>{const notes=doc.getMap('notes');if(note){const {id:_,...value}=note;notes.set(id,value);}else notes.delete(id);});}
  conflicts(){return {format:'netforge.unaccepted-shared-edits/1',workspace:this.workspace,edits:this.unsent};}
  get conflictCount(){return this.unsent.length;}
  presence(cursor?:{x:number;y:number}|null){
    if(!this.connected||Date.now()-this.presenceAt<150)return;this.presenceAt=Date.now();const selection=store.getState().selection;
    this.send({kind:'presence',selected:selection?.kind==='device'?selection.id:selection?.kind==='port'?selection.ref.device:selection?.kind==='slot'?selection.device:null,cursor:cursor??null});
  }
  async save(responses?:Record<string,string>):Promise<Workspace>{await this.edits;await this.call('save',responses?{responses}:{});return schoolRequest<Workspace>(schoolPath(this.school,'/workspaces/'+this.workspace));}
  async reconnect(){this.stop();await this.connect();await enterSharedEngine(this.api,this.batch!);}
  stop(){this.connected=false;this.stopPresence?.();this.stopPresence=undefined;if(this.heartbeat)clearInterval(this.heartbeat);this.heartbeat=undefined;for(const request of this.pending.values()){clearTimeout(request.timer);request.reject(new Error('Shared connection closed. Inspect the saved state before repeating pending actions.'));}this.pending.clear();this.socket?.close(1000,'Leaving shared workspace.');}
}

export async function openSharedRoom(school:string,workspace:string,title:string){
  const old=getSharedRoom().client;if(old?.school===school&&old.workspace===workspace){if(getSharedRoom().status!=='connected')await old.reconnect();return old;}
  if(old){old.stop();await leaveSharedEngine();}
  await initEngine();const client=new RoomClient(school,workspace,title);
  try{await client.connect();await enterSharedEngine(client.api,client.batch!);return client;}
  catch(error){client.stop();throw error;}
}
export async function leaveSharedRoom(){const client=getSharedRoom().client;client?.stop();clearSharedRoom();await leaveSharedEngine();}
