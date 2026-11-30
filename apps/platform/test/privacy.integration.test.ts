import {afterAll,beforeAll,describe,expect,it} from 'vitest';
import {createHash,randomUUID} from 'node:crypto';
import {mkdir,readFile,stat,utimes,writeFile} from 'node:fs/promises';
import {dirname} from 'node:path';
import pg from 'pg';
import {platformFixture,type TestLogin} from './platform-fixture.ts';
import {contentFixture} from './content-fixture.ts';
import {engineBuild,runEngine} from '../src/engine-service.ts';
import {artifactPath,readArtifact,storeArtifact} from '../src/artifacts.ts';
import {transaction,withTenant} from '../src/db.ts';
import {createRetentionWorker} from '../src/retention.ts';
import {createSession,sessionHash} from '../src/sessions.ts';
import type {ServerResponse} from 'node:http';

const studentId='20000000-0000-4000-8000-000000000003',secondId='20000000-0000-4000-8000-000000000004';
let f:Awaited<ReturnType<typeof platformFixture>>,teacher:TestLogin,student:TestLogin,second:TestLogin,admin:TestLogin,dispatcher:pg.Pool;
let classId:string,revisionId:string,assignmentId:string,workspaceId:string,submissionId:string;
const key=()=>({'Idempotency-Key':randomUUID()}),rev=(n:number)=>({'If-Match':`"${n}"`});
async function post(path:string,who:TestLogin,body:unknown){const r=await f.request('POST',f.base+path,who,body,key());expect(r.status,JSON.stringify(r.body)).toBeLessThan(300);return r.body;}
async function settings(changes:Record<string,unknown>){const current=await f.request('GET',f.base+'/settings',admin);const {revision,...body}=current.body;const r=await f.request('PUT',f.base+'/settings',admin,{...body,...changes},rev(revision));expect(r.status,JSON.stringify(r.body)).toBe(200);return r.body;}
async function exported(who:TestLogin){
  const response=await fetch(f.config.publicOrigin+'/api/v1/account/export',{headers:{Cookie:who.cookie}});expect(response.status).toBe(200);
  const text=await response.text(),lines=text.trimEnd().split('\n'),records=lines.map(line=>JSON.parse(line)),footer=records.at(-1);
  expect(footer).toMatchObject({type:'complete',records:lines.length-1});expect(footer.sha256).toBe(createHash('sha256').update(lines.slice(0,-1).join('\n')+'\n').digest('hex'));
  return {text,records};
}
async function finish(){const token=randomUUID(),job=(await dispatcher.query('SELECT * FROM claim_grading_job($1)',[token])).rows[0];expect(job).toBeTruthy();const result=await runEngine('grade',await readArtifact(f.config,job.tenant_id,job.input_digest));expect((await dispatcher.query('SELECT finish_grading_job($1,$2,$3,$4,$5,$6,false,NULL) AS ok',[job.tenant_id,job.id,job.generation,token,job.input_digest,result])).rows[0].ok).toBe(true);}

