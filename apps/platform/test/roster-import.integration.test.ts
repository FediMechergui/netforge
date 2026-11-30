import { randomUUID } from 'node:crypto';
import { afterAll,beforeAll,describe,expect,it } from 'vitest';
import { platformFixture,type TestLogin } from './platform-fixture.ts';
import { csvCell,parseCsv } from '../src/csv.ts';

describe('reviewed CSV roster reconciliation',()=>{
  let f:Awaited<ReturnType<typeof platformFixture>>,teacher:TestLogin,student:TestLogin,admin:TestLogin,classId:string;
  const teacherId='20000000-0000-4000-8000-000000000002',studentId='20000000-0000-4000-8000-000000000003',otherId='20000000-0000-4000-8000-000000000004',adminId='20000000-0000-4000-8000-000000000001';
  const header='user_id,external_id,role,display_name\r\n',key=()=>({'Idempotency-Key':randomUUID()});
  const csv=(rows:string[][])=>header+rows.map(row=>row.map(csvCell).join(',')).join('\r\n');
  const path=(tail:string)=>f.base+`/classes/${classId}/roster-${tail}`;
  const preview=(value:string,who=teacher)=>f.request('POST',path('preview'),who,{csv:value});
  const apply=(id:string,removeMissing=false,who=teacher,headers=key())=>f.request('POST',path('apply'),who,{previewId:id,removeMissing},headers);
  const count=async()=>Number((await f.owner.query('SELECT count(*) FROM enrollments WHERE class_id=$1',[classId])).rows[0].count);
  beforeAll(async()=>{
    f=await platformFixture();teacher=await f.login('instructor');student=await f.login('student');admin=await f.login('administrator');
    classId=(await f.request('POST',f.base+'/classes',teacher,{name:'CSV classroom'},key())).body.id;
  },60_000);
  afterAll(async()=>{if(f)await f.close();});
  it('enforces class authority and RLS and never provisions an unknown or foreign school account',async()=>{
    expect((await preview(header,student)).status).toBe(404);expect((await f.request('GET',path('export'),student)).status).toBe(404);
    expect((await f.pool.query('SELECT * FROM roster_import_previews')).rows).toEqual([]);
    const result=await preview(csv([[randomUUID(),'school-foreign','student','Untrusted name']]));expect(result.status).toBe(200);expect(result.body.blocked).toBe(true);
    expect((await apply(result.body.id)).status).toBe(409);expect(await count()).toBe(1);
    expect((await f.request('POST',`/api/v1/schools/${randomUUID()}/classes/${classId}/roster-preview`,teacher,{csv:header})).status).toBe(403);
  });
  it('previews without changing enrollment and applies a durable external ID exactly once',async()=>{
    const result=await preview(csv([[studentId,'=ledger-42','student','Spoofed name']]));expect(result.body).toMatchObject({blocked:false,changes:expect.arrayContaining([expect.objectContaining({userId:studentId,action:'add',name:'Example student'})])});expect(await count()).toBe(1);
    const idempotency=key(),results=await Promise.all([apply(result.body.id,false,teacher,idempotency),apply(result.body.id,false,teacher,idempotency)]);
    expect(results.map(result=>result.status)).toEqual([200,200]);expect(results[0]!.body).toEqual({saved:1,removed:0});expect(await count()).toBe(2);
    expect((await f.owner.query('SELECT revision,external_id FROM enrollments WHERE class_id=$1 AND user_id=$2',[classId,studentId])).rows[0]).toEqual({revision:1,external_id:'=ledger-42'});
    expect((await apply(result.body.id)).status).toBe(410);
  });
  it('exports formula-safe UTF-8 records and round-trips names and external IDs without remapping',async()=>{
    await f.owner.query('UPDATE users SET display_name=$2 WHERE id=$1',[studentId,'=HYPERLINK("https://invalid")']);
    const result=await f.request('GET',path('export'),teacher);expect(result.status).toBe(200);expect(result.body.csv.charCodeAt(0)).toBe(0xfeff);
    const row=parseCsv(result.body.csv).find(row=>row[0]===studentId)!;expect(row[1]).toBe("'=ledger-42");expect(row[3]).toBe("'=HYPERLINK(\"https://invalid\")");
    const reviewed=await preview(result.body.csv);expect(reviewed.body.blocked).toBe(false);expect(reviewed.body.changes.every((change:{action:string})=>change.action==='keep')).toBe(true);
    expect((await apply(reviewed.body.id)).body).toEqual({saved:0,removed:0});
  });
  it('requires explicit missing-member removal and preserves owner, LMS enrollments and school membership',async()=>{
    for(const userId of [otherId,adminId])expect((await f.request('POST',f.base+`/classes/${classId}/roster`,teacher,{userId},key())).status).toBe(201);
    await f.owner.query('UPDATE enrollments SET external_id=$3 WHERE class_id=$1 AND user_id=$2',[classId,adminId,'lti:test:administrator']);
    const text=csv([[studentId,'','student','Reference only']]),first=await preview(text);expect(first.body.changes.filter((change:{action:string})=>change.action==='preserve')).toHaveLength(2);
    expect((await apply(first.body.id)).body).toEqual({saved:0,removed:0});
    const second=await preview(text);expect((await apply(second.body.id,true)).body).toEqual({saved:0,removed:1});
    expect((await f.owner.query('SELECT state FROM memberships WHERE tenant_id=$1 AND user_id=$2',[f.tenant,otherId])).rows[0].state).toBe('active');
    expect((await f.owner.query("SELECT count(*) FROM enrollments WHERE class_id=$1 AND user_id=ANY($2::uuid[]) AND state='active'",[classId,[teacherId,adminId]])).rows[0].count).toBe('2');
  });
  it('refuses student promotion, owner demotion, identity swaps and copied LMS identifiers',async()=>{
    for(const row of [[studentId,'','instructor','Promotion'],[teacherId,'','student','Demotion'],[studentId,'new-external','student','Identity swap'],[otherId,'lti:forged:person','student','Forged mapping']]){
      const result=await preview(csv([row]));expect(result.body.blocked).toBe(true);expect((await apply(result.body.id)).status).toBe(409);
    }
    expect((await preview(csv([[studentId,'duplicate','student',''],[otherId,'duplicate','student','']]))).status).toBe(400);
    expect((await preview('"user_id,external_id,role,display_name"\n')).status).toBe(400);
  });
  it('binds previews to their creator and refuses expired, changed and archived classes',async()=>{
    const text=csv([[otherId,'campus-24','student','Restored']]),owned=await preview(text,admin);expect((await apply(owned.body.id)).status).toBe(404);
    const stale=await preview(text);await f.owner.query('UPDATE memberships SET revision=revision+1 WHERE tenant_id=$1 AND user_id=$2',[f.tenant,otherId]);expect((await apply(stale.body.id)).status).toBe(409);
    const expired=await preview(text);await f.owner.query("UPDATE roster_import_previews SET expires_at=now()-interval '1 second' WHERE id=$1",[expired.body.id]);expect((await apply(expired.body.id)).status).toBe(410);
    const ready=await preview(text);await f.owner.query('UPDATE classes SET archived=true WHERE id=$1',[classId]);expect((await apply(ready.body.id)).status).toBe(409);expect((await preview(text)).status).toBe(409);
    await f.owner.query('UPDATE classes SET archived=false WHERE id=$1',[classId]);
    const restored=await preview(text);expect((await apply(restored.body.id)).body).toEqual({saved:1,removed:0});
    expect((await f.owner.query('SELECT state,external_id FROM enrollments WHERE class_id=$1 AND user_id=$2',[classId,otherId])).rows[0]).toEqual({state:'active',external_id:'campus-24'});
  });
});
