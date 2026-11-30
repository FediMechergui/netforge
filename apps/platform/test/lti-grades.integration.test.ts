import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { createLocalJWKSet,jwtVerify,type JSONWebKeySet } from 'jose';
import { afterAll,beforeAll,describe,expect,it } from 'vitest';
import { platformFixture,type TestLogin } from './platform-fixture.ts';
import { contentFixture } from './content-fixture.ts';
import { engineBuild,runEngine } from '../src/engine-service.ts';
import { readArtifact } from '../src/artifacts.ts';
import { AGS } from '../src/lti/types.ts';
import { deliverOneGrade,synchronizeOneGradePage } from '../src/lti/grades.ts';

describe('durable LMS score delivery and automatic release',()=>{
  let f:Awaited<ReturnType<typeof platformFixture>>,dispatcher:pg.Pool,teacher:TestLogin,student:TestLogin,administrator:TestLogin,provider:ReturnType<typeof createServer>,issuer:string;
  let registration:any,classroom:any,assignment:any,workspace:any,resourceId:string,secondSubmission:string;
  let failures=0;const received:Record<string,unknown>[]=[];
  const studentId='20000000-0000-4000-8000-000000000003',teacherId='20000000-0000-4000-8000-000000000002';
  const key=()=>({'Idempotency-Key':randomUUID()}),rev=(value:number)=>({'If-Match':'"'+value+'"'});
  beforeAll(async()=>{
    provider=createServer((request,response)=>{void(async()=>{
      const chunks:Buffer[]=[];for await(const chunk of request)chunks.push(Buffer.from(chunk));const raw=Buffer.concat(chunks).toString('utf8');
      if(request.url==='/token'){
        const body=new URLSearchParams(raw);expect(body.get('scope')).toBe(AGS+'scope/score');
        const jwks=await(await fetch(f.config.publicOrigin+'/api/v1/lti/keys')).json() as JSONWebKeySet;const claims=(await jwtVerify(body.get('client_assertion')!,createLocalJWKSet(jwks),{issuer:'grade-client',audience:issuer+'/token',algorithms:['RS256']})).payload;expect(claims.sub).toBe('grade-client');
        response.writeHead(200,{'Content-Type':'application/json'});response.end(JSON.stringify({access_token:'grade-token',token_type:'Bearer',expires_in:60,scope:body.get('scope')}));return;
      }
      if(request.url==='/lineitem/scores?course=one'){
        expect(request.headers.authorization).toBe('Bearer grade-token');expect(request.headers['content-type']).toBe('application/vnd.ims.lis.v1.score+json');received.push(JSON.parse(raw));
        if(failures-->0){response.writeHead(503,{'Retry-After':'1'});response.end('Provider diagnostic must not enter learner records');}else{response.writeHead(204);response.end();}return;
      }
      response.writeHead(404);response.end();
    })().catch(()=>{response.writeHead(401);response.end();});});await new Promise<void>(done=>provider.listen(0,'127.0.0.1',done));issuer='http://127.0.0.1:'+(provider.address() as AddressInfo).port;
    f=await platformFixture();teacher=await f.login('instructor');student=await f.login('student');administrator=await f.login('administrator');
    const database=new URL(f.config.databaseUrl);database.username='netforge_dispatcher';database.password='netforge-local-dispatcher';dispatcher=new pg.Pool({connectionString:database.href});await dispatcher.query('SELECT register_grading_build($1)',[await engineBuild()]);
    classroom=(await f.request('POST',f.base+'/classes',teacher,{name:'LMS graded course'},key())).body;
    expect((await f.request('POST',f.base+`/classes/${classroom.id}/roster`,teacher,{userId:studentId},key())).status).toBe(201);
    const lab=await f.request('POST',f.base+'/labs',teacher,{title:'LMS grade fixture',content:contentFixture()},key()),published=await f.request('POST',f.base+`/labs/${lab.body.id}/publish`,teacher,{}, {...key(),...rev(1)});expect(published.status).toBe(201);
    assignment=(await f.request('POST',f.base+`/classes/${classroom.id}/assignments`,teacher,{title:'Returned grade',labRevisionId:published.body.id,feedback:'manual'},key())).body;
    workspace=(await f.request('POST',f.base+`/assignments/${assignment.id}/workspaces`,student,{},key())).body;
    registration=(await f.request('POST',f.base+'/lms/connections',administrator,{name:'Grade LMS',issuer,clientId:'grade-client',deploymentId:'grade-deployment',authorizationUrl:issuer+'/authorize',jwksUrl:issuer+'/keys',tokenUrl:issuer+'/token',serviceOrigins:[issuer]},key())).body;
    const context=await f.request('POST',f.base+'/lms/contexts',teacher,{registrationId:registration.id,externalId:'course',classId:classroom.id},key());expect(context.status).toBe(201);
    expect((await f.request('POST',f.base+`/lms/connections/${registration.id}/identities`,administrator,{subject:'external-student',userId:studentId},key())).status).toBe(201);
    resourceId=randomUUID();await f.owner.query('INSERT INTO lti_resources(tenant_id,id,context_id,external_id,assignment_id,lineitem_url,scopes) VALUES($1,$2,$3,$4,$5,$6,$7)',[f.tenant,resourceId,context.body.id,'resource',assignment.id,issuer+'/lineitem?course=one',JSON.stringify([AGS+'scope/score'])]);
    await submit(true);
  },60_000);
  afterAll(async()=>{if(dispatcher)await dispatcher.end();if(f)await f.close();if(provider)await new Promise<void>(done=>provider.close(()=>done()));});
  async function submit(solved:boolean){
    workspace=(await f.request('PUT',f.base+'/workspaces/'+workspace.id,student,{topology:solved?contentFixture().solution:contentFixture().document.topology},rev(workspace.revision))).body;
    const submission=await f.request('POST',f.base+`/assignments/${assignment.id}/submissions`,student,{workspaceId:workspace.id,workspaceRevision:workspace.revision},key());expect(submission.status).toBe(201);
    const lease=randomUUID(),job=(await dispatcher.query('SELECT * FROM claim_grading_job($1)',[lease])).rows[0],input=await readArtifact(f.config,job.tenant_id,job.input_digest),grade=await runEngine('grade',input);
    expect((await dispatcher.query('SELECT finish_grading_job($1,$2,$3,$4,$5,$6,false,NULL) AS ok',[job.tenant_id,job.id,job.generation,lease,job.input_digest,grade])).rows[0].ok).toBe(true);return submission.body.id as string;
  }
  async function policy(patch:Record<string,unknown>){assignment=(await f.request('GET',f.base+'/assignments/'+assignment.id,teacher)).body;const saved=await f.request('PUT',f.base+'/assignments/'+assignment.id,teacher,{...assignment.policy,...patch},rev(assignment.revision));expect(saved.status).toBe(200);assignment=saved.body;}
  async function override(percent:number){const row=await f.request('GET',f.base+'/submissions/'+secondSubmission,teacher);expect((await f.request('PUT',f.base+`/submissions/${secondSubmission}/review`,teacher,{reason:'Reviewed against the course rubric.',manualScores:[],overridePercent:percent},rev(row.body.revision))).status).toBe(200);}
  const queue=(retryFailed=false,who=teacher)=>f.request('POST',f.base+`/lms/resources/${resourceId}/grades`,who,{retryFailed});
  const latest=async()=>(await f.owner.query('SELECT * FROM lti_grade_deliveries ORDER BY score_time DESC LIMIT 1')).rows[0];
  it('keeps withheld scores internal and refuses learner access to the delivery queue',async()=>{
    expect((await queue()).body).toMatchObject({withheld:true,queued:0});expect(received).toHaveLength(0);
    expect((await queue(false,student)).status).toBe(404);expect((await f.request('GET',f.base+`/lms/resources/${resourceId}/deliveries`,student)).status).toBe(404);
    expect((await f.pool.query('SELECT * FROM lti_grade_deliveries')).rows).toEqual([]);
  });
  it('queues one released score, retries an LMS outage durably and keeps a stable update timestamp',async()=>{
    await policy({feedbackReleased:true});expect((await queue()).body.queued).toBe(1);expect((await queue()).body.unchanged).toBe(1);
    failures=1;expect(await deliverOneGrade(f.pool,f.config)).toBe(true);expect(await latest()).toMatchObject({status:'queued',attempts:1,last_error:'http_503'});expect(await deliverOneGrade(f.pool,f.config)).toBe(false);
    await f.owner.query('UPDATE lti_grade_deliveries SET available_at=now()');expect(await deliverOneGrade(f.pool,f.config)).toBe(true);expect(await latest()).toMatchObject({status:'delivered',attempts:2});
    expect(received).toHaveLength(2);expect(received[0]).toEqual(received[1]);expect(received[1]).toMatchObject({userId:'external-student',scoreGiven:100,scoreMaximum:100,activityProgress:'Completed',gradingProgress:'FullyGraded'});
    expect(Object.keys(received[1]!).sort()).toEqual(['activityProgress','gradingProgress','scoreGiven','scoreMaximum','timestamp','userId']);
  });
  it('uses highest or latest selection and serializes newer grade timestamps',async()=>{
    secondSubmission=await submit(false);expect((await queue()).body.unchanged).toBe(1);await policy({scoreSelection:'latest'});expect((await queue()).body.queued).toBe(1);
    expect(await deliverOneGrade(f.pool,f.config)).toBe(true);expect(received.at(-1)?.scoreGiven).toBe(0);expect(Date.parse(String(received.at(-1)?.timestamp))).toBeGreaterThan(Date.parse(String(received[0]?.timestamp)));
  });
  it('synchronizes instructor overrides automatically and recovers an expired delivery lease',async()=>{
    expect((await f.request('PUT',f.base+`/lms/resources/${resourceId}/automatic-grades`,teacher,{enabled:true})).status).toBe(200);
    await override(40);expect(await synchronizeOneGradePage(f.pool,f.config)).toBe(true);expect(await deliverOneGrade(f.pool,f.config)).toBe(true);expect(received.at(-1)?.scoreGiven).toBe(40);
    await override(60);expect((await queue()).body.queued).toBe(1);const stale=randomUUID(),leased=(await f.pool.query('SELECT * FROM claim_lti_grade($1)',[stale])).rows[0];expect(leased).toBeTruthy();
    await f.owner.query("UPDATE lti_grade_deliveries SET lease_until=now()-interval '1 second' WHERE id=$1",[leased.id]);
    const work=await Promise.all([deliverOneGrade(f.pool,f.config),deliverOneGrade(f.pool,f.config)]);expect(work.filter(Boolean)).toHaveLength(1);expect(await latest()).toMatchObject({status:'delivered',attempts:2});expect(received.at(-1)?.scoreGiven).toBe(60);
  });
  it('supersedes queued updates and rechecks feedback release before any network delivery',async()=>{
    await override(70);expect((await queue()).body.queued).toBe(1);await override(80);expect((await queue()).body.queued).toBe(1);
    expect((await f.owner.query("SELECT count(*) FROM lti_grade_deliveries WHERE status='superseded'")).rows[0].count).toBe('1');
    const before=received.length;await policy({feedbackReleased:false});expect(await deliverOneGrade(f.pool,f.config)).toBe(true);expect(received).toHaveLength(before);expect((await latest()).status).toBe('superseded');
    await policy({feedbackReleased:true});expect((await queue()).body.queued).toBe(1);expect(await deliverOneGrade(f.pool,f.config)).toBe(true);expect(received.at(-1)?.scoreGiven).toBe(80);
  });
  it('stops after bounded retries and retries only the current reviewed grade on explicit request',async()=>{
    await override(85);expect((await queue()).body.queued).toBe(1);failures=10;
    for(let i=0;i<5;i++){await f.owner.query("UPDATE lti_grade_deliveries SET available_at=now() WHERE status='queued'");expect(await deliverOneGrade(f.pool,f.config)).toBe(true);}
    expect(await latest()).toMatchObject({status:'failed',attempts:5,last_error:'http_503'});expect(await deliverOneGrade(f.pool,f.config)).toBe(false);expect((await queue()).body.unchanged).toBe(1);
    failures=0;expect((await queue(true)).body.retried).toBe(1);expect(await deliverOneGrade(f.pool,f.config)).toBe(true);expect((await latest()).status).toBe('delivered');
    const history=await f.request('GET',f.base+`/lms/resources/${resourceId}/deliveries`,teacher);expect(history.status).toBe(200);expect(JSON.stringify(history.body)).not.toContain('Provider diagnostic');
    const first=await f.request('GET',f.base+`/lms/resources/${resourceId}/deliveries?limit=2`,teacher);expect(first.body.items).toHaveLength(2);expect(first.body.next).toBeTruthy();
    const next=await f.request('GET',f.base+`/lms/resources/${resourceId}/deliveries?limit=2&before=${first.body.next}`,teacher);expect(next.status).toBe(200);expect(next.body.items).toHaveLength(2);
    expect(next.body.items.some((item:{id:string})=>first.body.items.some((previous:{id:string})=>previous.id===item.id))).toBe(false);
    expect((await f.request('GET',f.base+`/lms/resources/${resourceId}/deliveries?before=${randomUUID()}`,teacher)).status).toBe(404);
  });
  it('rechecks instructor authorization and permits an authorized administrator to resume current delivery',async()=>{
    await override(90);expect((await queue()).body.queued).toBe(1);const before=received.length;
    await f.owner.query("UPDATE memberships SET role='student' WHERE tenant_id=$1 AND user_id=$2",[f.tenant,teacherId]);
    expect(await deliverOneGrade(f.pool,f.config)).toBe(true);expect(await latest()).toMatchObject({status:'failed',last_error:'lti_authorization_changed'});expect(received).toHaveLength(before);
    expect((await queue(true,administrator)).body.retried).toBe(1);expect(await deliverOneGrade(f.pool,f.config)).toBe(true);expect(received.at(-1)?.scoreGiven).toBe(90);
  });
});
