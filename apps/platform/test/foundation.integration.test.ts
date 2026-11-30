import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { createServer, type Server } from 'node:http';
import pg from 'pg';
import { afterAll,beforeAll,describe,expect,it } from 'vitest';
import { readConfig } from '../src/config.ts';
import { createPool,transaction,withUser } from '../src/db.ts';
import { migrate } from '../src/migrate.ts';
import { createPlatformServer } from '../src/server.ts';
import { DEV_ACCOUNTS,DEV_TENANT } from '../src/seed.ts';
import { createOidc } from '../src/oidc.ts';
import { errorResponse } from '../src/http.ts';
import { closeServer,testProvider } from './oidc-provider.ts';
import { provisionAdministrator } from '../src/provision.ts';

/** Tests own an isolated database; never reset the school's development database. */
describe('classroom foundation with PostgreSQL and real HTTP',()=>{
  const database=`netforge_test_${randomUUID().replaceAll('-','')}`;
  const adminUrl=new URL(process.env.NETFORGE_TEST_MIGRATION_URL??'postgres://netforge_migrator:netforge-local-migrator@localhost:54329/netforge');
  const testUrl=new URL(adminUrl);testUrl.pathname='/'+database;
  const appUrl=new URL(testUrl);appUrl.username='netforge_app';appUrl.password='netforge-local-app';
  const foreignTenant=randomUUID(),foreignUser=randomUUID();
  let admin:pg.Client,pool:pg.Pool,server:Server,origin:string;
  type Login={cookie:string;csrf:string};
  let teacher:Login,student:Login,second:Login,administrator:Login;
  let oidcMember:Login;
  let classId:string;
  const request=async(method:string,path:string,who?:Login,body?:unknown,headers:Record<string,string>={})=>{
    const response=await fetch(origin+path,{method,headers:{Origin:origin,...(who?{Cookie:who.cookie,'X-CSRF-Token':who.csrf}:{}),...(body===undefined?{}:{'Content-Type':'application/json'}),...headers},...(body===undefined?{}:{body:JSON.stringify(body)})});
    return {status:response.status,body:await response.json() as any,headers:response.headers};
  };
  const login=async(account:string):Promise<Login>=>{
    const response=await request('POST','/api/v1/session/development',undefined,{account});
    expect(response.status).toBe(200);
    return {csrf:response.body.csrf,cookie:response.headers.getSetCookie()[0]!.split(';')[0]!};
  };
  const base=`/api/v1/schools/${DEV_TENANT}`;
  beforeAll(async()=>{
    admin=new pg.Client({connectionString:adminUrl.href});await admin.connect();
    await admin.query(`CREATE DATABASE "${database}"`);
    await migrate(testUrl.href,'netforge-local-app');
    const owner=new pg.Client({connectionString:testUrl.href});await owner.connect();
    try{
      await owner.query('INSERT INTO tenants(id,name) VALUES($1,$2),($3,$4)',[DEV_TENANT,'Test school',foreignTenant,'Other school']);
      for(const account of DEV_ACCOUNTS){
        await owner.query('INSERT INTO users(id,issuer,subject,display_name) VALUES($1,$2,$3,$4)',[account.id,'netforge:development',account.subject,account.name]);
        await owner.query('INSERT INTO memberships(tenant_id,user_id,role) VALUES($1,$2,$3)',[DEV_TENANT,account.id,account.role]);
      }
      await owner.query('INSERT INTO users(id,issuer,subject,display_name) VALUES($1,$2,$3,$4)',[foreignUser,'test:other','outsider','Outside student']);
      await owner.query("INSERT INTO memberships(tenant_id,user_id,role) VALUES($1,$2,'student')",[foreignTenant,foreignUser]);
    }finally{await owner.end();}
    pool=createPool(appUrl.href);
    const config=readConfig({NETFORGE_DATABASE_URL:appUrl.href});
    server=createPlatformServer(config,pool);
    await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
    origin=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;config.publicOrigin=origin;
    teacher=await login('instructor');student=await login('student');second=await login('student-two');administrator=await login('administrator');
  },60_000);
  afterAll(async()=>{
    if(server)await new Promise<void>(resolve=>server.close(()=>resolve()));
    if(pool)await pool.end();
    if(admin){
      // This exact generated name was created by this test and has no school data.
      if(!/^netforge_test_[0-9a-f]{32}$/.test(database))throw new Error('Invalid test database cleanup target');
      await admin.query(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);await admin.end();
    }
  });
  it('serves health and schemas; sessions expose only verified memberships',async()=>{
    expect((await request('GET','/health/ready')).status).toBe(200);
    const session=await request('GET','/api/v1/session',student);
    expect(session.body.memberships.map((m:any)=>m.id)).toEqual([DEV_TENANT]);
    expect(session.body.user.name).toBe('Example student');
    expect(session.body.csrf).toBe(student.csrf);
    expect((await request('GET','/api/v1/openapi.json')).body.paths[base.replace(DEV_TENANT,'{tenant}')+'/classes'].post.requestBody.content['application/json'].schema.required).toContain('name');
    expect((await request('GET','/api/v1/session')).status).toBe(401);
    expect((await request('GET',base+'/members',student)).status).toBe(403);
    expect((await request('GET',base+'/members',teacher)).body.items).toHaveLength(4);
  });
  it('enforces role, origin and CSRF before writes',async()=>{
    expect((await request('POST',base+'/classes',student,{name:'Forbidden'},{'Idempotency-Key':'student-create'})).status).toBe(403);
    expect((await request('POST',base+'/classes',teacher,{name:'CSRF'},{'Idempotency-Key':'csrf-test','X-CSRF-Token':'wrong'})).body.error.code).toBe('csrf_refused');
    expect((await request('POST',base+'/classes',teacher,{name:'Origin'},{Origin:'https://elsewhere.example','Idempotency-Key':'origin-test'})).body.error.code).toBe('origin_refused');
    expect((await request('POST',base+'/classes',teacher,{name:'Missing key'})).body.error.code).toBe('idempotency_key_required');
  });
  it('commits a retried creation only once and rejects reuse with different data',async()=>{
    const calls=await Promise.all([1,2].map(()=>request('POST',base+'/classes',teacher,{name:'Routing class'},{'Idempotency-Key':'create-routing-class'})));
    expect(calls.map(c=>c.status)).toEqual([201,201]);classId=calls[0]!.body.id;
    expect(calls[1]!.body.id).toBe(classId);
    expect((await request('GET',base+'/classes',teacher)).body.items).toHaveLength(1);
    expect((await request('POST',base+'/classes',teacher,{name:'Different'},{'Idempotency-Key':'create-routing-class'})).status).toBe(409);
  });
  it('hides other schools and unenrolled student classes',async()=>{
    expect((await request('GET',`/api/v1/schools/${foreignTenant}/classes`,teacher)).status).toBe(403);
    expect((await request('GET',base+'/classes/'+classId,student)).status).toBe(404);
    expect((await request('GET',base+'/classes',student)).body.items).toEqual([]);
    expect((await request('POST',base+'/classes/'+classId+'/roster',teacher,{userId:foreignUser},{'Idempotency-Key':'foreign-enrollment'})).status).toBe(404);
  });
  it('enrolls school members without elevating their school role',async()=>{
    const enrolled=await request('POST',base+'/classes/'+classId+'/roster',teacher,{userId:DEV_ACCOUNTS[2].id},{'Idempotency-Key':'enroll-student-one'});
    expect(enrolled.status).toBe(201);
    expect((await request('GET',base+'/classes/'+classId,student)).status).toBe(200);
    expect((await request('GET',base+'/classes/'+classId+'/roster',student)).status).toBe(404);
    expect((await request('GET',base+'/classes/'+classId,second)).status).toBe(404);
    expect((await request('POST',base+'/classes/'+classId+'/roster',teacher,{userId:DEV_ACCOUNTS[2].id,role:'instructor'},{'Idempotency-Key':'elevate-student-one'})).status).toBe(409);
  });
  it('uses revision preconditions and refuses stale edits',async()=>{
    const path=base+'/classes/'+classId,body={name:'Routing 2026',description:'Lab group',archived:false};
    expect((await request('PUT',path,teacher,body)).status).toBe(428);
    expect((await request('PUT',path,teacher,body,{'If-Match':'"1"'})).body.revision).toBe(2);
    expect((await request('PUT',path,teacher,body,{'If-Match':'"1"'})).status).toBe(409);
    expect((await request('PUT',path,student,body,{'If-Match':'"2"'})).status).toBe(404);
  });
  it('forces RLS even for direct queries, resets transaction identity and rejects cross-school foreign keys',async()=>{
    expect((await pool.query('SELECT * FROM classes')).rows).toEqual([]);
    const memberships=await withUser(pool,DEV_ACCOUNTS[2].id,async tx=>(await tx.query('SELECT user_id FROM memberships')).rows);
    expect(memberships.map(m=>m.user_id)).toEqual([DEV_ACCOUNTS[2].id]);
    expect((await pool.query('SELECT * FROM memberships')).rows).toEqual([]);
    await expect(transaction(pool,async tx=>{
      await tx.query("SELECT set_config('netforge.tenant_id',$1,true)",[DEV_TENANT]);
      await tx.query("INSERT INTO enrollments(tenant_id,class_id,user_id,role) VALUES($1,$2,$3,'student')",[DEV_TENANT,classId,foreignUser]);
    })).rejects.toMatchObject({code:'23503'});
    const role=await pool.query('SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user');
    expect(role.rows[0]).toEqual({rolsuper:false,rolbypassrls:false});
  });
  it('revokes enrollment immediately and protects the last administrator',async()=>{
    const path=base+'/classes/'+classId+'/roster/'+DEV_ACCOUNTS[2].id;
    expect((await request('DELETE',path,teacher,undefined,{'If-Match':'"1"'})).status).toBe(200);
    expect((await request('GET',base+'/classes/'+classId,student)).status).toBe(404);
    expect((await request('PUT',base+'/members/'+DEV_ACCOUNTS[0].id,administrator,{role:'student',state:'active'},{'If-Match':'"1"'})).body.error.code).toBe('last_administrator');
    expect((await request('GET',base+'/audit',teacher)).status).toBe(403);
    expect((await request('GET',base+'/audit',administrator)).body.items.filter((e:any)=>e.action==='class.created')).toHaveLength(1);
  });
  it('rechecks membership for existing sessions and rejects old rotated session tokens',async()=>{
    expect((await request('PUT',base+'/members/'+DEV_ACCOUNTS[3].id,administrator,{role:'student',state:'removed'},{'If-Match':'"1"'})).status).toBe(200);
    expect((await request('GET',base+'/classes',second)).status).toBe(403);
    const rotated=await request('POST','/api/v1/session/rotate',student,{});
    expect(rotated.status).toBe(200);
    expect((await request('GET','/api/v1/session',student)).status).toBe(401);
    const fresh={csrf:rotated.body.csrf,cookie:rotated.headers.getSetCookie()[0]!.split(';')[0]!};
    expect((await request('POST','/api/v1/session/logout',fresh,{})).status).toBe(200);
    expect((await request('GET','/api/v1/session',fresh)).status).toBe(401);
  });
  it('validates real OIDC signatures, PKCE, browser state, nonce, audience, issuer, expiry and one-use callbacks',async()=>{
    const provider=await testProvider();
    const config=readConfig({NETFORGE_DATABASE_URL:appUrl.href});
    let oidc:ReturnType<typeof createOidc>;
    const authServer=createServer((req,res)=>{
      const url=new URL(req.url!,config.publicOrigin);
      const action=url.pathname==='/login'?oidc.begin(res):oidc.finish(req,res,url);
      void action.catch(error=>errorResponse(res,error));
    });
    await new Promise<void>(resolve=>authServer.listen(0,'127.0.0.1',resolve));
    config.publicOrigin=`http://127.0.0.1:${(authServer.address() as AddressInfo).port}`;
    oidc=createOidc(pool,config,{issuer:provider.issuer,clientId:'school-client',clientSecret:'test-provider-secret',mfaAcr:[]});
    const begin=async(code:string)=>{
      const response=await fetch(config.publicOrigin+'/login',{redirect:'manual'});
      expect(response.status).toBe(302);
      const target=new URL(response.headers.get('location')!);
      expect(target.searchParams.get('code_challenge_method')).toBe('S256');
      provider.register(code,target);
      return {cookie:response.headers.getSetCookie()[0]!.split(';')[0]!,url:config.publicOrigin+'/api/v1/session/callback?'+new URLSearchParams({state:target.searchParams.get('state')!,code})};
    };
    try{
      const attempt=await begin('valid-code');
      expect((await fetch(attempt.url,{redirect:'manual',headers:{Cookie:'netforge-login=wrong'}})).status).toBe(401);
      const accepted=await fetch(attempt.url,{redirect:'manual',headers:{Cookie:attempt.cookie}});
      expect(accepted.status).toBe(303);expect(accepted.headers.get('location')).toBe('/classroom');
      const cookie=accepted.headers.getSetCookie().find(c=>c.startsWith('netforge-session='))!.split(';')[0]!;
      const account=await request('GET','/api/v1/session',{cookie,csrf:''});
      oidcMember={cookie,csrf:account.body.csrf};
      expect(account.body.user.name).toBe('OIDC learner');expect(account.body.mfa).toBe(true);
      expect(account.body.memberships).toEqual([]); // A provider's roles/email cannot grant school privileges.
      expect((await fetch(attempt.url,{redirect:'manual',headers:{Cookie:attempt.cookie}})).status).toBe(401);
      for(const mode of ['audience','nonce','issuer','expired'] as const){
        provider.setMode(mode);const bad=await begin(mode+'-code');
        expect((await fetch(bad.url,{redirect:'manual',headers:{Cookie:bad.cookie}})).status,mode).toBe(401);
      }
      provider.setMode('valid');
      const other=await begin('next-code');
      expect((await fetch(other.url,{redirect:'manual',headers:{Cookie:other.cookie}})).status).toBe(303);
      expect((await pool.query('SELECT id FROM users WHERE issuer=$1 AND subject=$2',[provider.issuer,'stable-provider-subject'])).rowCount).toBe(1);
    }finally{await closeServer(authServer);await provider.close();}
  });
  it('accepts a scoped invitation for a new school member exactly once and refuses exhausted tokens',async()=>{
    const created=await request('POST',base+`/classes/${classId}/invitations`,teacher,{maxUses:1},{'Idempotency-Key':'invite-oidc-student'});
    expect(created.status).toBe(201);
    const retried=await request('POST',base+`/classes/${classId}/invitations`,teacher,{maxUses:1},{'Idempotency-Key':'invite-oidc-student'});
    expect(retried.body.token).toBe(created.body.token);
    expect((await request('GET',base+'/classes/'+classId,oidcMember)).status).toBe(403);
    const preview=await request('GET','/api/v1/invitations/'+created.body.token,oidcMember);
    expect(preview.body).toMatchObject({school:'Test school',className:'Routing 2026',role:'student'});
    const accept=()=>request('POST','/api/v1/invitations/accept',oidcMember,{token:created.body.token});
    expect((await accept()).body).toEqual({tenantId:DEV_TENANT,classId});
    expect((await accept()).status).toBe(200);
    expect((await request('GET',base+'/classes/'+classId,oidcMember)).status).toBe(200);
    const signedIn=await login('student');
    expect((await request('POST','/api/v1/invitations/accept',signedIn,{token:created.body.token})).status).toBe(410);
    const list=await request('GET',base+`/classes/${classId}/invitations`,teacher);
    expect(list.body.items.find((i:any)=>i.id===created.body.id).uses).toBe(1);
    expect(JSON.stringify(list.body)).not.toContain(created.body.token);
  });
  it('serializes capacity, does not elevate from a request body and keeps removed memberships revoked',async()=>{
    const created=await request('POST',base+`/classes/${classId}/invitations`,teacher,{maxUses:1},{'Idempotency-Key':'invite-concurrency'});
    const activeStudent=await login('student');
    const race=await Promise.all([activeStudent,oidcMember].map(who=>request('POST','/api/v1/invitations/accept',who,{token:created.body.token})));
    expect(race.map(r=>r.status).sort()).toEqual([200,410]);
    const spare=await request('POST',base+`/classes/${classId}/invitations`,teacher,{maxUses:2},{'Idempotency-Key':'invite-removed-member'});
    expect((await request('POST','/api/v1/invitations/accept',activeStudent,{token:spare.body.token,role:'administrator'})).status).toBe(400);
    expect((await request('POST','/api/v1/invitations/accept',second,{token:spare.body.token})).body.error.code).toBe('membership_removed');
    expect((await request('POST',base+`/classes/${classId}/invitations`,teacher,{role:'instructor'},{'Idempotency-Key':'teacher-elevate-invite'})).status).toBe(403);
    expect((await request('DELETE',base+`/classes/${classId}/invitations/${spare.body.id}`,teacher)).status).toBe(200);
    expect((await request('GET','/api/v1/invitations/'+spare.body.token,oidcMember)).status).toBe(410);
  });
  it('provisions a first administrator by provider subject with MFA required',async()=>{
    const result=await provisionAdministrator(testUrl.href,{name:'Provisioned school',issuer:'https://provider.example',subject:'exact-subject',displayName:'School operator'});
    const owner=new pg.Client({connectionString:testUrl.href});await owner.connect();
    try{
      const created=await owner.query('SELECT m.role,t.settings,u.issuer,u.subject FROM memberships m JOIN tenants t ON t.id=m.tenant_id JOIN users u ON u.id=m.user_id WHERE m.tenant_id=$1 AND m.user_id=$2',[result.tenantId,result.userId]);
      expect(created.rows[0]).toMatchObject({role:'administrator',settings:{requireMfa:true},issuer:'https://provider.example',subject:'exact-subject'});
      const second=await provisionAdministrator(testUrl.href,{name:'Provisioned school',tenant:result.tenantId,issuer:'https://provider.example',subject:'second-subject',displayName:'Second operator'});
      expect(second.tenantId).toBe(result.tenantId);
      expect((await owner.query('SELECT * FROM audit_events WHERE tenant_id=$1',[result.tenantId])).rowCount).toBe(2);
    }finally{await owner.end();}
  });
  it('enforces school MFA policy and expired sessions on existing identities',async()=>{
    const owner=new pg.Client({connectionString:testUrl.href});await owner.connect();
    try{
      await owner.query("UPDATE tenants SET settings=jsonb_set(settings,'{requireMfa}','true') WHERE id=$1",[DEV_TENANT]);
      expect((await request('GET',base+'/classes',teacher)).body.error.code).toBe('mfa_required');
      await owner.query("UPDATE tenants SET settings=jsonb_set(settings,'{requireMfa}','false') WHERE id=$1",[DEV_TENANT]);
      expect((await request('GET',base+'/classes',teacher)).status).toBe(200);
      await owner.query("UPDATE sessions SET created_at=now()-interval '1 hour',expires_at=now()-interval '1 second' WHERE user_id=$1",[DEV_ACCOUNTS[1].id]);
      expect((await request('GET',base+'/classes',teacher)).status).toBe(401);
    }finally{await owner.end();}
  });
});
