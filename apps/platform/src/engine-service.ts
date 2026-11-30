import { Worker } from 'node:worker_threads';
import { readFile } from 'node:fs/promises';
import { ApiError } from './errors.ts';

let build:Promise<string>|undefined;
export function engineBuild():Promise<string>{
  return build??=(async()=>{
    const value=JSON.parse(await readFile(new URL('../dist/engine-build.json',import.meta.url),'utf8')) as {digest:string};
    if(!/^[0-9a-f]{64}$/.test(value.digest))throw new Error('Invalid engine build identity');return value.digest;
  })();
}
let active=0;
/** Validation stays outside the API event loop and has independent heap and wall-clock limits. */
export async function runEngine<T>(operation:string,input:unknown):Promise<T>{
  await engineBuild();
  if(active>=2)throw new ApiError(503,'engine_busy','Both validation workers are busy. Try again shortly.');
  active++;
  try{return await new Promise<T>((resolve,reject)=>{
    const worker=new Worker(new URL('../dist/engine-worker.mjs',import.meta.url),{workerData:{operation,input},resourceLimits:{maxOldGenerationSizeMb:768,maxYoungGenerationSizeMb:64,stackSizeMb:8}});
    let finished=false;
    const finish=(error?:Error,value?:T)=>{if(finished)return;finished=true;clearTimeout(timer);void worker.terminate();if(error)reject(error);else resolve(value!);};
    const timer=setTimeout(()=>finish(new ApiError(422,'validation_limit','Validation exceeded its 30-second limit. Reduce the scenario or inspect the assertions.')),30_000);
    worker.once('message',(message:{ok:boolean;result:T;message:string})=>finish(message.ok?undefined:new ApiError(422,'engine_validation',message.message),message.result));
    worker.once('error',()=>finish(new ApiError(422,'validation_limit','The validation worker exceeded its resources or could not load this document.')));
    worker.once('exit',()=>{if(!finished)finish(new ApiError(503,'engine_unavailable','The validation worker stopped before returning a result.'));});
  });}finally{active--;}
}
