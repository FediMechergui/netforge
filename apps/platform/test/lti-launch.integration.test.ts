import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { createLocalJWKSet,exportJWK,generateKeyPair,jwtVerify,SignJWT,type JWTPayload,type JSONWebKeySet } from 'jose';
import { afterAll,beforeAll,describe,expect,it } from 'vitest';
import { platformFixture,type TestLogin } from './platform-fixture.ts';
import { contentFixture } from './content-fixture.ts';
import { engineBuild } from '../src/engine-service.ts';
import { AGS,DL,LTI,NRPS } from '../src/lti/types.ts';

describe('LTI course launches and signed content selection',()=>{
  let f:Awaited<ReturnType<typeof platformFixture>>,administrator:TestLogin,teacher:TestLogin,student:TestLogin;
  let keys:Awaited<ReturnType<typeof generateKeyPair>>,provider:ReturnType<typeof createServer>,issuer:string,connection:any,classroom:any,assignment:any;
  const providerKeys:JSONWebKeySet={keys:[]};
  const key=()=>({'Idempotency-Key':randomUUID()});
  const learner='http://purl.imsglobal.org/vocab/lis/v2/membership#Learner',instructor='http://purl.imsglobal.org/vocab/lis/v2/membership#Instructor';
  beforeAll(async()=>{
    keys=await generateKeyPair('RS256',{extractable:true});const publicKey={...await exportJWK(keys.publicKey),kid:'lms-key',alg:'RS256',use:'sig'};
    providerKeys.keys.push(publicKey);
    provider=createServer((request,response)=>{if(request.url==='/keys'){response.writeHead(200,{'Content-Type':'application/json'});response.end(JSON.stringify(providerKeys));}else{response.writeHead(404);response.end();}});await new Promise<void>(done=>provider.listen(0,'127.0.0.1',done));issuer='http://127.0.0.1:'+(provider.address() as AddressInfo).port;
    f=await platformFixture();administrator=await f.login('administrator');teacher=await f.login('instructor');student=await f.login('student');
    const registered=await f.request('POST',f.base+'/lms/connections',administrator,{name:'Test school LMS',issuer,clientId:'netforge-test',deploymentId:'school-deployment',authorizationUrl:issuer+'/authorize',jwksUrl:issuer+'/keys',tokenUrl:issuer+'/token',serviceOrigins:[issuer]},key());expect(registered.status,JSON.stringify(registered.body)).toBe(201);connection=registered.body;
    classroom=(await f.request('POST',f.base+'/classes',teacher,{name:'LMS course'},key())).body;
    expect((await f.request('POST',f.base+'/lms/contexts',teacher,{registrationId:connection.id,externalId:'course-1',classId:classroom.id},key())).status).toBe(201);
    expect((await f.request('POST',f.base+`/lms/connections/${connection.id}/identities`,administrator,{subject:'teacher-subject',userId:'20000000-0000-4000-8000-000000000002'},key())).status).toBe(201);
    await f.owner.query('INSERT INTO grading_builds(digest) VALUES($1) ON CONFLICT DO NOTHING',[await engineBuild()]);
    const lab=await f.request('POST',f.base+'/labs',teacher,{title:'Linked assignment',content:contentFixture()},key());const published=await f.request('POST',f.base+`/labs/${lab.body.id}/publish`,teacher,{}, {...key(),'If-Match':'"1"'});expect(published.status).toBe(201);
    const created=await f.request('POST',f.base+`/classes/${classroom.id}/assignments`,teacher,{title:'Linked assignment',labRevisionId:published.body.id},key());expect(created.status).toBe(201);assignment=created.body;
  },60_000);
  afterAll(async()=>{if(f)await f.close();if(provider)await new Promise<void>(done=>provider.close(()=>done()));});
  async function begin(extra:Record<string,string>={}){
    const target=f.config.publicOrigin+`/api/v1/lti/${connection.id}/launch`,query=new URLSearchParams({iss:issuer,client_id:connection.client_id,login_hint:'launch-user',target_link_uri:target,...extra});
    const response=await fetch(f.config.publicOrigin+`/api/v1/lti/${connection.id}/login?`+query,{redirect:'manual'});
    expect(response.status).toBe(302);const next=new URL(response.headers.get('Location')!);expect(next.origin).toBe(issuer);expect(next.searchParams.get('response_mode')).toBe('form_post');
    return {target,state:next.searchParams.get('state')!,nonce:next.searchParams.get('nonce')!,cookie:response.headers.getSetCookie()[0]!.split(';')[0]!};
  }
  function claims(attempt:Awaited<ReturnType<typeof begin>>,patch:JWTPayload={}):JWTPayload{return {iss:issuer,aud:connection.client_id,iat:Math.floor(Date.now()/1000),exp:Math.floor(Date.now()/1000)+180,sub:'teacher-subject',nonce:attempt.nonce,[LTI+'version']:'1.3.0',[LTI+'message_type']:'LtiDeepLinkingRequest',[LTI+'deployment_id']:connection.deployment_id,[LTI+'target_link_uri']:attempt.target,[LTI+'roles']:[instructor],[LTI+'context']:{id:'course-1',title:'LMS course'},[DL+'deep_linking_settings']:{deep_link_return_url:issuer+'/select',accept_types:['ltiResourceLink'],accept_presentation_document_targets:['window'],accept_multiple:true,accept_lineitem:true,data:'<opaque LMS state>'},...patch};}
  async function finish(attempt:Awaited<ReturnType<typeof begin>>,patch:JWTPayload={},cookie=attempt.cookie,signing=keys.privateKey,kid='lms-key'){
    const token=await new SignJWT(claims(attempt,patch)).setProtectedHeader({alg:'RS256',kid}).sign(signing);
    return fetch(attempt.target,{method:'POST',redirect:'manual',headers:{'Content-Type':'application/x-www-form-urlencoded',Cookie:cookie,Origin:issuer},body:new URLSearchParams({state:attempt.state,id_token:token})});
  }
  it('keeps registration and identity mapping administrative and isolated by school',async()=>{
    expect((await f.request('GET',f.base+'/lms/connections',student)).status).toBe(403);expect((await f.request('GET',f.base+'/lms/connections',teacher)).status).toBe(403);
    expect((await f.pool.query('SELECT id FROM lti_registrations')).rows).toEqual([]);
    expect((await f.request('GET','/api/v1/schools/'+randomUUID()+'/lms/connections',administrator)).status).toBe(403);
    expect((await f.request('POST',f.base+`/lms/connections/${connection.id}/identities`,teacher,{subject:'forged',userId:'20000000-0000-4000-8000-000000000003'},key())).status).toBe(403);
    const r=await f.request('POST',f.base+'/lms/connections',administrator,{name:'Invalid endpoint',issuer:'http://private.example',clientId:'other',deploymentId:'other',authorizationUrl:issuer+'/authorize',jwksUrl:issuer+'/keys',tokenUrl:issuer+'/token',serviceOrigins:[issuer]},key());expect(r.status).toBe(400);
  });
  it('binds launches to browser state, issuer, audience, signature, nonce, deployment, target and roles',async()=>{
    for(const patch of [{iss:issuer+'/other'},{aud:'another-client'},{aud:[connection.client_id,'other'],azp:'other'},{aud:[connection.client_id,'other'],azp:connection.client_id},{nonce:'wrong'}, {[LTI+'deployment_id']:'other'},{[LTI+'target_link_uri']:'https://outside.invalid'}, {[LTI+'roles']:['http://purl.imsglobal.org/vocab/lis/v2/institution/person#Administrator']},{exp:Math.floor(Date.now()/1000)-60},{iat:Math.floor(Date.now()/1000)+100}]){
      const response=await finish(await begin(),patch);expect(response.status,JSON.stringify(patch)).toBe(401);
    }
    const attempt=await begin();expect((await finish(attempt,{},'netforge-lti=wrong')).status).toBe(401);
    const wrong=await generateKeyPair('RS256');expect((await finish(attempt,{},attempt.cookie,wrong.privateKey)).status).toBe(401);
    expect((await finish(await begin(),{[NRPS+'claim/namesroleservice']:{context_memberships_url:'https://unregistered.invalid/roster'}})).status).toBe(401);
  },30_000);
  it('launches the mapped instructor and returns a verifiable, one-use deep-link selection',async()=>{
    const attempt=await begin(),response=await finish(attempt);expect(response.status,await response.text()).toBe(303);
    expect((await finish(attempt)).status).toBe(401);
    const location=new URL(response.headers.get('Location')!,f.config.publicOrigin),launch=location.searchParams.get('lti')!;
    const details=await f.request('GET',f.base+'/lms/launches/'+launch,teacher);expect(details.body).toMatchObject({class_id:classroom.id,message_type:'LtiDeepLinkingRequest'});
    expect((await f.request('GET',f.base+'/lms/launches/'+launch,student)).status).toBe(404);
    const selectionKey=key(),selected=await f.request('POST',f.base+`/lms/launches/${launch}/select`,teacher,{assignments:[assignment.id]},selectionKey);expect(selected.status).toBe(200);expect(selected.body.url).toBe(issuer+'/select');
    const jwks=await(await fetch(f.config.publicOrigin+'/api/v1/lti/keys')).json() as JSONWebKeySet;expect(JSON.stringify(jwks)).not.toContain('"d":');
    const payload=(await jwtVerify(selected.body.jwt,createLocalJWKSet(jwks),{issuer:connection.client_id,audience:issuer,algorithms:['RS256']})).payload;
    expect(payload[LTI+'message_type']).toBe('LtiDeepLinkingResponse');expect(payload.nonce).toMatch(/^[A-Za-z0-9_-]{43}$/);expect(payload[DL+'data']).toBe('<opaque LMS state>');expect(payload[DL+'content_items']).toMatchObject([{type:'ltiResourceLink',custom:{netforge_assignment:assignment.id},lineItem:{scoreMaximum:100},presentation:{documentTarget:'window'}}]);
    expect((await f.request('POST',f.base+`/lms/launches/${launch}/select`,teacher,{assignments:[assignment.id]},selectionKey)).body).toEqual(selected.body);
    await f.owner.query("UPDATE memberships SET role='student' WHERE tenant_id=$1 AND user_id=$2",[f.tenant,'20000000-0000-4000-8000-000000000002']);
    try{expect((await f.request('POST',f.base+`/lms/launches/${launch}/select`,teacher,{assignments:[assignment.id]},selectionKey)).status).toBe(403);}
    finally{await f.owner.query("UPDATE memberships SET role='instructor' WHERE tenant_id=$1 AND user_id=$2",[f.tenant,'20000000-0000-4000-8000-000000000002']);}
    expect((await f.request('POST',f.base+`/lms/launches/${launch}/select`,teacher,{assignments:[]},key())).status).toBe(410);
  });
  it('refreshes public LMS keys on a new signing identifier and retains the previous key during overlap',async()=>{
    const replacement=await generateKeyPair('RS256',{extractable:true});providerKeys.keys.push({...await exportJWK(replacement.publicKey),kid:'lms-next',alg:'RS256',use:'sig'});
    await new Promise(resolve=>setTimeout(resolve,1100));
    const attempt=await begin();expect((await finish(attempt,{},attempt.cookie,replacement.privateKey,'lms-next')).status).toBe(303);
    expect((await finish(await begin())).status).toBe(303);
  });
  it('provisions a learner only into the signed course and refuses removed enrollments and silent instructor promotion',async()=>{
    const patch={[LTI+'message_type']:'LtiResourceLinkRequest',[LTI+'roles']:[learner],sub:'learner-subject',name:'<script>name</script>',[LTI+'resource_link']:{id:'resource-one'},[LTI+'custom']:{netforge_assignment:assignment.id},[AGS+'claim/endpoint']:{lineitem:issuer+'/lineitems/one',scope:[AGS+'scope/score']}};
    const response=await finish(await begin(),patch);expect(response.status,await response.text()).toBe(303);
    const user=(await f.owner.query('SELECT i.user_id,m.role,u.display_name FROM lti_identities i JOIN memberships m ON m.tenant_id=i.tenant_id AND m.user_id=i.user_id JOIN users u ON u.id=i.user_id WHERE i.registration_id=$1 AND i.subject=$2',[connection.id,'learner-subject'])).rows[0];expect(user).toMatchObject({role:'student',display_name:'<script>name</script>'});
    const sessionCookie=response.headers.getSetCookie().find(value=>value.startsWith('netforge-session='))!.split(';')[0]!;
    const account=await(await fetch(f.config.publicOrigin+'/api/v1/session',{headers:{Cookie:sessionCookie}})).json() as {csrf:string};
    const who={cookie:sessionCookie,csrf:account.csrf};expect((await f.request('GET',f.base+'/assignments/'+assignment.id,who)).status).toBe(200);
    expect((await finish(await begin(),{...patch,[LTI+'roles']:[instructor]})).status).toBe(403);
    await f.owner.query("UPDATE enrollments SET state='removed' WHERE tenant_id=$1 AND class_id=$2 AND user_id=$3",[f.tenant,classroom.id,user.user_id]);
    expect((await finish(await begin(),patch)).status).toBe(403);
    expect((await finish(await begin(),{sub:'unknown-instructor'})).status).toBe(403);
  });
  it('refuses changed registration settings, expired state, duplicate forms and cross-course resource links',async()=>{
    const expired=await begin();await f.owner.query("UPDATE lti_states SET expires_at=now()-interval '1 minute' WHERE nonce=$1",[expired.nonce]);expect((await finish(expired)).status).toBe(401);
    const changed=await begin();await f.owner.query('UPDATE lti_registrations SET revision=revision+1 WHERE id=$1',[connection.id]);expect((await finish(changed)).status).toBe(401);
    const duplicate=await fetch(changed.target,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:'state=a&state=b&id_token=c'});expect(duplicate.status).toBe(400);
    expect((await finish(await begin(),{[LTI+'message_type']:'LtiResourceLinkRequest',[LTI+'context']:{id:'course-other'},[LTI+'resource_link']:{id:'foreign'},[LTI+'custom']:{netforge_assignment:assignment.id}})).status).toBe(401);
    expect((await f.owner.query("SELECT count(*) FROM lti_contexts WHERE external_id='course-other'")).rows[0].count).toBe('0');
  });
});
