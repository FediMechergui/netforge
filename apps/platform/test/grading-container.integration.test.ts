import { createHash } from 'node:crypto';
import { mkdtemp,writeFile,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join,resolve,sep } from 'node:path';
import { beforeAll,afterAll,describe,it,expect } from 'vitest';
import { dockerCommand,GRADER_RESOURCES,reapExpiredGradingContainers,registerCurrentImage,runGradingContainer } from '../src/grading-container.ts';
import { engineBuild } from '../src/engine-service.ts';
import { contentFixture } from './content-fixture.ts';
import { ClassroomRuntime } from '../src/collaboration/runtime.ts';
import type { PrivateRuntime } from '../src/workspace-runtime.ts';

const probe=String.raw`
import { readFile,writeFile,access } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
let input='';for await(const chunk of process.stdin)input+=chunk;const {input:request}=JSON.parse(input);
const result={score:0,total:10,results:[{task:'identity',pass:false,points:0,assertions:[{index:0,pass:false,detail:'Élève — réseau'}]}]};
console.log(JSON.stringify({phase:'static',result}));
if(request.mode==='hang'){setInterval(()=>{},1000);}else if(request.mode==='overflow'){
  process.stdout.write('x'.repeat(3*1024*1024));setInterval(()=>{},1000);
}else{
  const status=await readFile('/proc/self/status','utf8'),limits=await readFile('/proc/self/limits','utf8');
  let socket=false,rootWritable=false;try{await access('/var/run/docker.sock');socket=true;}catch{}
  try{await writeFile('/app/forbidden','x');rootWritable=true;}catch{}
  await writeFile('/tmp/allowed','temporary data');
  const evidence={uid:process.getuid(),interfaces:Object.keys(networkInterfaces()),socket,rootWritable,
    temporary:await readFile('/tmp/allowed','utf8'),databaseVariables:Object.keys(process.env).filter(k=>/NETFORGE|DATABASE|PASSWORD|SECRET/.test(k)),
    noNewPrivileges:/NoNewPrivs:\s+1/.test(status),capabilities:/CapEff:\s+0+\s/.test(status),cpuLimit:/Max cpu time\s+30\s+30/.test(limits),
    memory:(await readFile('/sys/fs/cgroup/memory.max','utf8')).trim(),swap:(await readFile('/sys/fs/cgroup/memory.swap.max','utf8')).trim(),
    pids:(await readFile('/sys/fs/cgroup/pids.max','utf8')).trim(),cpu:(await readFile('/sys/fs/cgroup/cpu.max','utf8')).trim()};
  console.log(JSON.stringify({phase:'final',result:{...result,evidence}}));
}`;

