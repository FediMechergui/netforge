import { Worker } from 'node:worker_threads';
import type { EngineBatch } from '../../../web/src/bridge/protocol';
import { ApiError } from '../errors.ts';

export interface RuntimeReply<T> {ok:boolean;result:T;message?:string;batches:EngineBatch[]}
export class ClassroomRuntime {
  latestBatch:EngineBatch|undefined;
  private worker:Worker;private next=0;private dead=false;
  private pending=new Map<number,{resolve:(value:RuntimeReply<unknown>)=>void;reject:(error:Error)=>void;timer:ReturnType<typeof setTimeout>}>();
  constructor(source=new URL('../../dist/classroom-worker.mjs',import.meta.url)){
    this.worker=new Worker(source,{resourceLimits:{maxOldGenerationSizeMb:768,maxYoungGenerationSizeMb:64,stackSizeMb:8},env:{}});
    this.worker.on('message',(message:RuntimeReply<unknown> & {id:number})=>{const request=this.pending.get(message.id);if(!request)return;this.latestBatch=message.batches.at(-1)??this.latestBatch;clearTimeout(request.timer);this.pending.delete(message.id);request.resolve(message);});
    this.worker.on('error',()=>this.close());this.worker.on('exit',()=>this.close());
  }
  async call<T=unknown>(method:string,...args:unknown[]):Promise<RuntimeReply<T>>{
    if(this.dead)throw new ApiError(503,'room_unavailable','The shared simulation stopped. Reconnect to its last durable state.');
    const id=++this.next;
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{this.close();},30_000);
      this.pending.set(id,{resolve:resolve as (value:RuntimeReply<unknown>)=>void,reject,timer});this.worker.postMessage({id,method,args});
    });
  }
  async value<T=unknown>(method:string,...args:unknown[]):Promise<T>{const response=await this.call<T>(method,...args);if(!response.ok)throw new ApiError(422,'simulation_refused',response.message??'The simulation refused this action.');return response.result;}
  close(){if(this.dead)return;this.dead=true;for(const request of this.pending.values()){clearTimeout(request.timer);request.reject(new ApiError(503,'room_unavailable','The shared simulation reached a resource limit or stopped. Reconnect to its last durable state.'));}this.pending.clear();void this.worker.terminate();}
}
