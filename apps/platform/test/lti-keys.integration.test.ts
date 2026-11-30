import { afterAll,beforeAll,describe,expect,it } from 'vitest';
import { createLocalJWKSet,decodeProtectedHeader,jwtVerify } from 'jose';
import pg from 'pg';
import { platformFixture } from './platform-fixture.ts';
import { transaction } from '../src/db.ts';
import { publicKeys,retireSigningKey,signMessage,stageSigningKey } from '../src/lti/keys.ts';

describe('LTI signing key lifecycle',()=>{
  let f:Awaited<ReturnType<typeof platformFixture>>,owner:pg.Pool,oldKid:string,replacement:string,oldToken:string;
  beforeAll(async()=>{f=await platformFixture();const connection=new URL(process.env.NETFORGE_TEST_MIGRATION_URL??'postgres://netforge_migrator:netforge-local-migrator@localhost:54329/netforge');connection.pathname=new URL(f.config.databaseUrl).pathname;owner=new pg.Pool({connectionString:connection.href});oldKid=(await publicKeys(f.pool)).keys[0]!.kid!;oldToken=await transaction(f.pool,tx=>signMessage(tx,{sub:'client'},'client','https://school.example'));},60_000);
  afterAll(async()=>{await owner?.end();if(f)await f.close();});
  const sign=()=>transaction(f.pool,tx=>signMessage(tx,{sub:'client'},'client','https://school.example'));
  it('publishes a staged replacement before signing with it, and rejects overlapping rotations',async()=>{
    await expect(stageSigningKey(f.pool,0)).rejects.toThrow('Activation delay');
    replacement=(await stageSigningKey(f.pool)).kid;expect(replacement).not.toBe(oldKid);
    expect((await publicKeys(f.pool)).keys.map(key=>key.kid)).toEqual(expect.arrayContaining([oldKid,replacement]));
    expect(decodeProtectedHeader(await sign()).kid).toBe(oldKid);await expect(stageSigningKey(f.pool)).rejects.toThrow('already awaiting');
    await expect(retireSigningKey(owner,replacement)).rejects.toThrow('Only an older');
  });
  it('uses the activated key while existing messages remain verifiable and prevents early retirement',async()=>{
    await f.owner.query("UPDATE lti_signing_keys SET signing_from=now()-interval '2 hours' WHERE kid=$1",[oldKid]);
    await f.owner.query("UPDATE lti_signing_keys SET signing_from=now()-interval '1 second' WHERE kid=$1",[replacement]);
    const token=await sign();expect(decodeProtectedHeader(token).kid).toBe(replacement);
    const keys=createLocalJWKSet(await publicKeys(f.pool));expect((await jwtVerify(oldToken,keys)).payload.sub).toBe('client');expect((await jwtVerify(token,keys)).payload.sub).toBe('client');
    await expect(retireSigningKey(owner,oldKid)).rejects.toThrow('ten minutes');
  });
  it('requires deployment owner privileges to retire only older keys after the overlap period',async()=>{
    await f.owner.query("UPDATE lti_signing_keys SET signing_from=now()-interval '11 minutes' WHERE kid=$1",[replacement]);
    await expect(retireSigningKey(f.pool,oldKid)).rejects.toThrow('permission denied');
    await expect(retireSigningKey(owner,replacement)).rejects.toThrow('Only an older');
    expect(await retireSigningKey(owner,oldKid)).toEqual({retired:oldKid});expect((await publicKeys(f.pool)).keys.map(key=>key.kid)).toEqual([replacement]);
    const token=await sign();expect((await jwtVerify(token,createLocalJWKSet(await publicKeys(f.pool)))).payload.sub).toBe('client');
  });
});