describe('disposable Docker grading boundary',()=>{
  let build:string,probeBuild:string,directory:string;
  beforeAll(async()=>{
    build=await registerCurrentImage();expect(build).toBe(await engineBuild());
    probeBuild=createHash('sha256').update('netforge-test-probe-v1\n'+probe).digest('hex');
    directory=await mkdtemp(join(tmpdir(),'netforge-grading-probe-'));
    await writeFile(join(directory,'probe.mjs'),probe);
    await writeFile(join(directory,'Dockerfile'),`FROM netforge-grader:${build}\nCOPY probe.mjs /app/probe.mjs\nENTRYPOINT ["node","--max-old-space-size=768","/app/probe.mjs"]\n`);
    await dockerCommand(['build','--quiet','--tag',`netforge-grader:${probeBuild}`,directory],32*1024,60_000);
  },90_000);
  afterAll(async()=>{
    if(probeBuild)await dockerCommand(['image','rm',`netforge-grader:${probeBuild}`]).catch(()=>{});
    if(directory&&resolve(directory).startsWith(resolve(tmpdir())+sep)&&directory.includes('netforge-grading-probe-'))await rm(directory,{recursive:true,force:true});
  });
  it('runs the published engine image and returns a real grade without passing the reference solution back',async()=>{
    const content=contentFixture(),interim:unknown[]=[];
    const result=await runGradingContainer(build,{content,topology:content.solution},{onStatic:async value=>{interim.push(value);}});
    expect(result.failure).toBeNull();expect(result.review).toBe(false);expect(result.result?.score).toBe(10);expect(interim).toHaveLength(1);
    expect(result.result).not.toHaveProperty('solution');expect(result.result?.results[0]?.assertions[0]?.pass).toBe(true);
  });
  it('has no network, Docker socket or credentials and enforces the UID, memory, CPU, PID and filesystem limits',async()=>{
    const result=await runGradingContainer(probeBuild,{mode:'inspect'});
    expect(result.failure).toBeNull();expect(result.result?.evidence).toMatchObject({uid:65532,interfaces:['lo'],socket:false,rootWritable:false,
      temporary:'temporary data',databaseVariables:[],noNewPrivileges:true,capabilities:true,cpuLimit:true,memory:'1073741824',swap:'0',pids:'32',cpu:'100000 100000'});
    expect(result.result?.results[0]?.assertions[0]?.detail).toBe('Élève — réseau');
  });
  it('grades custom expressions from exact recorded state and flags missing runtime evidence',async()=>{
    const fixture=contentFixture(),content={...fixture,document:{...fixture.document,tasks:[{...fixture.document.tasks[0]!,assertions:[{kind:'expression',source:'config("R1", "hostname").includes("Campus") && now >= 100e9'}]}]}},runtime=new ClassroomRuntime();
    try{
      await runtime.value('initialize',content.document);await runtime.value('stepTime',90e9);await runtime.value('configure','d_1',['hostname Campus']);await runtime.value('stepTime',10e9);
      const saved=await runtime.value<PrivateRuntime>('checkpoint');
      const recorded=await runGradingContainer(build,{content,topology:saved.evidence.topology,evidence:saved.evidence});expect(recorded.failure).toBeNull();expect(recorded.result?.score).toBe(10);expect(recorded.result?.results[0]?.status).toBeUndefined();
      const missing=await runGradingContainer(build,{content,topology:saved.evidence.topology});expect(missing.result?.results[0]?.status).toBe('not-gradable-headless');expect(missing.result?.score).toBe(0);
    }finally{runtime.close();}
  });
  it('retains static evidence for review when the wall limit expires and removes the owned container',async()=>{
    const result=await runGradingContainer(probeBuild,{mode:'hang'},{wallMs:6000});
    expect(result).toMatchObject({failure:'time_limit',review:true,result:{score:0,total:10,review:true}});
    expect(await dockerCommand(['ps','-aq','--filter',`ancestor=netforge-grader:${probeBuild}`])).toBe('');
  },15_000);
  it('cancels a lost lease and bounds worker output while preserving prior static results',async()=>{
    const controller=new AbortController();
    const canceled=await runGradingContainer(probeBuild,{mode:'hang'},{signal:controller.signal,onStatic:async()=>controller.abort()});
    expect(canceled).toMatchObject({failure:'lease_lost',review:true,result:{score:0}});
    const overflow=await runGradingContainer(probeBuild,{mode:'overflow'});
    expect(overflow).toMatchObject({failure:'output_limit',review:true,result:{score:0}});
    expect(await dockerCommand(['ps','-aq','--filter',`ancestor=netforge-grader:${probeBuild}`])).toBe('');
  });
  it('reaps an abandoned expired grader while leaving an unexpired job running',async()=>{
    const owned:string[]=[];
    try{
      // Keep both jobs in the future for the running school dispatcher. Advance
      // the clock only for these two probes, never for another learner's job.
      const now=Date.now()+5*60_000;
      for(const expires of [now,now+60_000])owned.push(await dockerCommand(['run','-d','--label','netforge.grading=true','--label',`netforge.expires=${expires}`,...GRADER_RESOURCES,'--entrypoint=node',`netforge-grader:${probeBuild}`,'--eval','setInterval(()=>{},1000)']));
      const ids=new Set(owned);
      expect(await reapExpiredGradingContainers({now:now-1,ids})).toBe(0);
      expect(await reapExpiredGradingContainers({now,ids:new Set(owned.slice(1))})).toBe(0);
      expect(await reapExpiredGradingContainers({now,ids})).toBe(1);
      expect(await dockerCommand(['ps','-q','--no-trunc','--filter',`id=${owned[0]}`])).toBe('');
      expect(await dockerCommand(['ps','-q','--no-trunc','--filter',`id=${owned[1]}`])).toBe(owned[1]);
    }finally{for(const id of owned)if(/^[0-9a-f]{64}$/.test(id))await dockerCommand(['container','rm','-f',id]).catch(()=>{});}
  });
});
