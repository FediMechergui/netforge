import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll,beforeAll,describe,it,expect } from 'vitest';
import { platformFixture,type TestLogin } from './platform-fixture.ts';
import { contentFixture } from './content-fixture.ts';
import { engineBuild } from '../src/engine-service.ts';
import { DEV_ACCOUNTS } from '../src/seed.ts';

describe('workspace history, discussions and immutable team participation',()=>{
  let f:Awaited<ReturnType<typeof platformFixture>>,teacher:TestLogin,student:TestLogin,second:TestLogin,dispatcher:pg.Pool;
  let assignment:any,workspace:any,checkpoint:any,comment:any,submitted:any,classId:string;
  const secondId=DEV_ACCOUNTS.find(a=>a.subject==='student-two')!.id,studentId=DEV_ACCOUNTS.find(a=>a.subject==='student')!.id;
  const key=()=>({'Idempotency-Key':randomUUID()}),rev=(n:number)=>({'If-Match':`"${n}"`});
  const route=(tail='')=>f.base+'/workspaces/'+workspace.id+tail;
  async function refresh(){workspace=(await f.request('GET',route(),student)).body;}
  async function team(role:'editor'|'viewer'|null){const r=await f.request('PUT',route('/team'),teacher,{members:role?[{userId:secondId,role}]:[]},rev(workspace.revision));expect(r.status,JSON.stringify(r.body)).toBe(200);await refresh();}
  beforeAll(async()=>{
    f=await platformFixture();teacher=await f.login('instructor');student=await f.login('student');second=await f.login('student-two');
    const connection=new URL(f.config.databaseUrl);connection.username='netforge_dispatcher';connection.password='netforge-local-dispatcher';dispatcher=new pg.Pool({connectionString:connection.href});
    await dispatcher.query('SELECT register_grading_build($1)',[await engineBuild()]);
    const classroom=await f.request('POST',f.base+'/classes',teacher,{name:'Shared work'},key());classId=classroom.body.id;
    for(const userId of [studentId,secondId])expect((await f.request('POST',f.base+`/classes/${classId}/roster`,teacher,{userId},key())).status).toBe(201);
    const lab=await f.request('POST',f.base+'/labs',teacher,{title:'Shared router',content:contentFixture()},key());
    const published=await f.request('POST',f.base+`/labs/${lab.body.id}/publish`,teacher,{}, {...key(),...rev(1)});expect(published.status).toBe(201);
    const created=await f.request('POST',f.base+`/classes/${classId}/assignments`,teacher,{title:'Shared assignment',labRevisionId:published.body.id,attemptLimit:2},key());expect(created.status).toBe(201);assignment=created.body;
    const started=await f.request('POST',f.base+`/assignments/${assignment.id}/learner-workspaces`,teacher,{ownerId:studentId},key());expect(started.status,JSON.stringify(started.body)).toBe(201);workspace=started.body;
    expect((await f.request('POST',f.base+`/assignments/${assignment.id}/learner-workspaces`,second,{ownerId:studentId},key())).status).toBe(403);
  },60_000);
  afterAll(async()=>{if(dispatcher)await dispatcher.end();if(f)await f.close();});
  it('names immutable checkpoints, compares changes, restores with CAS and preserves hint charges',async()=>{
    const headers={...key(),...rev(workspace.revision)},body={name:'Before configuration',description:'A stable starting point.'};
    const created=await f.request('POST',route('/checkpoints'),student,body,headers);expect(created.status,JSON.stringify(created.body)).toBe(201);checkpoint=created.body;
    expect((await f.request('POST',route('/checkpoints'),student,body,headers)).body.id).toBe(checkpoint.id);
    expect((await f.request('GET',f.base+'/checkpoints/'+checkpoint.id,second)).status).toBe(404);
    expect((await f.request('POST',route('/hints'),student,{id:'first'})).status).toBe(200);
    const saved=await f.request('PUT',route(),student,{topology:contentFixture().solution},rev(workspace.revision));expect(saved.status).toBe(200);workspace=saved.body;
    const diff=await f.request('GET',f.base+`/checkpoints/${checkpoint.id}/compare`,student);expect(diff.body.changes).toEqual(expect.arrayContaining([expect.objectContaining({kind:'devices',id:'d_1',field:'config'})]));
    expect((await f.request('POST',f.base+`/checkpoints/${checkpoint.id}/restore`,student,{}, {...key(),...rev(1)})).status).toBe(409);
    const restored=await f.request('POST',f.base+`/checkpoints/${checkpoint.id}/restore`,student,{}, {...key(),...rev(workspace.revision)});expect(restored.status).toBe(200);workspace=restored.body;
    expect(workspace.content).toEqual(checkpoint.content);expect(workspace.hints).toHaveLength(1);expect(workspace.revision).toBe(3);
    await expect(f.pool.query('UPDATE workspace_checkpoints SET name=\'changed\'')).rejects.toMatchObject({code:'42501'});
  });
  it('enforces viewer permissions and author moderation while keeping archived anchors and replies readable',async()=>{
    expect((await f.request('PUT',route('/team'),student,{members:[]},rev(workspace.revision))).status).toBe(403);
    await team('viewer');expect((await f.request('GET',route(),second)).body.can_edit).toBe(false);
    expect((await f.request('PUT',route(),second,{topology:contentFixture().solution},rev(workspace.revision))).status).toBe(403);
    expect((await f.request('POST',route('/checkpoints'),second,{name:'No'}, {...key(),...rev(workspace.revision)})).status).toBe(403);
    const text='<img src=x onerror="alert(1)"> Please explain the router.',created=await f.request('POST',route('/comments'),second,{body:text,anchor:{kind:'device',id:'d_1'}},key());expect(created.status).toBe(201);comment=created.body;expect(comment.body).toBe(text);
    expect((await f.request('PUT',f.base+'/comments/'+comment.id,student,{body:'Changed'},rev(1))).status).toBe(403);
    const reply=await f.request('POST',route('/comments'),student,{body:'The name identifies the device.',parentId:comment.id},key());expect(reply.status).toBe(201);expect(reply.body.anchor).toEqual(comment.anchor);
    expect((await f.request('POST',route('/comments'),student,{body:'Nested',parentId:reply.body.id},key())).status).toBe(400);
    expect((await f.request('POST',route('/comments'),student,{body:'Future',anchor:{kind:'time',now:1000}},key())).status).toBe(400);
    const empty={...contentFixture().document.topology,devices:[]};const saved=await f.request('PUT',route(),student,{topology:empty},rev(workspace.revision));expect(saved.status).toBe(200);workspace=saved.body;
    const listed=await f.request('GET',route('/comments'),second);expect(listed.body.items.find((c:any)=>c.id===comment.id).anchor_archived).toBe(true);
    const edited=await f.request('PUT',f.base+'/comments/'+comment.id,teacher,{body:text,resolved:true},rev(1));expect(edited.status).toBe(200);
    expect((await f.request('PUT',f.base+'/comments/'+comment.id,second,{body:'Stale'},rev(1))).status).toBe(409);
    expect((await f.request('PUT',f.base+'/comments/'+comment.id,second,{body:text,deleted:true},rev(2))).status).toBe(200);
    expect((await f.request('GET',route('/comments'),student)).body.items.find((c:any)=>c.id===comment.id)).toMatchObject({body:'',deleted_at:expect.any(String)});
  });
  it('blocks every saved-state mutation while frozen but allows discussion and instructor resumption',async()=>{
    expect((await f.request('PUT',route('/freeze'),student,{frozen:true,reason:'No authority'},rev(workspace.revision))).status).toBe(403);
    const frozen=await f.request('PUT',route('/freeze'),teacher,{frozen:true,reason:'Review this topology together.'},rev(workspace.revision));expect(frozen.status).toBe(200);workspace=frozen.body;
    expect((await f.request('PUT',route(),student,{topology:contentFixture().solution},rev(workspace.revision))).status).toBe(423);
    expect((await f.request('POST',route('/checkpoints'),student,{name:'Frozen'}, {...key(),...rev(workspace.revision)})).status).toBe(423);
    expect((await f.request('POST',f.base+`/checkpoints/${checkpoint.id}/restore`,student,{}, {...key(),...rev(workspace.revision)})).status).toBe(423);
    expect((await f.request('POST',route('/hints'),student,{id:'first'})).status).toBe(423);
    expect((await f.request('POST',route('/feedback'),student,{workspaceRevision:workspace.revision},key())).status).toBe(423);
    expect((await f.request('POST',f.base+`/assignments/${assignment.id}/submissions`,student,{workspaceId:workspace.id,workspaceRevision:workspace.revision},key())).status).toBe(423);
    expect((await f.request('POST',route('/comments'),second,{body:'I can still ask for help.'},key())).status).toBe(201);
    const resumed=await f.request('PUT',route('/freeze'),teacher,{frozen:false,reason:'Continue the exercise.'},rev(workspace.revision));expect(resumed.status).toBe(200);workspace=resumed.body;
    const restored=await f.request('POST',f.base+`/checkpoints/${checkpoint.id}/restore`,student,{}, {...key(),...rev(workspace.revision)});expect(restored.status).toBe(200);workspace=restored.body;
  });
  it('snapshots editors at submission and prevents attempts from being reset by changing teams',async()=>{
    const submit=async(w:any,who:TestLogin)=>f.request('POST',f.base+`/assignments/${assignment.id}/submissions`,who,{workspaceId:w.id,workspaceRevision:w.revision},key());
    const solo=await submit(workspace,student);expect(solo.status).toBe(201);
    await team('editor');expect((await f.request('GET',f.base+'/submissions/'+solo.body.id,second)).status).toBe(404);
    const shared=await submit(workspace,second);expect(shared.status,JSON.stringify(shared.body)).toBe(201);submitted=shared.body;
    expect((await f.request('GET',f.base+'/submissions/'+submitted.id,second)).status).toBe(200);
    await team(null);expect((await f.request('GET',route(),second)).status).toBe(404);
    expect((await f.request('GET',f.base+'/submissions/'+submitted.id,second)).status).toBe(200);
    const book=await f.request('GET',f.base+`/assignments/${assignment.id}/gradebook`,teacher);expect(book.body.items.find((r:any)=>r.user_id===studentId).attempts).toBe(2);expect(book.body.items.find((r:any)=>r.user_id===secondId).attempts).toBe(1);
    const own=await f.request('POST',f.base+`/assignments/${assignment.id}/workspaces`,second,{},key());expect(own.status).toBe(201);
    expect((await submit(own.body,second)).status).toBe(201);expect((await submit(own.body,second)).body.error.code).toBe('attempt_limit');
    await expect(f.pool.query('DELETE FROM submission_participants')).rejects.toMatchObject({code:'42501'});
    await f.owner.query("UPDATE enrollments SET state='removed' WHERE class_id=$1 AND user_id=$2",[classId,secondId]);
    expect((await f.request('GET',f.base+'/submissions/'+submitted.id,second)).status).toBe(404);
  });
});
