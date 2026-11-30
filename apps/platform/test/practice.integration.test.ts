import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll,beforeAll,describe,it,expect } from 'vitest';
import { platformFixture,type TestLogin } from './platform-fixture.ts';
import { contentFixture } from './content-fixture.ts';
import { engineBuild,runEngine } from '../src/engine-service.ts';
import { readArtifact } from '../src/artifacts.ts';
import { DEV_ACCOUNTS } from '../src/seed.ts';

describe('isolated practice feedback',()=>{
  let f:Awaited<ReturnType<typeof platformFixture>>,teacher:TestLogin,student:TestLogin,second:TestLogin,dispatcher:pg.Pool;
  let assignment:any,workspace:any,check:any;
  const key=()=>({'Idempotency-Key':randomUUID()}),rev=(n:number)=>({'If-Match':`"${n}"`});
  beforeAll(async()=>{
    f=await platformFixture();teacher=await f.login('instructor');student=await f.login('student');second=await f.login('student-two');
    const connection=new URL(f.config.databaseUrl);connection.username='netforge_dispatcher';connection.password='netforge-local-dispatcher';dispatcher=new pg.Pool({connectionString:connection.href});
    await dispatcher.query('SELECT register_grading_build($1)',[await engineBuild()]);
    const classroom=await f.request('POST',f.base+'/classes',teacher,{name:'Practice class'},key());
    for(const account of DEV_ACCOUNTS.filter(a=>a.role==='student'))await f.request('POST',f.base+`/classes/${classroom.body.id}/roster`,teacher,{userId:account.id},key());
    const content=contentFixture(),lab=await f.request('POST',f.base+'/labs',teacher,{title:'Practice router',content},key());
    const publication=await f.request('POST',f.base+`/labs/${lab.body.id}/publish`,teacher,{}, {...key(),...rev(1)});expect(publication.status).toBe(201);
    const created=await f.request('POST',f.base+`/classes/${classroom.body.id}/assignments`,teacher,{title:'Practice',labRevisionId:publication.body.id,feedback:'manual'},key());expect(created.status).toBe(201);assignment=created.body;
    const started=await f.request('POST',f.base+`/assignments/${assignment.id}/workspaces`,student,{},key());expect(started.status).toBe(201);workspace=started.body;
  },60_000);
  afterAll(async()=>{if(dispatcher)await dispatcher.end();if(f)await f.close();});
  it('deduplicates checks of one saved revision and protects them from another learner',async()=>{
    const result=await f.request('POST',f.base+`/workspaces/${workspace.id}/feedback`,student,{workspaceRevision:workspace.revision},key());expect(result.status,JSON.stringify(result.body)).toBe(202);check=result.body;
    expect((await f.request('POST',f.base+`/workspaces/${workspace.id}/feedback`,student,{workspaceRevision:workspace.revision},key())).body.id).toBe(check.id);
    expect((await f.request('GET',f.base+`/practice-checks/${check.id}`,second)).status).toBe(404);
    expect((await f.request('GET',f.base+`/workspaces/${workspace.id}/feedback`,student)).body.check.id).toBe(check.id);
    expect((await f.owner.query('SELECT count(*)::int AS n FROM submissions')).rows[0].n).toBe(0);
    const saved=await f.request('PUT',f.base+`/workspaces/${workspace.id}`,student,{topology:contentFixture().solution},rev(workspace.revision));expect(saved.status).toBe(200);workspace=saved.body;
    expect((await f.request('POST',f.base+`/workspaces/${workspace.id}/feedback`,student,{workspaceRevision:workspace.revision},key())).status).toBe(429);
  });
  it('prioritizes assessed attempts and grades practice from its own immutable saved input',async()=>{
    const submitted=await f.request('POST',f.base+`/assignments/${assignment.id}/submissions`,student,{workspaceId:workspace.id,workspaceRevision:workspace.revision},key());expect(submitted.status).toBe(201);
    for(const expected of [submitted.body.id,check.id]){
      const token=randomUUID(),job=(await dispatcher.query('SELECT * FROM claim_grading_job($1)',[token])).rows[0];
      const target=(await f.owner.query('SELECT coalesce(submission_id,practice_check_id) AS id FROM grading_jobs WHERE id=$1',[job.id])).rows[0].id;expect(target).toBe(expected);
      const grade=await runEngine('grade',await readArtifact(f.config,job.tenant_id,job.input_digest));
      expect((await dispatcher.query('SELECT finish_grading_job($1,$2,$3,$4,$5,$6,false,NULL) AS ok',[job.tenant_id,job.id,job.generation,token,job.input_digest,grade])).rows[0].ok).toBe(true);
    }
    const result=await f.request('GET',f.base+`/practice-checks/${check.id}`,student);expect(result.body).toMatchObject({status:'complete',workspace_revision:1,grade:{score:0,total:10}});
    expect(JSON.stringify(result.body)).not.toContain('Campus');expect(result.body.grade.results[0].assertions[0].detail).toBe('This check is not yet passing.');
    expect((await f.request('GET',f.base+`/submissions/${submitted.body.id}`,student)).body.feedback_visible).toBe(false);
    expect((await f.owner.query('SELECT count(*)::int AS n FROM submissions')).rows[0].n).toBe(1);
    await f.owner.query('UPDATE practice_checks SET created_at=now() WHERE id=$1',[check.id]);
    expect((await f.request('POST',f.base+`/workspaces/${workspace.id}/feedback`,student,{workspaceRevision:workspace.revision},key())).status).toBe(429);
  });
  it('enforces the instructor feedback switch on new requests and saved feedback',async()=>{
    const changed=await f.request('PUT',f.base+`/assignments/${assignment.id}`,teacher,{...assignment.policy,liveFeedback:false},rev(assignment.revision));expect(changed.status).toBe(200);
    expect((await f.request('GET',f.base+`/practice-checks/${check.id}`,student)).status).toBe(403);
    expect((await f.request('POST',f.base+`/workspaces/${workspace.id}/feedback`,student,{workspaceRevision:workspace.revision},key())).status).toBe(403);
    expect((await f.request('GET',f.base+`/practice-checks/${check.id}`,teacher)).status).toBe(200);
  });
});
