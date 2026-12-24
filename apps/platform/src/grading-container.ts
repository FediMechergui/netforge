import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile,unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { StringDecoder } from 'node:string_decoder';
import { z } from 'zod';
import type { AutomaticGrade } from './assessment-schema.ts';

const MAX_RESULT_BYTES=2*1024*1024;
const trial=z.object({
  workload:z.enum(['red','service']),from:z.string().min(1).max(64),server:z.string().min(1).max(64),
  path:z.string().max(256).regex(/^\/[A-Za-z0-9._~/-]*$/),tag:z.string().regex(/^[A-Za-z0-9_-]{1,32}$/).optional(),
  outcome:z.enum(['served','reached','blocked','unverified']),
}).strict();
const assertion=z.object({index:z.number().int().min(0).max(199),pass:z.boolean(),detail:z.string().max(10000).optional(),status:z.enum(['needs-review','not-gradable-headless']).optional(),trial:trial.optional()}).strict();
const gradeSchema=z.object({lab:z.string().max(1000).optional(),checkedAt:z.number().finite().optional(),score:z.number().finite().min(0).max(100_000),total:z.number().finite().min(0).max(100_000),
  results:z.array(z.object({task:z.string().max(1000),pass:z.boolean(),points:z.number().finite().min(0).max(1000),assertions:z.array(assertion).max(200),status:z.enum(['needs-review','not-gradable-headless']).optional(),misconception:z.string().max(1024).optional()}).strict()).max(100),
  notGradableHeadless:z.number().finite().min(0).max(100_000).optional(),review:z.boolean().optional(),evidence:z.unknown().optional(),
}).strict().refine(value=>value.score<=value.total,'Invalid grade bounds');
export interface ContainerResult {result:AutomaticGrade|null;review:boolean;failure:string|null}
export const GRADER_RESOURCES=Object.freeze(['--pull=never','--network=none','--read-only','--cap-drop=ALL','--security-opt=no-new-privileges','--pids-limit=32','--memory=1g','--memory-swap=1g','--cpus=1','--ulimit=cpu=30:30','--ulimit=nofile=64:64','--tmpfs=/tmp:rw,noexec,nosuid,nodev,size=67108864','--user=65532:65532']);

