import {randomUUID} from 'node:crypto';
import type {ServerResponse} from 'node:http';
import pg from 'pg';
import {afterAll,beforeAll,describe,expect,it} from 'vitest';
import {platformFixture,type TestLogin} from './platform-fixture.ts';
import {contentFixture} from './content-fixture.ts';
import {engineBuild,runEngine} from '../src/engine-service.ts';
import {readArtifact} from '../src/artifacts.ts';
import {DEV_ACCOUNTS} from '../src/seed.ts';
import {createSession} from '../src/sessions.ts';
import {authenticate} from '../src/sessions.ts';
import {withTenant,transaction} from '../src/db.ts';
import {workspaceAccess} from '../src/workspaces.ts';
import {recordLearningEvent} from '../src/analytics/capture.ts';
import {commandObservations} from '../src/analytics/commands.ts';

describe('consented learning analytics, reviewed evidence and tenant boundaries',()=>{
  let f:Awaited<ReturnType<typeof platformFixture>>,teacher:TestLogin,student:TestLogin,second:TestLogin,admin:TestLogin,dispatcher:pg.Pool;
  let classId:string,labId:string,revisionId:string,assignmentId:string,workspaceId:string,submissionId:string,policy:any;
  const studentId=DEV_ACCOUNTS.find(a=>a.subject==='student')!.id,secondId=DEV_ACCOUNTS.find(a=>a.subject==='student-two')!.id;
  const key=()=>({'Idempotency-Key':randomUUID()}),rev=(n:number)=>({'If-Match':`"${n}"`});
  const get=(path:string,who=student)=>f.request('GET',f.base+path,who);
  async function settings(change:Record<string,unknown>){const current=await get('/settings',admin),{revision,...body}=current.body;const saved=await f.request('PUT',f.base+'/settings',admin,{...body,...change},rev(revision));expect(saved.status,JSON.stringify(saved.body)).toBe(200);return saved.body;}
  async function finish(){const token=randomUUID(),job=(await dispatcher.query('SELECT * FROM claim_grading_job($1)',[token])).rows[0];expect(job).toBeTruthy();const grade=await runEngine('grade',await readArtifact(f.config,job.tenant_id,job.input_digest));expect((await dispatcher.query('SELECT finish_grading_job($1,$2,$3,$4,$5,$6,false,NULL) AS ok',[job.tenant_id,job.id,job.generation,token,job.input_digest,grade])).rows[0].ok).toBe(true);}
  beforeAll(async()=>{
    f=await platformFixture();teacher=await f.login('instructor');student=await f.login('student');second=await f.login('student-two');admin=await f.login('administrator');
    const url=new URL(f.config.databaseUrl);url.username='netforge_dispatcher';url.password='netforge-local-dispatcher';dispatcher=new pg.Pool({connectionString:url.href,max:2});await dispatcher.query('SELECT register_grading_build($1)',[await engineBuild()]);
    classId=(await f.request('POST',f.base+'/classes',teacher,{name:'Learning evidence'},key())).body.id;
    for(const userId of [studentId,secondId])expect((await f.request('POST',f.base+`/classes/${classId}/roster`,teacher,{userId},key())).status).toBe(201);
    const content={...contentFixture(),taskObjectives:{hostname:['device-identity']}};
    labId=(await f.request('POST',f.base+'/labs',teacher,{title:'Pilot router',content},key())).body.id;
    revisionId=(await f.request('POST',f.base+`/labs/${labId}/publish`,teacher,{}, {...key(),...rev(1)})).body.id;
    const assignment=await f.request('POST',f.base+`/classes/${classId}/assignments`,teacher,{title:'Learning pilot',labRevisionId:revisionId,attemptLimit:20,feedback:'manual'},key());expect(assignment.status,JSON.stringify(assignment.body)).toBe(201);assignmentId=assignment.body.id;policy=assignment.body.policy;
    workspaceId=(await f.request('POST',f.base+`/assignments/${assignmentId}/workspaces`,student,{},key())).body.id;
  },60000);
  afterAll(async()=>{if(dispatcher)await dispatcher.end();if(f)await f.close();});
  it('deduplicates opened workspaces and hints, excludes instructors and honors individual opt-out with CAS',async()=>{
    for(let n=0;n<2;n++){expect((await get(`/workspaces/${workspaceId}`)).status).toBe(200);expect((await f.request('POST',f.base+`/workspaces/${workspaceId}/hints`,student,{id:'first'})).status).toBe(200);}
    await get(`/workspaces/${workspaceId}`,teacher);
    const counts=(await f.owner.query('SELECT kind,count(*)::integer AS n FROM learning_events GROUP BY kind ORDER BY kind')).rows;expect(counts).toEqual([{kind:'hint',n:1},{kind:'workspace-opened',n:1}]);
    const pref=await get('/analytics/preferences');expect(pref.body).toMatchObject({enabled:true,schoolEnabled:true,revision:1});
    expect((await f.request('PUT',f.base+'/analytics/preferences',student,{enabled:false},rev(1))).status).toBe(200);
    expect((await f.request('PUT',f.base+'/analytics/preferences',student,{enabled:true},rev(1))).status).toBe(409);
    expect((await f.request('POST',f.base+`/workspaces/${workspaceId}/analytics/pulse`,student,{})).body).toEqual({collected:false,seconds:0});
    expect((await f.request('PUT',f.base+'/analytics/preferences',student,{enabled:true},rev(2))).status).toBe(200);
  });
  it('bounds active time by the server clock across tabs, skips idle gaps and rejects foreign or frozen workspaces',async()=>{
    const pulse=()=>f.request('POST',f.base+`/workspaces/${workspaceId}/analytics/pulse`,student,{});
    expect((await pulse()).body).toEqual({collected:true,seconds:0});
    await f.owner.query("UPDATE learning_clocks SET received_at=clock_timestamp()-interval '24 seconds'");
    const together=await Promise.all([pulse(),pulse()]);expect(together.reduce((sum,r)=>sum+r.body.seconds,0)).toBeGreaterThanOrEqual(24);expect(together.reduce((sum,r)=>sum+r.body.seconds,0)).toBeLessThanOrEqual(25);
    await f.owner.query("UPDATE learning_clocks SET received_at=clock_timestamp()-interval '2 minutes'");expect((await pulse()).body.seconds).toBe(0);
    expect((await f.request('POST',f.base+`/workspaces/${workspaceId}/analytics/pulse`,second,{})).status).toBe(404);
    await f.owner.query('UPDATE workspaces SET frozen=true WHERE id=$1',[workspaceId]);expect((await pulse()).body.collected).toBe(false);await f.owner.query('UPDATE workspaces SET frozen=false WHERE id=$1',[workspaceId]);
    expect((await get('/analytics/me')).body.activity.activeSeconds).toBeGreaterThanOrEqual(24);
  });
  it('records only permitted command families and coarse errors, with class and personal sequence boundaries',async()=>{
    const identity=await authenticate(f.pool,{headers:{cookie:student.cookie}} as any,f.config);
    await withTenant(f.pool,identity,f.tenant,async(tx,actor)=>{
      const scope=await workspaceAccess(tx,actor,workspaceId);
      const observations=[...commandObservations('cliExec',['cli','username hidden-user secret NEVER-COLLECT-ME'],{output:'PRIVATE-OUTPUT'}),...commandObservations('cliExec',['cli','ping private-host'],{error:{message:'Invalid input PRIVATE-OUTPUT'}}),...commandObservations('cliExec',['cli','PRIVATE-PASSWORD'],{},true)];
      for(const [i,event]of observations.entries())await recordLearningEvent(tx,actor,scope,'command','qa:'+i,event.label,event.error);
    });
    const sequence=await get(`/classes/${classId}/analytics/commands/${studentId}`);expect(sequence.status,JSON.stringify(sequence.body)).toBe(200);expect(sequence.body.items.map((e:any)=>e.label)).toEqual(['interactive response','ping','username']);expect(sequence.body.items[1].error_code).toBe('syntax');
    expect(JSON.stringify(sequence.body)).not.toMatch(/NEVER-COLLECT|PRIVATE-|hidden-user|private-host/);
    expect((await get(`/classes/${classId}/analytics/commands/${studentId}`,second)).status).toBe(404);
    expect((await get(`/classes/${classId}/analytics/commands/${studentId}`,teacher)).status).toBe(200);
    const cursor=sequence.body.items[1].id;expect((await get(`/classes/${classId}/analytics/commands/${studentId}?before=${cursor}`)).body.items.map((e:any)=>e.label)).toEqual(['username']);
    const endpoint=f.base+`/workspaces/${workspaceId}/analytics/commands`,event={id:randomUUID(),label:'show ip route',error:null};
    for(const collected of [1,0])expect((await f.request('POST',endpoint,student,{events:[event]})).body.collected).toBe(collected);
    expect((await f.request('POST',endpoint,student,{events:[{...event,id:randomUUID(),label:'username SECRET'}]})).status).toBe(400);
    expect((await f.request('POST',endpoint,second,{events:[event]})).status).toBe(404);
    await settings({analyticsEvents:['hint','active-time','workspace-opened','outcome']});
    await withTenant(f.pool,identity,f.tenant,async(tx,actor)=>{expect(await recordLearningEvent(tx,actor,await workspaceAccess(tx,actor,workspaceId),'command','disabled','show')).toBe(false);});
  });
  it('keeps withheld results out of learner models and recomputes from the current regrade generation',async()=>{
    const saved=await f.request('PUT',f.base+`/workspaces/${workspaceId}`,student,{topology:contentFixture().solution},rev(1));expect(saved.status).toBe(200);
    const accepted=await f.request('POST',f.base+`/assignments/${assignmentId}/submissions`,student,{workspaceId,workspaceRevision:saved.body.revision},key());expect(accepted.status,JSON.stringify(accepted.body)).toBe(201);submissionId=accepted.body.id;await finish();
    const hidden=(await get('/analytics/me')).body;expect(hidden).toMatchObject({attempts:1,pending:1,reviewed:0,objectives:[]});
    const classroom=await get(`/classes/${classId}/analytics`,teacher);expect(classroom.status,JSON.stringify(classroom.body)).toBe(200);expect(classroom.body.students.find((s:any)=>s.user_id===studentId).objectives[0]).toMatchObject({observations:1,correct:1});
    const assignment=await get(`/assignments/${assignmentId}`,teacher);expect((await f.request('PUT',f.base+`/assignments/${assignmentId}`,teacher,{...policy,feedbackReleased:true},rev(assignment.body.revision))).status).toBe(200);
    const visible=(await get('/analytics/me')).body;expect(visible).toMatchObject({reviewed:1,pending:0});expect(visible.objectives[0].estimate).toBeCloseTo(.5764705882);
    expect((await f.request('POST',f.base+`/submissions/${submissionId}/regrade`,teacher,{reason:'Check current generation evidence.'},key())).status).toBe(202);
    expect((await get('/analytics/me')).body).toMatchObject({pending:1,objectives:[]});await finish();expect((await get('/analytics/me')).body.objectives[0].observations).toBe(1);
  });
  it('keeps shared evidence distinct and prevents a cohort trace from pretending to be one learner',async()=>{
    const team=await get(`/workspaces/${workspaceId}/team`,teacher);
    const added=await f.request('PUT',f.base+`/workspaces/${workspaceId}/team`,teacher,{members:[{userId:secondId,role:'editor'}]},rev(team.body.revision));expect(added.status,JSON.stringify(added.body)).toBe(200);
    const workspace=await get(`/workspaces/${workspaceId}`);
    expect((await f.request('POST',f.base+`/assignments/${assignmentId}/submissions`,student,{workspaceId,workspaceRevision:workspace.body.revision},key())).status).toBe(201);await finish();
    const own=(await get('/analytics/me')).body,peer=(await get('/analytics/me',second)).body;expect(own.objectives[0]).toMatchObject({observations:1,shared:1});expect(peer.objectives[0]).toMatchObject({observations:0,shared:1,estimate:null});
    const classroom=(await get(`/classes/${classId}/analytics`,teacher)).body;expect(classroom.objectives[0].estimate).toBeCloseTo(own.objectives[0].estimate);expect(classroom.objectives[0].observedStudents).toBe(1);
  });
  it('supports real GraphQL projections and bounded fragments without bypassing REST permissions',async()=>{
    const graphql=(query:string,variables?:Record<string,unknown>,who=student)=>f.request('POST',f.base+'/analytics/graphql',who,{query,variables});
    const own=await graphql('query Progress($days:Int!){learner(days:$days){window{days} objectives{id estimate observations} activity{hints}}}',{days:30});expect(own.status,JSON.stringify(own.body)).toBe(200);expect(own.body.errors).toBeUndefined();expect(own.body.data.learner.window.days).toBe(30);
    const refused=await graphql('query($id:ID!){classroom(id:$id){students{display_name}}}',{id:classId});expect(refused.body.data.classroom).toBeNull();expect(refused.body.errors[0].extensions.code).toBe('not_found');
    expect((await graphql('{a:learner{attempts} b:learner{attempts} c:learner{attempts} d:learner{attempts}}')).body.error.code).toBe('graphql_complexity');
    expect((await graphql('{...Cycle} fragment Cycle on Query {...Cycle}')).body.error.code).toBe('graphql_complexity');
    expect((await graphql('mutation{learner{attempts}}')).body.error.code).toBe('graphql_read_only');
    expect((await graphql('{learner{secret}}')).body.errors[0].extensions.code).toBe('GRAPHQL_VALIDATION_FAILED');
    expect((await get('/analytics/schema')).body.schema).toContain('type Objective');
    expect((await get('/analytics/me?after='+randomUUID())).status).toBe(400);
  });
  it('uses one independent result per learner for pilot calibration and publishes sample limitations',async()=>{
    for(let i=0;i<5;i++){
      const userId=randomUUID();await f.owner.query('INSERT INTO users(id,issuer,subject,display_name) VALUES($1,$2,$3,$4)',[userId,'netforge:development','pilot-'+userId,'Pilot '+i]);await f.owner.query("INSERT INTO memberships(tenant_id,user_id,role) VALUES($1,$2,'student')",[f.tenant,userId]);
      const headers=new Map<string,string|string[]>(),session=await transaction(f.pool,tx=>createSession(tx,{setHeader:(name:string,value:string|string[])=>headers.set(name,value)} as unknown as ServerResponse,f.config,userId,false)),cookie=String(headers.get('Set-Cookie')).split(';')[0]!,who={cookie,csrf:session.csrf};
      expect((await f.request('POST',f.base+`/classes/${classId}/roster`,teacher,{userId},key())).status).toBe(201);
      const workspace=await f.request('POST',f.base+`/assignments/${assignmentId}/workspaces`,who,{},key());expect(workspace.status,JSON.stringify(workspace.body)).toBe(201);
      expect((await f.request('POST',f.base+`/assignments/${assignmentId}/submissions`,who,{workspaceId:workspace.body.id,workspaceRevision:1},key())).status).toBe(201);await finish();
    }
    const report=await get(`/labs/${labId}/analytics`,teacher);expect(report.status,JSON.stringify(report.body)).toBe(200);expect(report.body.pilots[0]).toMatchObject({independentLearners:6,completionRate:1,suggestedMinutes:null});expect(report.body.pilots[0].passRate).toBeCloseTo(1/6);expect(report.body.pilots[0].tasks[0].discrimination.value).toBeNull();expect(report.body.pilots[0].suggestions.join(' ')).toContain('prerequisite');
    expect((await get(`/labs/${labId}/analytics`)).status).toBe(403);
  });
  it('enforces institution opt-out, admin revisions, retention windows and removed membership access',async()=>{
    expect((await f.request('PUT',f.base+'/settings',student,{},rev(1))).status).toBe(400);
    const current=await get('/settings',admin),{revision,...body}=current.body;expect((await f.request('PUT',f.base+'/settings',teacher,body,rev(revision))).status).toBe(403);
    await settings({analytics:false,retentionDays:7});
    const before=(await f.owner.query('SELECT count(*)::integer AS n FROM learning_attempts')).rows[0].n,workspace=await get(`/workspaces/${workspaceId}`);
    expect((await f.request('POST',f.base+`/assignments/${assignmentId}/submissions`,student,{workspaceId,workspaceRevision:workspace.body.revision},key())).status).toBe(201);
    expect((await f.owner.query('SELECT count(*)::integer AS n FROM learning_attempts')).rows[0].n).toBe(before);
    expect((await f.request('POST',f.base+`/workspaces/${workspaceId}/analytics/pulse`,student,{})).body.collected).toBe(false);
    expect((await f.request('PUT',f.base+'/settings',admin,body,rev(revision))).status).toBe(409);
    expect((await get('/analytics/me?days=365')).body.window).toMatchObject({days:7,collectionEnabled:false});
    await f.owner.query("UPDATE learning_events SET occurred_at=now()-interval '8 days'");expect((await get('/analytics/me')).body.activity).toMatchObject({activeSeconds:0,hints:0,commands:[]});
    expect((await f.request('GET',f.base.replace(f.tenant,randomUUID())+'/analytics/me',student)).status).toBe(403);
    await f.owner.query("UPDATE enrollments SET state='removed' WHERE tenant_id=$1 AND class_id=$2 AND user_id=$3",[f.tenant,classId,studentId]);expect((await get('/analytics/me')).body.attempts).toBe(0);expect((await get(`/classes/${classId}/analytics/commands/${studentId}`)).status).toBe(404);
  });
  it('purges expired analytics in bounded privileged batches while preserving current evidence and assessments',async()=>{
    await expect(f.pool.query('SELECT purge_learning_analytics(10)')).rejects.toMatchObject({code:'42501'});
    const counts=(await dispatcher.query('SELECT purge_learning_analytics(2) AS counts')).rows[0].counts;expect(counts.events).toBe(2);expect(counts.attempts).toBe(0);
    await f.owner.query("UPDATE learning_attempts SET collected_at=now()-interval '8 days' WHERE subject_id IN (SELECT id FROM learning_subjects WHERE user_id=$1)",[studentId]);
    const removed=(await dispatcher.query('SELECT purge_learning_analytics(1000) AS counts')).rows[0].counts;expect(removed.attempts).toBe(2);
    expect((await f.owner.query('SELECT count(*)::integer AS n FROM submissions')).rows[0].n).toBe(8);expect((await f.owner.query('SELECT count(*)::integer AS n FROM learning_attempts')).rows[0].n).toBe(6);
  });
  it('erases only the requesting learner’s analytics, preserves grades and prevents future collection',async()=>{
    const pref=(await get('/analytics/preferences',second)).body;
    const erased=await f.request('DELETE',f.base+'/analytics/me',second,{confirm:true},rev(pref.revision));expect(erased.status,JSON.stringify(erased.body)).toBe(200);expect(erased.body.enabled).toBe(false);
    expect((await f.owner.query('SELECT count(*)::integer AS n FROM learning_subjects WHERE user_id=$1',[secondId])).rows[0].n).toBe(0);
    expect((await get('/analytics/me',second)).body.attempts).toBe(0);expect((await f.owner.query('SELECT count(*)::integer AS n FROM submissions')).rows[0].n).toBe(8);
    expect((await f.request('DELETE',f.base+'/analytics/me',second,{confirm:true},rev(pref.revision))).status).toBe(409);
    expect((await f.owner.query('SELECT count(*)::integer AS n FROM learning_attempts')).rows[0].n).toBe(5);
  });
});
