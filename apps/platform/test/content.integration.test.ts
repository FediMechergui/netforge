import { randomUUID } from 'node:crypto';
import { readFile,writeFile } from 'node:fs/promises';
import { beforeAll,afterAll,describe,it,expect } from 'vitest';
import { platformFixture,type TestLogin } from './platform-fixture.ts';
import { contentFixture } from './content-fixture.ts';
import { artifactPath,readArtifact } from '../src/artifacts.ts';

describe('persisted authoring and immutable publication',()=>{
  let f:Awaited<ReturnType<typeof platformFixture>>,teacher:TestLogin,student:TestLogin,administrator:TestLogin,id:string,published:string;
  const key=()=>({'Idempotency-Key':randomUUID()}),revision=(n:number)=>({'If-Match':`"${n}"`});
  beforeAll(async()=>{f=await platformFixture();teacher=await f.login('instructor');student=await f.login('student');administrator=await f.login('administrator');},60_000);
  afterAll(async()=>{if(f)await f.close();});
  it('restricts YAML authoring and validates expressions before returning tasks',async()=>{
    const body={text:'tasks:\n  - id: custom\n    points: 10\n    assertions:\n      - expression: \'config("R1", "hostname").includes("Campus")\'\n',document:contentFixture().document};
    expect((await f.request('POST',f.base+'/authoring/task-yaml',student,body)).status).toBe(403);
    const parsed=await f.request('POST',f.base+'/authoring/task-yaml',teacher,body);expect(parsed.status,JSON.stringify(parsed.body)).toBe(200);expect(parsed.body.tasks[0].assertions[0].kind).toBe('expression');
    const invalid=await f.request('POST',f.base+'/authoring/task-yaml',teacher,{...body,text:body.text.replace('config("R1", "hostname").includes("Campus")','process.exit()')});expect(invalid.status).toBe(422);
  });
  it('denies student authoring and validates engine data before accepting a draft',async()=>{
    expect((await f.request('POST',f.base+'/labs',student,{title:'Denied',content:contentFixture()},key())).status).toBe(403);
    expect((await f.request('GET',f.base+'/labs',student)).status).toBe(403);
    const invalid=contentFixture();invalid.document.tasks[0]!.assertions[0]!.device='Missing';
    expect((await f.request('POST',f.base+'/labs',teacher,{title:'Invalid',content:invalid},key())).status).toBe(422);
    const headers=key(),body={title:'Name the router',content:contentFixture()};
    const made=await f.request('POST',f.base+'/labs',teacher,body,headers);expect(made.status,made.body.error?.message).toBe(201);id=made.body.id;
    expect((await f.request('POST',f.base+'/labs',teacher,body,headers)).body.id).toBe(id);
    expect((await f.request('GET',f.base+'/labs',teacher)).body.items).toHaveLength(1);
  });
  it('compares structured configuration, validates initial failure and solution success, and strips private data',async()=>{
    const proposed=await f.request('POST',f.base+`/labs/${id}/propose`,teacher,{});expect(proposed.status,proposed.body.error?.message).toBe(200);
    expect(proposed.body.result.tasks[0].assertions).toEqual([{kind:'config',device:'R1',path:'hostname',equals:['Campus'],count:1}]);
    const report=await f.request('POST',f.base+`/labs/${id}/validate`,teacher,{});expect(report.body.result.ready,JSON.stringify(report.body)).toBe(true);
    expect(report.body.result.initial.score).toBe(0);expect(report.body.result.solution.score).toBe(10);
    const preview=(await f.request('POST',f.base+`/labs/${id}/student`,teacher,{})).body.result;
    expect(preview.tasks[0]).not.toHaveProperty('assertions');expect(preview).not.toHaveProperty('solution');expect(preview).not.toHaveProperty('faults');expect(preview.hints[0]).not.toHaveProperty('text');
  });
  it('uses revision preconditions and publishes an immutable, idempotent revision',async()=>{
    expect((await f.request('POST',f.base+`/labs/${id}/publish`,teacher,{},key())).status).toBe(428);
    expect((await f.request('POST',f.base+`/labs/${id}/publish`,teacher,{}, {...key(),...revision(99)})).status).toBe(409);
    const headers={...key(),...revision(1)},result=await f.request('POST',f.base+`/labs/${id}/publish`,teacher,{},headers);
    expect(result.status,JSON.stringify(result.body)).toBe(201);published=result.body.id;expect(result.body.number).toBe(1);
    expect((await f.request('POST',f.base+`/labs/${id}/publish`,teacher,{},headers)).body.id).toBe(published);
    expect((await f.request('POST',f.base+`/labs/${id}/publish`,teacher,{}, {...key(),...revision(1)})).body.id).toBe(published);
    expect((await f.request('GET',f.base+`/labs/${id}/revisions`,teacher)).body.items).toHaveLength(1);
    expect((await f.request('GET',f.base+`/labs/${id}/revisions/${published}`,student)).status).toBe(403);
    const content=contentFixture();content.document.meta.instructions='Updated draft instructions';
    const saved=await f.request('PUT',f.base+`/labs/${id}`,teacher,{title:'New draft title',content},revision(1));expect(saved.status).toBe(200);expect(saved.body.revision).toBe(2);
    expect((await f.request('PUT',f.base+`/labs/${id}`,teacher,{title:'Stale',content},revision(1))).status).toBe(409);
    const old=await f.request('GET',f.base+`/labs/${id}/revisions/${published}`,teacher);
    expect(old.body.title).toBe('Name the router');expect(old.body.content.document.meta.instructions).toContain('# Set the router');
    const second=await f.request('POST',f.base+`/labs/${id}/publish`,teacher,{}, {...key(),...revision(2)});expect(second.status).toBe(201);expect(second.body.number).toBe(2);
    await expect(f.pool.query('UPDATE lab_revisions SET title=$1',['tampered'])).rejects.toMatchObject({code:'42501'});
  });
  it('does not publish pre-solved tasks',async()=>{
    const content=contentFixture();content.document.topology=structuredClone(content.solution);
    const draft=await f.request('POST',f.base+'/labs',teacher,{title:'Already solved',content},key());expect(draft.status).toBe(201);
    const refusal=await f.request('POST',f.base+`/labs/${draft.body.id}/publish`,teacher,{}, {...key(),...revision(1)});
    expect(refusal.status).toBe(422);expect(refusal.body.error.message).toContain('already passes');
  });
  it('checks artifact integrity and school quota; school membership removal revokes content access',async()=>{
    const row=(await f.owner.query('SELECT private_digest FROM lab_revisions WHERE id=$1',[published])).rows[0];
    const path=artifactPath(f.config.artifactRoot,f.tenant,row.private_digest),bytes=await readFile(path);
    await writeFile(path,'corrupt');await expect(readArtifact(f.config,f.tenant,row.private_digest)).rejects.toMatchObject({code:'artifact_integrity'});await writeFile(path,bytes);
    await f.owner.query('UPDATE tenants SET settings=jsonb_set(settings,\'{storageQuotaBytes}\',\'1\') WHERE id=$1',[f.tenant]);
    const content=contentFixture();content.document.meta.instructions='A quota check with a unique artifact.';
    const draft=await f.request('POST',f.base+'/labs',teacher,{title:'Quota',content},key());
    expect((await f.request('POST',f.base+`/labs/${draft.body.id}/publish`,teacher,{}, {...key(),...revision(1)})).body.error.code).toBe('storage_quota');
    await f.owner.query("UPDATE memberships SET state='removed' WHERE tenant_id=$1 AND role='instructor'",[f.tenant]);
    expect((await f.request('GET',f.base+`/labs/${id}`,teacher)).status).toBe(403);
    expect((await f.request('GET',f.base+`/labs/${id}`,administrator)).status).toBe(200);
  });
});
