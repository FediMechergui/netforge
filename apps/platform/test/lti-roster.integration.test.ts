import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { createLocalJWKSet,jwtVerify,type JSONWebKeySet } from 'jose';
import { afterAll,beforeAll,describe,expect,it } from 'vitest';
import { platformFixture,type TestLogin } from './platform-fixture.ts';
import { NRPS } from '../src/lti/types.ts';

describe('LMS roster preview, reconciliation and scoped credentials',()=>{
  let f:Awaited<ReturnType<typeof platformFixture>>,provider:ReturnType<typeof createServer>,issuer:string,teacher:TestLogin,student:TestLogin,registration:any,classroom:any;
  let mode='normal',tokens=0;
  const teacherId='20000000-0000-4000-8000-000000000002',studentId='20000000-0000-4000-8000-000000000003',manualId='20000000-0000-4000-8000-000000000004';
  const key=()=>({'Idempotency-Key':randomUUID()}),role=(name:string)=>'http://purl.imsglobal.org/vocab/lis/v2/membership#'+name;
  const member=(id:string,name=id,status='Active',kind='Learner')=>({user_id:id,name,status,roles:[role(kind)]});
  beforeAll(async()=>{
    provider=createServer((request,response)=>{void(async()=>{
      if(request.url==='/token'){
        const chunks:Buffer[]=[];for await(const chunk of request)chunks.push(Buffer.from(chunk));const body=new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
        expect(body.get('grant_type')).toBe('client_credentials');expect(body.get('scope')).toBe(NRPS+'scope/contextmembership.readonly');
        const jwks=await(await fetch(f.config.publicOrigin+'/api/v1/lti/keys')).json() as JSONWebKeySet;
        const claims=(await jwtVerify(body.get('client_assertion')!,createLocalJWKSet(jwks),{issuer:'roster-client',audience:issuer+'/token',algorithms:['RS256']})).payload;expect(claims.sub).toBe('roster-client');expect(claims.jti).toBeTruthy();tokens++;
        response.writeHead(200,{'Content-Type':'application/json'});response.end(JSON.stringify({access_token:'roster-token',token_type:'Bearer',expires_in:60,scope:body.get('scope')}));return;
      }
      if(request.url?.startsWith('/members')){
        expect(request.headers.authorization).toBe('Bearer roster-token');expect(request.headers.accept).toBe('application/vnd.ims.lti-nrps.v2.membershipcontainer+json');
        const second=request.url.includes('page=2'),headers:Record<string,string>={'Content-Type':'application/vnd.ims.lti-nrps.v2.membershipcontainer+json'};
        if(mode==='external')headers.Link='<https://unregistered.invalid/members>; rel="next"';else if(mode==='loop')headers.Link='<'+issuer+'/members>; rel="next"';else if(!second)headers.Link='<'+issuer+'/members?page=2>; rel="next"';
        const members=second?[member(mode==='duplicate'?'new-student':'existing-student','Former learner','Inactive')]:[member('new-student','New <script>learner</script>'),member('teacher','Teacher','Active','Instructor')];
        response.writeHead(200,headers);response.end(JSON.stringify({id:issuer+request.url,context:{id:mode==='foreign'?'another-course':'roster-course'},members}));return;
      }
      response.writeHead(404);response.end();
    })().catch(()=>{response.writeHead(401);response.end();});});await new Promise<void>(done=>provider.listen(0,'127.0.0.1',done));issuer='http://127.0.0.1:'+(provider.address() as AddressInfo).port;
    f=await platformFixture();teacher=await f.login('instructor');student=await f.login('student');const administrator=await f.login('administrator');
    registration=(await f.request('POST',f.base+'/lms/connections',administrator,{name:'Roster LMS',issuer,clientId:'roster-client',deploymentId:'roster-deployment',authorizationUrl:issuer+'/authorize',jwksUrl:issuer+'/keys',tokenUrl:issuer+'/token',serviceOrigins:[issuer]},key())).body;
    classroom=(await f.request('POST',f.base+'/classes',teacher,{name:'Roster course'},key())).body;
    expect((await f.request('POST',f.base+'/lms/contexts',teacher,{registrationId:registration.id,externalId:'roster-course',classId:classroom.id},key())).status).toBe(201);
    await f.owner.query('UPDATE lti_contexts SET names_url=$1 WHERE class_id=$2',[issuer+'/members',classroom.id]);
    for(const [subject,userId] of [['teacher',teacherId],['existing-student',studentId]])expect((await f.request('POST',f.base+`/lms/connections/${registration.id}/identities`,administrator,{subject,userId},key())).status).toBe(201);
    for(const userId of [studentId,manualId])expect((await f.request('POST',f.base+`/classes/${classroom.id}/roster`,teacher,{userId},key())).status).toBe(201);
    await f.owner.query('UPDATE enrollments SET external_id=$1 WHERE class_id=$2 AND user_id=$3',['lti:'+registration.id+':existing-student',classroom.id,studentId]);
  },60_000);
  afterAll(async()=>{if(f)await f.close();if(provider)await new Promise<void>(done=>provider.close(()=>done()));});
  const preview=()=>f.request('POST',f.base+`/classes/${classroom.id}/lms/roster-preview`,teacher,{});
  const apply=(id:string,removeMissing:boolean,headers=key())=>f.request('POST',f.base+`/classes/${classroom.id}/lms/roster-apply`,teacher,{previewId:id,removeMissing},headers);
  it('refuses a learner before requesting LMS credentials or changing records',async()=>{
    expect((await f.request('POST',f.base+`/classes/${classroom.id}/lms/roster-preview`,student,{})).status).toBe(404);expect(tokens).toBe(0);
    expect((await f.pool.query('SELECT * FROM lti_roster_previews')).rows).toEqual([]);
  });
  it('authenticates scoped NRPS requests and previews both pages without changing enrollment',async()=>{
    const before=(await f.owner.query('SELECT count(*) FROM enrollments')).rows[0].count,result=await preview();expect(result.status,JSON.stringify(result.body)).toBe(200);expect(tokens).toBe(1);
    expect(result.body.changes).toEqual(expect.arrayContaining([expect.objectContaining({subject:'new-student',action:'add'}),expect.objectContaining({subject:'existing-student',action:'remove'})]));expect(result.body.blocked).toBe(false);
    expect((await f.owner.query('SELECT count(*) FROM enrollments')).rows[0].count).toBe(before);
    const applyKey=key(),applied=await apply(result.body.id,false,applyKey);expect(applied.status,JSON.stringify(applied.body)).toBe(200);expect(applied.body).toEqual({enrolled:2,removed:0});expect((await apply(result.body.id,false,applyKey)).body).toEqual(applied.body);
    expect((await f.owner.query('SELECT state FROM enrollments WHERE class_id=$1 AND user_id=$2',[classroom.id,studentId])).rows[0].state).toBe('active');
    expect((await f.owner.query("SELECT count(*) FROM users WHERE display_name='New <script>learner</script>'")).rows[0].count).toBe('1');
  });
  it('applies requested removals only to LMS-managed enrollments, preserving owners and manual members',async()=>{
    const result=await preview(),applied=await apply(result.body.id,true);expect(applied.status).toBe(200);expect(applied.body.removed).toBe(1);
    for(const userId of [teacherId,manualId])expect((await f.owner.query('SELECT state FROM enrollments WHERE class_id=$1 AND user_id=$2',[classroom.id,userId])).rows[0].state).toBe('active');
    expect((await f.owner.query('SELECT state FROM memberships WHERE tenant_id=$1 AND user_id=$2',[f.tenant,studentId])).rows[0].state).toBe('active');
    expect((await apply(result.body.id,true)).status).toBe(410);
  });
  it('refuses stale and expired previews without overwriting later teacher edits',async()=>{
    const stale=await preview();await f.owner.query('UPDATE enrollments SET revision=revision+1 WHERE class_id=$1 AND user_id=$2',[classroom.id,manualId]);expect((await apply(stale.body.id,true)).status).toBe(409);
    const expired=await preview();await f.owner.query("UPDATE lti_roster_previews SET expires_at=now()-interval '1 minute' WHERE id=$1",[expired.body.id]);expect((await apply(expired.body.id,true)).status).toBe(410);
  });
  it('refuses foreign context, duplicate members, pagination loops and unregistered service origins',async()=>{
    for(const [value,status] of [['foreign',502],['duplicate',502],['loop',502],['external',401]] as const){mode=value;expect((await preview()).status,value).toBe(status);}mode='normal';
  });
});