export function dockerCommand(args:readonly string[],limit=16*1024,timeout=15_000):Promise<string>{
  return new Promise((resolve,reject)=>{
    const process=spawn('docker',[...args],{stdio:['ignore','pipe','ignore'],windowsHide:true});let text='',failed=false;
    const timer=setTimeout(()=>{failed=true;process.kill();},timeout);
    process.stdout.on('data',(chunk:Buffer)=>{if(Buffer.byteLength(text)+chunk.length>limit){failed=true;process.kill();}else text+=chunk.toString('utf8');});
    process.once('error',()=>{clearTimeout(timer);reject(new Error('Docker is unavailable.'));});
    process.once('close',code=>{clearTimeout(timer);if(code!==0||failed)reject(new Error('Docker operation failed.'));else resolve(text.trim());});
  });
}
export async function registerCurrentImage():Promise<string>{
  const response=await dockerCommand(['run','--rm',...GRADER_RESOURCES,'netforge-grader:current','--identity']);
  const identity=JSON.parse(response) as {digest:string};
  if(!/^[0-9a-f]{64}$/.test(identity.digest))throw new Error('Invalid grader image identity.');
  const tag=`netforge-grader:${identity.digest}`;
  const installed=await dockerCommand(['image','inspect',tag,'--format','{{.Id}}']).catch(()=>null);
  if(installed){
    const saved=JSON.parse(await dockerCommand(['run','--rm',...GRADER_RESOURCES,tag,'--identity'])) as {digest:string};
    if(saved.digest!==identity.digest)throw new Error('An installed immutable grader image has a conflicting identity.');
  }else await dockerCommand(['image','tag','netforge-grader:current',tag]);
  return identity.digest;
}
/** Recover containers whose dispatcher disappeared. Only labelled, expired, digest-pinned grading jobs qualify. */
export async function reapExpiredGradingContainers(scope?:{now:number;ids:ReadonlySet<string>}):Promise<number>{
  // A simulated deadline can only apply to an explicit set of owned jobs.
  const now=scope?.now??Date.now();
  if(!Number.isSafeInteger(now))throw new Error('Invalid grading deadline.');
  const output=await dockerCommand(['ps','-a','--no-trunc','--filter','label=netforge.grading=true','--format','{{json .}}'],256*1024);
  let removed=0;
  for(const line of output.split('\n').filter(Boolean)){
    const container=JSON.parse(line) as {ID:string;Image:string;Labels:string};
    if(scope&&!scope.ids.has(container.ID))continue;
    const expires=container.Labels.split(',').find(label=>label.startsWith('netforge.expires='))?.slice('netforge.expires='.length);
    if(!/^[0-9a-f]{64}$/.test(container.ID)||!/^netforge-grader:[0-9a-f]{64}$/.test(container.Image)||!expires||!/^\d{13}$/.test(expires)||Number(expires)>now)continue;
    await dockerCommand(['container','rm','-f',container.ID]);removed++;
  }
  return removed;
}
/** Only fixed commands and content-addressed grader images can be launched. All learner input travels over stdin. */
export async function runGradingContainer(build:string,input:unknown,options:{signal?:AbortSignal;onStatic?:(grade:AutomaticGrade)=>Promise<void>;wallMs?:number}={}):Promise<ContainerResult>{
  if(!/^[0-9a-f]{64}$/.test(build))throw new Error('Invalid grading build identity.');
  const bytes=Buffer.from(JSON.stringify({engineBuild:build,input}));if(bytes.length>24*1024*1024)throw new Error('Grading input exceeds the limit.');
  if(options.signal?.aborted)return {result:null,review:true,failure:'lease_lost'};
  const cidfile=join(tmpdir(),'netforge-grade-'+randomUUID()+'.cid');
  let interim:AutomaticGrade|null=null,final:AutomaticGrade|null=null,failure:string|null=null,buffer='',received=0,phase='start',writes=Promise.resolve();
  let canceled=false,cleanup:Promise<void>|undefined;const decoder=new StringDecoder('utf8');
  const wallMs=Math.min(35_000,Math.max(100,options.wallMs??35_000));
  const child=spawn('docker',['run','--rm','-i','--cidfile',cidfile,'--label','netforge.grading=true','--label',`netforge.expires=${Date.now()+wallMs+10_000}`,...GRADER_RESOURCES,`netforge-grader:${build}`],{stdio:['pipe','pipe','ignore'],windowsHide:true});
  async function reap(){
    const cid=(await readFile(cidfile,'utf8').catch(()=>'' )).trim();
    if(/^[0-9a-f]{64}$/.test(cid))await dockerCommand(['container','rm','-f',cid]).catch(()=>{});
  }
  const cancel=(reason:string)=>{if(canceled)return;canceled=true;failure=reason;child.stdin.destroy();child.kill();cleanup=reap();};
  const abort=()=>cancel('lease_lost');options.signal?.addEventListener('abort',abort,{once:true});
  const timer=setTimeout(()=>cancel('time_limit'),wallMs);
  function line(text:string){
    if(!text.trim())return;
    if(Buffer.byteLength(text)>MAX_RESULT_BYTES){cancel('output_limit');return;}
    try{
      const value=JSON.parse(text) as {phase:string;result:unknown;code?:string};
      if(value.phase==='failed'){if(phase==='final')throw new Error();failure='invalid_or_unreplayable_input';phase='failed';return;}
      const grade=gradeSchema.parse(value.result) as AutomaticGrade;
      if(value.phase==='static'&&phase==='start'){
        interim={...grade,review:true};phase='static';
        if(options.onStatic)writes=writes.then(()=>options.onStatic!(interim!)).catch(()=>{cancel('lease_lost');});
      }else if(value.phase==='final'&&phase==='static'){final=grade;phase='final';}
      else throw new Error();
    }catch{cancel('invalid_worker_output');}
  }
  child.stdout.on('data',(chunk:Buffer)=>{
    if((received+=chunk.length)>MAX_RESULT_BYTES*2+16*1024){cancel('output_limit');return;}
    buffer+=decoder.write(chunk);let newline:number;
    while((newline=buffer.indexOf('\n'))!==-1){line(buffer.slice(0,newline));buffer=buffer.slice(newline+1);}
    if(Buffer.byteLength(buffer)>MAX_RESULT_BYTES)cancel('output_limit');
  });
  child.stdin.on('error',()=>{});
  child.stdin.end(bytes);
  const exit=await new Promise<number|null>(resolve=>{child.once('error',()=>{failure='engine_unavailable';resolve(null);});child.once('close',resolve);});
  clearTimeout(timer);options.signal?.removeEventListener('abort',abort);buffer+=decoder.end();if(buffer.trim())line(buffer);await writes;
  // Concurrent `docker rm` calls can return "removal already in progress" before the first one finishes.
  // Join the cancellation cleanup before a final check, so completion means this container has been reaped.
  if(canceled||exit!==0){await cleanup;await reap();if(!failure)failure=exit===137?'resource_limit':'worker_failed';}
  await unlink(cidfile).catch(()=>{});
  const completed=final as AutomaticGrade|null;
  if(exit===0&&!canceled&&completed){const review=!!completed.review||!!completed.notGradableHeadless||completed.results.some(r=>!!r.status||r.assertions.some(a=>!!a.status));return {result:completed,review,failure:null};}
  return {result:interim,review:true,failure:failure??'worker_failed'};
}