describe('account privacy and school retention',()=>{
  beforeAll(async()=>{
    f=await platformFixture();[teacher,student,second,admin]=await Promise.all([f.login('instructor'),f.login('student'),f.login('student-two'),f.login('administrator')]);
    const url=new URL(f.config.databaseUrl);url.username='netforge_dispatcher';url.password='netforge-local-dispatcher';dispatcher=new pg.Pool({connectionString:url.href});await dispatcher.query('SELECT register_grading_build($1)',[await engineBuild()]);
    classId=(await post('/classes',teacher,{name:'Privacy laboratory'})).id;for(const userId of [studentId,secondId])await post(`/classes/${classId}/roster`,teacher,{userId});
    const content=contentFixture();content.document.tasks[0]!.description='An instructor-authored task with private grading metadata.';
    const lab=await post('/labs',teacher,{title:'Privacy lab',content});const published=await f.request('POST',f.base+`/labs/${lab.id}/publish`,teacher,{}, {...key(),...rev(1)});expect(published.status).toBe(201);revisionId=published.body.id;
    assignmentId=(await post(`/classes/${classId}/assignments`,teacher,{title:'Withheld assessment',labRevisionId:revisionId,feedback:'manual'})).id;
    workspaceId=(await post(`/assignments/${assignmentId}/workspaces`,student,{})).id;
    await post(`/assignments/${assignmentId}/workspaces`,second,{});
    submissionId=(await post(`/assignments/${assignmentId}/submissions`,student,{workspaceId,workspaceRevision:1})).id;await finish();
    await post(`/workspaces/${workspaceId}/feedback`,student,{workspaceRevision:1});await finish();
    const checkpoint=await f.request('POST',f.base+`/workspaces/${workspaceId}/checkpoints`,student,{name:'Before submission'},{...key(),...rev(1)});expect(checkpoint.status).toBe(201);
    await post(`/workspaces/${workspaceId}/comments`,student,{body:'My own private annotation.'});
    await f.request('GET',f.base+`/workspaces/${workspaceId}`,student);
    await f.owner.query(`INSERT INTO learning_events(tenant_id,subject_id,class_id,assignment_id,workspace_id,lab_revision_id,source_key,kind,label,amount)
      SELECT $1,p.id,$2,$3,$4,$5,'export-fixture:'||n::text,'command','show version',0 FROM learning_subjects p CROSS JOIN generate_series(1,125) n WHERE p.tenant_id=$1 AND p.user_id=$6`,[f.tenant,classId,assignmentId,workspaceId,revisionId,studentId]);
  },90_000);
  afterAll(async()=>{await dispatcher?.end();await f?.close();});

  it('streams every page of own data with a verifiable footer and keeps withheld feedback and peer records out',async()=>{
    const data=await exported(student),submission=data.records.find(r=>r.type==='submissions').data;
    expect(submission).toMatchObject({id:submissionId,feedback_visible:false});expect(submission).not.toHaveProperty('grade');expect(submission).not.toHaveProperty('score');expect(submission).not.toHaveProperty('tasks');
    expect(data.text).not.toContain('private grading metadata');expect(data.text).not.toContain('Example student two');expect(data.text).not.toContain('csrf_hash');expect(data.text).not.toContain('private_digest');
    expect(data.records.filter(r=>r.type==='learningEvents'&&r.data.kind==='command')).toHaveLength(125);expect(data.records.filter(r=>r.type==='workspaces')).toHaveLength(1);
    expect(submission.work.topology.devices[0].config).toContain('hostname R1');
    expect(data.records.find(r=>r.type==='practiceChecks').data.feedback_visible).toBe(true);expect(data.records.find(r=>r.type==='comments').data.body).toBe('My own private annotation.');
  });
  it('preserves own export access after membership removal without restoring classroom access or leaking another school',async()=>{
    const other=randomUUID();await f.owner.query('INSERT INTO tenants(id,name) VALUES($1,$2)',[other,'Unrelated private school']);
    await f.owner.query("UPDATE memberships SET state='removed' WHERE tenant_id=$1 AND user_id=$2",[f.tenant,studentId]);
    expect((await f.request('GET',f.base+`/workspaces/${workspaceId}`,student)).status).toBe(403);
    const data=await exported(student);expect(data.records.filter(r=>r.type==='submissions')).toHaveLength(1);expect(data.text).not.toContain('Unrelated private school');expect(data.records.find(r=>r.type==='school').school.state).toBe('removed');
    await f.owner.query("UPDATE memberships SET state='active' WHERE tenant_id=$1 AND user_id=$2",[f.tenant,studentId]);
  });
  it('protects the last administrator, stale confirmation and CSRF, then erases identity and optional data while retaining assessments',async()=>{
    const last=await f.request('DELETE','/api/v1/account',admin,{confirmation:'DELETE MY ACCOUNT'},rev(1));expect(last.status).toBe(409);expect(last.body.error.code).toBe('last_administrator');
    expect((await f.request('DELETE','/api/v1/account',student,{confirmation:'DELETE MY ACCOUNT'},rev(2))).status).toBe(409);
    expect((await f.request('DELETE','/api/v1/account',student,{confirmation:'DELETE MY ACCOUNT'},{...rev(1),'X-CSRF-Token':'wrong'})).status).toBe(403);
    const info=await f.request('GET','/api/v1/account/privacy',student);expect(info.body.canDelete).toBe(true);
    const removed=await f.request('DELETE','/api/v1/account',student,{confirmation:'DELETE MY ACCOUNT'},rev(info.body.profile.revision));expect(removed.status,JSON.stringify(removed.body)).toBe(200);expect(removed.headers.getSetCookie()[0]).toContain('Max-Age=0');
    expect((await f.request('GET','/api/v1/session',student)).status).toBe(401);expect((await f.request('GET','/api/v1/account/privacy',student)).status).toBe(401);
    expect((await f.owner.query('SELECT display_name,email,issuer,state,deleted_at FROM users WHERE id=$1',[studentId])).rows[0]).toMatchObject({display_name:'Deleted account',email:null,issuer:'netforge:deleted',state:'deleted',deleted_at:expect.any(Date)});
    expect((await f.owner.query('SELECT count(*)::integer AS n FROM learning_subjects WHERE user_id=$1',[studentId])).rows[0].n).toBe(0);
    expect((await f.owner.query('SELECT count(*)::integer AS n FROM submissions WHERE id=$1',[submissionId])).rows[0].n).toBe(1);
    expect((await f.owner.query('SELECT body,deleted_at FROM workspace_comments WHERE author_id=$1',[studentId])).rows[0]).toMatchObject({body:'',deleted_at:expect.any(Date)});
    expect((await f.request('GET','/api/v1/session',second)).status).toBe(200);
    const membership=(await f.owner.query('SELECT revision FROM memberships WHERE tenant_id=$1 AND user_id=$2',[f.tenant,studentId])).rows[0];
    expect((await f.request('PUT',f.base+'/members/'+studentId,admin,{role:'student',state:'active'},rev(membership.revision))).body.error.code).toBe('account_unavailable');
  });
  it('serializes simultaneous administrator deletions so one active administrator survives',async()=>{
    const tenant=randomUUID();await f.owner.query('INSERT INTO tenants(id,name) VALUES($1,$2)',[tenant,'Deletion race school']);const people:TestLogin[]=[];
    for(let i=0;i<2;i++){
      const id=randomUUID();await f.owner.query('INSERT INTO users(id,issuer,subject,display_name) VALUES($1,$2,$3,$4)',[id,'netforge:development',id,'Race administrator']);await f.owner.query("INSERT INTO memberships(tenant_id,user_id,role) VALUES($1,$2,'administrator')",[tenant,id]);
      let cookie='';const result=await transaction(f.pool,tx=>createSession(tx,{setHeader:(_name:string,value:string)=>{cookie=value.split(';')[0]!;}} as unknown as ServerResponse,f.config,id,false));people.push({cookie,csrf:result.csrf});
    }
    const outcomes=await Promise.all(people.map(who=>f.request('DELETE','/api/v1/account',who,{confirmation:'DELETE MY ACCOUNT'},rev(1))));expect(outcomes.map(r=>r.status).sort()).toEqual([200,409]);
    expect((await f.owner.query("SELECT count(*)::integer AS n FROM memberships m JOIN users u ON u.id=m.user_id WHERE m.tenant_id=$1 AND m.state='active' AND u.state='active'",[tenant])).rows[0].n).toBe(1);
  });
  it('enforces archived-assessment age, live leases, pending jobs and an explicit school hold',async()=>{
    await expect(f.pool.query('SELECT purge_school_records(1)')).rejects.toMatchObject({code:'42501'});
    const ids:Record<string,string>={};
    for(const name of ['expired','active','leased','pending','recent']){
      const a=await post(`/classes/${classId}/assignments`,teacher,{title:name,labRevisionId:revisionId});ids[name]=(await post(`/assignments/${a.id}/workspaces`,second,{})).id;
      if(name==='pending')await post(`/assignments/${a.id}/submissions`,second,{workspaceId:ids[name],workspaceRevision:1});
      await f.owner.query("UPDATE assignments SET archived=$3,updated_at=now()-interval '40 days' WHERE tenant_id=$1 AND id=$2",[f.tenant,a.id,name!=='active']);
    }
    await f.owner.query("UPDATE classes SET updated_at=now()-interval '40 days' WHERE tenant_id=$1 AND id=$2",[f.tenant,classId]);
    await f.owner.query("UPDATE assignments SET archived=true,updated_at=now()-interval '40 days' WHERE tenant_id=$1 AND id=$2",[f.tenant,assignmentId]);
    await f.owner.query("UPDATE workspaces SET updated_at=now()-interval '40 days' WHERE tenant_id=$1 AND id=$2",[f.tenant,workspaceId]);
    await f.owner.query("UPDATE submissions SET submitted_at=now()-interval '40 days' WHERE tenant_id=$1 AND workspace_id=$2",[f.tenant,workspaceId]);
    await f.owner.query("UPDATE practice_checks SET created_at=now()-interval '40 days' WHERE tenant_id=$1 AND workspace_id=$2",[f.tenant,workspaceId]);
    await f.owner.query("UPDATE grading_jobs SET updated_at=now()-interval '40 days' WHERE tenant_id=$1 AND (submission_id=$2 OR practice_check_id IN(SELECT id FROM practice_checks WHERE tenant_id=$1 AND workspace_id=$3))",[f.tenant,submissionId,workspaceId]);
    await f.owner.query("UPDATE workspaces SET updated_at=now()-interval '40 days' WHERE tenant_id=$1 AND id=ANY($2::uuid[])",[f.tenant,Object.values(ids).filter(id=>id!==ids.recent)]);
    await f.owner.query("UPDATE workspaces SET updated_at=now()-interval '80 days' WHERE tenant_id=$1 AND id=ANY($2::uuid[])",[f.tenant,[ids.leased,ids.pending]]);
    const leased=(await f.owner.query('SELECT content_digest FROM workspaces WHERE tenant_id=$1 AND id=$2',[f.tenant,ids.leased])).rows[0];
    await f.owner.query("INSERT INTO collaboration_rooms(tenant_id,workspace_id,epoch,base_digest,runtime,document,updated_by,lease_token,lease_until) VALUES($1,$2,$3,$4,'{}',decode('','hex'),$5,$6,now()+interval '1 hour')",[f.tenant,ids.leased,randomUUID(),leased.content_digest,secondId,randomUUID()]);
    await settings({assessmentRetentionDays:30,assessmentRetentionHold:true,retentionHoldReason:'Pending course review'});
    expect((await dispatcher.query('SELECT purge_school_records(100) AS result')).rows[0].result.workspaces).toBe(0);
    await settings({assessmentRetentionHold:false,retentionHoldReason:''});
    // Earlier blocked work cannot consume the only slot. Recent comments/checkpoints protect the graded workspace.
    expect((await dispatcher.query('SELECT purge_school_records(1) AS result')).rows[0].result.workspaces).toBe(1);
    expect((await f.owner.query('SELECT * FROM submissions WHERE tenant_id=$1 AND id=$2',[f.tenant,submissionId])).rowCount).toBe(1);
    await f.owner.query("UPDATE workspace_checkpoints SET created_at=now()-interval '40 days' WHERE tenant_id=$1 AND workspace_id=$2",[f.tenant,workspaceId]);
    await f.owner.query("UPDATE workspace_comments SET updated_at=now()-interval '40 days' WHERE tenant_id=$1 AND workspace_id=$2",[f.tenant,workspaceId]);
    // A concurrent result writer is skipped immediately, without a job/workspace lock inversion.
    await f.owner.query('BEGIN');
    try{
      await f.owner.query('SELECT id FROM grading_jobs WHERE tenant_id=$1 AND submission_id=$2 FOR UPDATE',[f.tenant,submissionId]);
      expect((await dispatcher.query('SELECT purge_school_records(100) AS result')).rows[0].result.workspaces).toBe(0);
    }finally{await f.owner.query('ROLLBACK');}
    expect((await dispatcher.query('SELECT purge_school_records(100) AS result')).rows[0].result.workspaces).toBe(1);
    expect((await f.owner.query('SELECT * FROM submissions WHERE tenant_id=$1 AND id=$2',[f.tenant,submissionId])).rowCount).toBe(0);
    expect((await f.owner.query('SELECT * FROM workspace_checkpoints WHERE tenant_id=$1 AND workspace_id=$2',[f.tenant,workspaceId])).rowCount).toBe(0);
    const remaining=(await f.owner.query('SELECT id FROM workspaces WHERE tenant_id=$1 AND id=ANY($2::uuid[])',[f.tenant,Object.values(ids)])).rows.map(r=>r.id);
    expect(remaining).not.toContain(ids.expired);for(const name of ['active','leased','pending','recent'])expect(remaining).toContain(ids[name]);
  });
  it('removes expired audit records in bounded batches, exposes status and refuses unauthorized maintenance',async()=>{
    await f.owner.query("UPDATE audit_events SET created_at=now()-interval '40 days' WHERE tenant_id=$1",[f.tenant]);await settings({auditRetentionDays:30});
    const count=async()=>Number((await f.owner.query('SELECT count(*) AS n FROM audit_events WHERE tenant_id=$1',[f.tenant])).rows[0].n);
    const before=await count(),schools=Number((await f.owner.query('SELECT count(*) AS n FROM tenants')).rows[0].n);
    let removed=0;
    // A one-school batch visits the least recently checked tenant. The other schools in this fixture can be due first.
    for(let index=0;index<schools&&removed===0;index++){
      const counts=(await dispatcher.query('SELECT purge_school_records(1) AS result')).rows[0].result;
      removed=before-await count();
      expect(counts.auditEvents).toBeLessThanOrEqual(20);
      expect(removed).toBeLessThanOrEqual(counts.auditEvents);
    }
    expect(removed).toBeGreaterThan(0);
    expect((await f.request('GET',f.base+'/retention',admin)).body.status.checked_at).toBeTruthy();expect((await f.request('GET',f.base+'/retention',second)).status).toBe(403);
    await expect(f.pool.query('SELECT retire_unused_artifacts(1)')).rejects.toMatchObject({code:'42501'});
  });
  it('coordinates backup locks, preserves references and new files, and retries committed artifact tombstones',async()=>{
    const identity={userId:secondId,sessionHash:sessionHash(second.cookie.split('=')[1]!),mfa:false};
    const value={orphan:randomUUID()},digest=await withTenant(f.pool,identity,f.tenant,(tx,actor)=>storeArtifact(tx,actor,f.config,value));
    await f.owner.query("UPDATE artifacts SET created_at=now()-interval '2 days' WHERE tenant_id=$1 AND digest=$2",[f.tenant,digest]);
    const path=artifactPath(f.config.artifactRoot,f.tenant,digest),worker=createRetentionWorker(dispatcher,f.config.artifactRoot);
    try{
      await f.owner.query("BEGIN; SELECT pg_advisory_xact_lock_shared(hashtext('netforge-backup-retention'))");expect((await worker.run()).deferred).toBe(true);await f.owner.query('COMMIT');expect((await stat(path)).isFile()).toBe(true);
      expect((await dispatcher.query('SELECT retire_unused_artifacts(100) AS n')).rows[0].n).toBe(1);expect((await stat(path)).isFile()).toBe(true);
      expect((await worker.run()).filesRemoved).toBeGreaterThanOrEqual(1);await expect(readFile(path)).rejects.toMatchObject({code:'ENOENT'});
      await f.owner.query('INSERT INTO artifact_gc_queue(tenant_id,digest) VALUES($1,$2)',[f.tenant,digest]);await worker.run();expect((await f.owner.query('SELECT * FROM artifact_gc_queue WHERE tenant_id=$1 AND digest=$2',[f.tenant,digest])).rowCount).toBe(0);
      const bytes=Buffer.from('{"uncommitted":true}'),orphan=createHash('sha256').update(bytes).digest('hex'),orphanPath=artifactPath(f.config.artifactRoot,f.tenant,orphan);
      await mkdir(dirname(orphanPath),{recursive:true});await writeFile(orphanPath,bytes);await utimes(orphanPath,new Date(Date.now()-3*86400_000),new Date(Date.now()-3*86400_000));
      await worker.close();const fresh=createRetentionWorker(dispatcher,f.config.artifactRoot);try{await fresh.run();await expect(readFile(orphanPath)).rejects.toMatchObject({code:'ENOENT'});}finally{await fresh.close();}
      const reference=(await f.owner.query('SELECT private_digest FROM lab_revisions WHERE tenant_id=$1 AND id=$2',[f.tenant,revisionId])).rows[0].private_digest;expect(await readArtifact(f.config,f.tenant,reference)).toHaveProperty('document');
    }finally{await f.owner.query('ROLLBACK');await worker.close();}
  });
});
