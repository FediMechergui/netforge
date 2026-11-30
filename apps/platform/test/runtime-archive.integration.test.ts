import { createHash } from 'node:crypto';
import { mkdir,readFile,writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll,afterAll,describe,it,expect } from 'vitest';
import { archiveRuntime,resolveClassroomRuntime,runtimeBundlePath } from '../src/runtime-archive.ts';
import { transaction } from '../src/db.ts';
import { ClassroomRuntime } from '../src/collaboration/runtime.ts';
import { platformFixture } from './platform-fixture.ts';
import { contentFixture } from './content-fixture.ts';

describe('retained classroom engines across application upgrades',()=>{
  let f:Awaited<ReturnType<typeof platformFixture>>;
  async function original(name:string,format:1|2=2){
    const source=join(f.config.artifactRoot,'test-imports',name);await mkdir(source,{recursive:true});
    const hash=createHash('sha256');let classroom='';
    for(const file of ['engine-worker.mjs','grader.mjs','classroom-worker.mjs']){
      const compiled=await readFile(new URL('../dist/'+file,import.meta.url));
      const bytes=file==='classroom-worker.mjs'?Buffer.concat([compiled,Buffer.from('\n// Retained build '+name+'\n')]):compiled;
      await writeFile(join(source,file),bytes);
      if(file!=='classroom-worker.mjs'||format===2)hash.update(bytes);
      if(file==='classroom-worker.mjs')classroom=createHash('sha256').update(bytes).digest('hex');
    }
    const build=hash.digest('hex');await writeFile(join(source,'engine-build.json'),JSON.stringify({...(format===2?{format:2}:{}),digest:build}));
    return {source,build,classroom};
  }
  const runtime=(build:string)=>transaction(f.pool,tx=>resolveClassroomRuntime(tx,f.config,build));
  beforeAll(async()=>{f=await platformFixture();},60_000);
  afterAll(async()=>{if(f)await f.close();});
  it('imports original bundles idempotently and runs the selected original classroom engine',async()=>{
    const old=await original('original');
    expect(await archiveRuntime(f.pool,f.config,old.source)).toBe(old.build);
    expect(await archiveRuntime(f.pool,f.config,old.source)).toBe(old.build);
    expect((await f.owner.query('SELECT count(*) FROM engine_runtimes')).rows[0].count).toBe('1');
    const url=await runtime(old.build);expect(fileURLToPath(url)).toBe(runtimeBundlePath(f.config,old.build,old.classroom));
    const worker=new ClassroomRuntime(url),content=contentFixture();
    try{
      await worker.value('initialize',content.document);await worker.value('stepTime',90e9);await worker.value('configure','d_1',['hostname Campus']);
      expect(await worker.value('evaluate')).toMatchObject({score:10,total:10});
    }finally{worker.close();}
  });
  it('refuses altered source bundles and missing original runtimes',async()=>{
    const old=await original('tampered');await writeFile(join(old.source,'classroom-worker.mjs'),'throw new Error("changed");');
    await expect(archiveRuntime(f.pool,f.config,old.source)).rejects.toThrow(/identity/);
    expect((await f.owner.query('SELECT count(*) FROM engine_runtimes WHERE engine_build=$1',[old.build])).rows[0].count).toBe('0');
    await expect(runtime(old.build)).rejects.toMatchObject({status:409,code:'room_engine_version'});
    expect(()=>runtimeBundlePath(f.config,'../outside','f'.repeat(64))).toThrow(/identity/);
  });
  it('checks the stored bundle before execution and never repairs corruption silently',async()=>{
    const old=await original('damaged');await archiveRuntime(f.pool,f.config,old.source);
    const path=runtimeBundlePath(f.config,old.build,old.classroom),bytes=await readFile(path);
    try{
      await writeFile(path,'corrupted');
      await expect(runtime(old.build)).rejects.toMatchObject({status:503,code:'runtime_integrity'});
      await expect(archiveRuntime(f.pool,f.config,old.source)).rejects.toThrow(/integrity/);
    }finally{await writeFile(path,bytes);}
  });
  it('supports original format-one builds while preventing replacement of their classroom bundle',async()=>{
    const old=await original('legacy',1);await archiveRuntime(f.pool,f.config,old.source);
    expect(fileURLToPath(await runtime(old.build))).toBe(runtimeBundlePath(f.config,old.build,old.classroom));
    const different=await original('legacy-conflict',1);expect(different.build).toBe(old.build);
    await expect(archiveRuntime(f.pool,f.config,different.source)).rejects.toThrow(/immutable/);
    await expect(f.pool.query('UPDATE engine_runtimes SET manifest=manifest')).rejects.toMatchObject({code:'42501'});
    await expect(f.pool.query('DELETE FROM engine_runtimes')).rejects.toMatchObject({code:'42501'});
  });
});
