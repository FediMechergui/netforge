import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { strFromU8,unzipSync } from 'fflate';
import { afterAll,beforeAll,describe,expect,it } from 'vitest';
import { platformFixture,type TestLogin } from './platform-fixture.ts';
import { contentFixture } from './content-fixture.ts';
import { engineBuild,runEngine } from '../src/engine-service.ts';
import { readArtifact } from '../src/artifacts.ts';

describe('legacy SCORM exports and authorized learner scores',()=>{
  let f:Awaited<ReturnType<typeof platformFixture>>,dispatcher:pg.Pool,teacher:TestLogin,student:TestLogin,other:TestLogin,admin:TestLogin,assignment:any,workspace:any,pack:any,launchId:string;
  const origin='https://lms.school.example',studentId='20000000-0000-4000-8000-000000000003',otherId='20000000-0000-4000-8000-000000000004',nonce=randomUUID();
  const key=()=>({'Idempotency-Key':randomUUID()}),rev=(revision:number)=>({'If-Match':`"${revision}"`});
  const settings=(origins:string[],revision:number,who=admin)=>f.request('PUT',f.base+'/scorm/settings',who,{origins},rev(revision));
  const launch=(who=student,patch:Record<string,string>={})=>f.request('POST',f.base+`/scorm/packages/${pack.id}/launch`,who,{origin,nonce,...patch});
  const score=(who=student)=>f.request('GET',f.base+`/scorm/launches/${launchId}/score`,who);
  beforeAll(async()=>{
    f=await platformFixture();teacher=await f.login('instructor');student=await f.login('student');other=await f.login('student-two');admin=await f.login('administrator');
    const database=new URL(f.config.databaseUrl);database.username='netforge_dispatcher';database.password='netforge-local-dispatcher';dispatcher=new pg.Pool({connectionString:database.href});await dispatcher.query('SELECT register_grading_build($1)',[await engineBuild()]);
    const classroom=(await f.request('POST',f.base+'/classes',teacher,{name:'Legacy LMS class'},key())).body;
    for(const userId of [studentId,otherId])expect((await f.request('POST',f.base+`/classes/${classroom.id}/roster`,teacher,{userId},key())).status).toBe(201);
    const lab=await f.request('POST',f.base+'/labs',teacher,{title:'SCORM private fixture',content:contentFixture()},key()),published=await f.request('POST',f.base+`/labs/${lab.body.id}/publish`,teacher,{}, {...key(),...rev(1)});expect(published.status).toBe(201);
    assignment=(await f.request('POST',f.base+`/classes/${classroom.id}/assignments`,teacher,{title:'Legacy <script>alert(1)</script>',labRevisionId:published.body.id,feedback:'manual'},key())).body;
    workspace=(await f.request('POST',f.base+`/assignments/${assignment.id}/workspaces`,student,{},key())).body;
  },60_000);
  afterAll(async()=>{await dispatcher?.end();if(f)await f.close();});
  async function submit(solved:boolean){
    workspace=(await f.request('PUT',f.base+'/workspaces/'+workspace.id,student,{topology:solved?contentFixture().solution:contentFixture().document.topology},rev(workspace.revision))).body;
    const response=await f.request('POST',f.base+`/assignments/${assignment.id}/submissions`,student,{workspaceId:workspace.id,workspaceRevision:workspace.revision},key());expect(response.status).toBe(201);
    const lease=randomUUID(),job=(await dispatcher.query('SELECT * FROM claim_grading_job($1)',[lease])).rows[0],input=await readArtifact(f.config,job.tenant_id,job.input_digest),grade=await runEngine('grade',input);
    expect((await dispatcher.query('SELECT finish_grading_job($1,$2,$3,$4,$5,$6,false,NULL) AS ok',[job.tenant_id,job.id,job.generation,lease,job.input_digest,grade])).rows[0].ok).toBe(true);return response.body.id;
  }
  async function policy(patch:Record<string,unknown>){assignment=(await f.request('GET',f.base+'/assignments/'+assignment.id,teacher)).body;const result=await f.request('PUT',f.base+'/assignments/'+assignment.id,teacher,{...assignment.policy,...patch},rev(assignment.revision));expect(result.status).toBe(200);assignment=result.body;}
  it('requires administrator approval for bounded LMS origins and detects stale settings',async()=>{
    expect((await settings([origin],1,teacher)).status).toBe(403);expect((await f.request('GET',f.base+'/scorm/settings',student)).status).toBe(403);
    for(const value of [origin+'/path',origin+'?q=1','https://user:secret@lms.school.example','http://lms.school.example'])expect((await settings([value],1)).status).toBe(400);
    expect((await settings([origin,origin],1)).status).toBe(400);expect((await settings([origin],1)).body).toEqual({origins:[origin],revision:2});expect((await settings([],1)).status).toBe(409);
  });
  it('exports a complete secret-free ZIP with escaped markup and safe repeated requests',async()=>{
    const body={origin,mastery:70},headers=key(),path=f.base+`/assignments/${assignment.id}/scorm`;
    expect((await f.request('POST',path,student,body,key())).status).toBe(404);
    expect((await f.request('POST',path,teacher,{origin:'https://outside.example',mastery:70},key())).status).toBe(403);
    const exported=await f.request('POST',path,teacher,body,headers);expect(exported.status,JSON.stringify(exported.body)).toBe(201);pack=exported.body;
    expect((await f.request('POST',path,teacher,body,headers)).body).toEqual(pack);
    const files=unzipSync(Buffer.from(pack.zip,'base64'));expect(Object.keys(files).sort()).toEqual(['README.txt','config.json','imsmanifest.xml','launch.html','launch.js','runtime.js','style.css']);
    const manifest=strFromU8(files['imsmanifest.xml']!);expect(manifest).toContain('<schemaversion>1.2</schemaversion>');expect(manifest).toContain('adlcp:scormtype="sco"');expect(manifest).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');expect(manifest).toContain('&quot;offline&quot;:false');
    expect(strFromU8(files['launch.html']!)).not.toContain('<script>alert(1)</script>');expect(JSON.parse(strFromU8(files['config.json']!))).toEqual({packageId:pack.id,school:f.tenant,origin:f.config.publicOrigin,lmsOrigin:origin,title:assignment.title,mastery:70});
    expect(Object.values(files).map(value=>strFromU8(value)).join('\n')).not.toContain('hostname Campus');expect((await f.pool.query('SELECT * FROM scorm_packages')).rows).toEqual([]);
    expect((await f.request('GET',f.base+`/scorm/packages/${pack.id}/download`,student)).status).toBe(404);
    const copy=await f.request('GET',f.base+`/scorm/packages/${pack.id}/download`,teacher);expect(copy.status).toBe(200);expect(strFromU8(unzipSync(Buffer.from(copy.body.zip,'base64'))['config.json']!)).toBe(strFromU8(files['config.json']!));
  });
  it('binds a launch to its origin, school account and nonce, including concurrent callbacks',async()=>{
    expect((await launch(student,{origin:'https://other.example'})).status).toBe(403);
    const results=await Promise.all([launch(),launch()]);expect(results.map(result=>result.status)).toEqual([200,200]);expect(results[0]!.body).toEqual(results[1]!.body);launchId=results[0]!.body.id;
    expect((await launch(other)).status).toBe(409);expect((await score(other)).status).toBe(404);expect((await score(teacher)).status).toBe(404);
    expect((await f.pool.query('SELECT * FROM scorm_launches')).rows).toEqual([]);expect((await f.request('GET',`/api/v1/schools/${randomUUID()}/scorm/launches/${launchId}/score`,student)).status).toBe(403);
  });
  it('withholds hidden grades and uses the same highest/latest reviewed score as the gradebook',async()=>{
    expect((await score()).body).toEqual({state:'withheld',origin});await submit(true);expect((await score()).body).toEqual({state:'withheld',origin});
    await policy({feedbackReleased:true});expect((await score()).body).toEqual({state:'graded',origin,score:100,passed:true});
    const second=await submit(false);expect((await score()).body.score).toBe(100);await policy({scoreSelection:'latest'});expect((await score()).body).toEqual({state:'graded',origin,score:0,passed:false});
    await f.owner.query('UPDATE grade_results SET needs_review=true WHERE submission_id=$1',[second]);expect((await score()).body).toEqual({state:'pending',origin});
    await f.owner.query('UPDATE grade_results SET needs_review=false WHERE submission_id=$1',[second]);
    const result=(await f.request('GET',f.base+'/submissions/'+second,teacher)).body;
    expect((await f.request('PUT',f.base+`/submissions/${second}/review`,teacher,{reason:'Reviewed demonstrated objective mastery.',manualScores:[],overridePercent:85},rev(result.revision))).status).toBe(200);
    expect((await score()).body).toEqual({state:'graded',origin,score:85,passed:true});
  },30_000);
  it('stops grade return when a package, origin, enrollment or pinned revision is changed',async()=>{
    const path=f.base+'/scorm/packages/'+pack.id;
    expect((await f.request('PUT',path,teacher,{enabled:false},rev(1))).status).toBe(200);expect((await score()).status).toBe(410);
    expect((await f.request('PUT',path,teacher,{enabled:true},rev(2))).status).toBe(200);expect((await f.request('PUT',path,teacher,{enabled:false},rev(2))).status).toBe(409);
    expect((await settings([],2)).status).toBe(200);expect((await score()).status).toBe(403);expect((await settings([origin],3)).status).toBe(200);
    await f.owner.query("UPDATE enrollments SET state='removed' WHERE tenant_id=$1 AND class_id=$2 AND user_id=$3",[f.tenant,assignment.class_id,studentId]);expect((await score()).status).toBe(404);
    await f.owner.query("UPDATE enrollments SET state='active' WHERE tenant_id=$1 AND class_id=$2 AND user_id=$3",[f.tenant,assignment.class_id,studentId]);
    const second=await f.request('POST',f.base+'/labs',teacher,{title:'Other revision',content:contentFixture()},key()),published=await f.request('POST',f.base+`/labs/${second.body.id}/publish`,teacher,{}, {...key(),...rev(1)});expect(published.status).toBe(201);
    await policy({labRevisionId:published.body.id});expect((await score()).status).toBe(409);expect((await launch()).status).toBe(409);
    expect((await f.request('GET',f.base+`/assignments/${assignment.id}/scorm`,teacher)).body.items[0].outdated).toBe(true);
  });
  it('refuses expired launch reuse and another school account cannot read its score',async()=>{
    await f.owner.query('UPDATE assignments SET lab_revision_id=(SELECT lab_revision_id FROM scorm_packages WHERE id=$1) WHERE id=$2',[pack.id,assignment.id]);
    await f.owner.query("UPDATE scorm_launches SET expires_at=now()-interval '1 second' WHERE id=$1",[launchId]);expect((await score()).status).toBe(410);expect((await launch()).status).toBe(409);
    const renewed=await launch(student,{nonce:randomUUID()});expect(renewed.status).toBe(200);expect((await launch(other)).status).toBe(409);
  });
});
