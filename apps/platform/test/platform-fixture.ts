import { randomUUID } from 'node:crypto';
import { mkdtemp,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join,resolve } from 'node:path';
import type { AddressInfo } from 'node:net';
import pg from 'pg';
import { readConfig } from '../src/config.ts';
import { createPool } from '../src/db.ts';
import { migrate } from '../src/migrate.ts';
import { createPlatformServer } from '../src/server.ts';
import { DEV_ACCOUNTS,DEV_TENANT } from '../src/seed.ts';

export type TestLogin={cookie:string;csrf:string};
export async function platformFixture(){
  const database=`netforge_test_${randomUUID().replaceAll('-','')}`;
  const source=new URL(process.env.NETFORGE_TEST_MIGRATION_URL??'postgres://netforge_migrator:netforge-local-migrator@localhost:54329/netforge');
  const admin=new pg.Client({connectionString:source.href});await admin.connect();await admin.query(`CREATE DATABASE "${database}"`);
  const target=new URL(source);target.pathname='/'+database;
  await migrate(target.href,'netforge-local-app');
  const owner=new pg.Client({connectionString:target.href});await owner.connect();
  await owner.query('INSERT INTO tenants(id,name) VALUES($1,$2)',[DEV_TENANT,'Content test school']);
  for(const account of DEV_ACCOUNTS){
    await owner.query('INSERT INTO users(id,issuer,subject,display_name) VALUES($1,$2,$3,$4)',[account.id,'netforge:development',account.subject,account.name]);
    await owner.query('INSERT INTO memberships(tenant_id,user_id,role) VALUES($1,$2,$3)',[DEV_TENANT,account.id,account.role]);
  }
  const app=new URL(target);app.username='netforge_app';app.password='netforge-local-app';
  const artifactRoot=await mkdtemp(join(tmpdir(),'netforge-content-test-'));
  const config=readConfig({NETFORGE_DATABASE_URL:app.href,NETFORGE_ARTIFACT_ROOT:artifactRoot});
  const pool=createPool(app.href),server=createPlatformServer(config,pool);
  await new Promise<void>(done=>server.listen(0,'127.0.0.1',done));
  const origin=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;config.publicOrigin=origin;
  async function request(method:string,path:string,who?:TestLogin,body?:unknown,headers:Record<string,string>={}){
    const r=await fetch(origin+path,{method,headers:{Origin:origin,...(who?{Cookie:who.cookie,'X-CSRF-Token':who.csrf}:{}),...(body===undefined?{}:{'Content-Type':'application/json'}),...headers},...(body===undefined?{}:{body:JSON.stringify(body)})});
    return {status:r.status,body:await r.json() as any,headers:r.headers};
  }
  async function login(account:string):Promise<TestLogin>{const r=await request('POST','/api/v1/session/development',undefined,{account});if(r.status!==200)throw new Error('Test login failed');return {cookie:r.headers.getSetCookie()[0]!.split(';')[0]!,csrf:r.body.csrf};}
  async function close(){
    await new Promise<void>(done=>server.close(()=>done()));await pool.end();await owner.end();
    if(!/^netforge_test_[0-9a-f]{32}$/.test(database))throw new Error('Invalid owned test database');
    await admin.query(`DROP DATABASE "${database}" WITH (FORCE)`);await admin.end();
    if(!resolve(artifactRoot).startsWith(resolve(tmpdir())+'\\netforge-content-test-')&&!resolve(artifactRoot).startsWith(resolve(tmpdir())+'/netforge-content-test-'))throw new Error('Invalid owned test artifact directory');
    await rm(artifactRoot,{recursive:true});
  }
  return {request,login,close,owner,pool,config,base:`/api/v1/schools/${DEV_TENANT}`,tenant:DEV_TENANT};
}
