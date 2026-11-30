import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import pg from 'pg';
import { WebSocket } from 'ws';
import { afterAll,beforeAll,describe,it,expect } from 'vitest';
import { platformFixture,type TestLogin } from './platform-fixture.ts';
import { contentFixture } from './content-fixture.ts';
import { createCollaborationServer } from '../src/collaboration-server.ts';
import { engineBuild } from '../src/engine-service.ts';
import { DEV_ACCOUNTS } from '../src/seed.ts';
import { decodeRoom,encodeRoom,type RoomEvent } from '../../web/src/classroom/room-protocol.ts';

describe('classroom broadcasts, spotlight and durable acknowledgements',()=>{
  let f:Awaited<ReturnType<typeof platformFixture>>,service:ReturnType<typeof createCollaborationServer>,queue:pg.Pool,grader:pg.Pool;
  let teacher:TestLogin,student:TestLogin,second:TestLogin,assignment:any,first:any,other:any,classId:string,stepId:string;
  const key=()=>({'Idempotency-Key':randomUUID()}),rev=(n:number)=>({'If-Match':`"${n}"`}),path=()=>f.base+`/assignments/${assignment.id}/classroom-actions`;
  async function start(){service=createCollaborationServer(f.config,f.pool,8,queue);await new Promise<void>(done=>service.server.listen(0,'127.0.0.1',done));}
  async function delivered(id:string,status='complete'){
    let targets:any[]=[];await expect.poll(async()=>{const page=await f.request('GET',path()+'?limit=100',teacher);expect(page.status).toBe(200);targets=page.body.items.find((a:any)=>a.id===id)?.targets??[];return targets.length>0&&targets.every(t=>t.status===status);},{timeout:20_000,interval:300}).toBe(true);return targets;
  }
  beforeAll(async()=>{
    f=await platformFixture();teacher=await f.login('instructor');student=await f.login('student');second=await f.login('student-two');
    const url=new URL(f.config.databaseUrl);url.username='netforge_collaboration';url.password='netforge-local-collaboration';queue=new pg.Pool({connectionString:url.href});url.username='netforge_dispatcher';url.password='netforge-local-dispatcher';grader=new pg.Pool({connectionString:url.href});await grader.query('SELECT register_grading_build($1)',[await engineBuild()]);
    classId=(await f.request('POST',f.base+'/classes',teacher,{name:'Instructor direction'},key())).body.id;
    for(const subject of ['student','student-two'])expect((await f.request('POST',f.base+`/classes/${classId}/roster`,teacher,{userId:DEV_ACCOUNTS.find(a=>a.subject===subject)!.id},key())).status).toBe(201);
    const lab=await f.request('POST',f.base+'/labs',teacher,{title:'Class control',content:contentFixture()},key()),published=await f.request('POST',f.base+`/labs/${lab.body.id}/publish`,teacher,{}, {...key(),...rev(1)});expect(published.status).toBe(201);
    assignment=(await f.request('POST',f.base+`/classes/${classId}/assignments`,teacher,{title:'Class control',labRevisionId:published.body.id},key())).body;
    first=(await f.request('POST',f.base+`/assignments/${assignment.id}/workspaces`,student,{},key())).body;other=(await f.request('POST',f.base+`/assignments/${assignment.id}/workspaces`,second,{},key())).body;
    await start();
  },60_000);
  afterAll(async()=>{if(service)await service.close();if(queue)await queue.end();if(grader)await grader.end();if(f)await f.close();});
  it('restricts the queue account and instructors, freezes all targets atomically, and advances offline rooms once',async()=>{
    await expect(queue.query('SELECT * FROM users')).rejects.toMatchObject({code:'42501'});await expect(f.pool.query('SELECT * FROM claim_classroom_action()')).rejects.toMatchObject({code:'42501'});
    expect((await f.request('POST',path(),student,{kind:'step',seconds:1,reason:'Not instructor'},key())).status).toBe(403);
    const frozen=await f.request('POST',path(),teacher,{kind:'freeze',frozen:true,reason:'Discuss the task'},key());expect(frozen.status,JSON.stringify(frozen.body)).toBe(202);expect(frozen.body.targets).toBe(2);await delivered(frozen.body.id);
    expect((await f.request('GET',f.base+'/workspaces/'+first.id,student)).body.frozen).toBe(true);expect((await f.request('GET',f.base+'/workspaces/'+other.id,second)).body.frozen).toBe(true);
    expect((await f.request('POST',path(),teacher,{kind:'freeze',frozen:false,reason:'Continue'},key())).status).toBe(202);
    const headers=key(),body={kind:'step',seconds:90,reason:'Complete the device boot sequence'},step=await f.request('POST',path(),teacher,body,headers);expect(step.status).toBe(202);stepId=step.body.id;expect((await f.request('POST',path(),teacher,body,headers)).body.id).toBe(stepId);await delivered(stepId);
    const rows=(await f.owner.query("SELECT runtime#>>'{evidence,at,now}' AS now FROM collaboration_rooms WHERE tenant_id=$1",[f.tenant])).rows;expect(rows).toHaveLength(2);expect(rows.every(r=>Number(r.now)===90e9)).toBe(true);
    expect((await f.request('GET',path(),student)).status).toBe(403);
  });
  it('preserves selected message recipients and broadcasts topology with an automatic private checkpoint',async()=>{
    const sent=await f.request('POST',path(),teacher,{kind:'message',targets:[first.id],reason:'Instructions',text:'<img src=x> Review the router identity.'},key());expect(sent.status).toBe(202);await delivered(sent.body.id);
    expect((await f.request('GET',f.base+`/assignments/${assignment.id}/announcements`,student)).body.items[0].text).toContain('<img');expect((await f.request('GET',f.base+`/assignments/${assignment.id}/announcements`,second)).body.items).toEqual([]);
    const sentTopology=await f.request('POST',path(),teacher,{kind:'topology',targets:[first.id],reason:'Compare the reference network',topology:contentFixture().solution},key());expect(sentTopology.status).toBe(202);await delivered(sentTopology.body.id);
    first=(await f.request('GET',f.base+'/workspaces/'+first.id,student)).body;expect(first.shared_runtime).toBe(true);
    const checkpoints=await f.request('GET',f.base+`/workspaces/${first.id}/checkpoints`,student);expect(checkpoints.body.items[0].name).toBe('Before instructor topology');
    const row=(await f.owner.query('SELECT runtime FROM collaboration_rooms WHERE tenant_id=$1 AND workspace_id=$2',[f.tenant,first.id])).rows[0];expect(row.runtime.authorizedOrigin).toBeDefined();
    const bypass=await f.request('PUT',f.base+'/workspaces/'+first.id,student,{topology:contentFixture().solution},rev(first.revision));expect(bypass.status).toBe(409);expect(bypass.body.error.code).toBe('shared_execution_required');
    const fault=await f.request('POST',path(),teacher,{kind:'fault',targets:[first.id],reason:'Recovery exercise',delay:60,fault:{id:'class-private-fault',kind:'power-loss',target:{device:'d_1'},hiddenFromStudent:true}},key());expect(fault.status,JSON.stringify(fault.body)).toBe(202);await delivered(fault.body.id);
    expect(JSON.stringify((await f.request('GET',f.base+'/workspaces/'+first.id,student)).body)).not.toContain('class-private-fault');
  });
  it('recovers a lost acknowledgement after later room epochs without replaying the original step',async()=>{
    const target=(await f.owner.query('SELECT id FROM classroom_action_targets WHERE tenant_id=$1 AND action_id=$2 AND workspace_id=$3',[f.tenant,stepId,first.id])).rows[0];
    const before=(await f.owner.query('SELECT sequence,runtime FROM collaboration_rooms WHERE tenant_id=$1 AND workspace_id=$2',[f.tenant,first.id])).rows[0];
    await f.owner.query("UPDATE classroom_action_targets SET status='leased',attempts=1,lease_token=gen_random_uuid(),lease_until=now()-interval '1 second',next_attempt_at=now(),result=NULL WHERE tenant_id=$1 AND id=$2",[f.tenant,target.id]);
    const results=await delivered(stepId);expect(results.find(t=>t.workspaceId===first.id).result.recovered).toBe(true);
    const after=(await f.owner.query('SELECT sequence,runtime FROM collaboration_rooms WHERE tenant_id=$1 AND workspace_id=$2',[f.tenant,first.id])).rows[0];expect(after).toEqual(before);
  });
  it('reports a missing fault target as refused rather than claiming delivery',async()=>{
    const action=await f.request('POST',path(),teacher,{kind:'fault',targets:[first.id],reason:'Validate the selected device',delay:1,fault:{id:'missing-target',kind:'power-loss',target:{device:'missing-device'},hiddenFromStudent:true}},key());expect(action.status,JSON.stringify(action.body)).toBe(202);
    const targets=await delivered(action.body.id,'failed');expect(targets[0].result.code).toBe('simulation_refused');expect(targets[0].result.message).toMatch(/does not exist/);
    expect((await f.owner.query('SELECT 1 FROM classroom_action_receipts r JOIN classroom_action_targets t ON t.tenant_id=r.tenant_id AND t.id=r.id WHERE t.action_id=$1',[action.body.id])).rowCount).toBe(0);
  });
  it('grants spotlight viewers live observation only and revokes them when the spotlight ends',async()=>{
    const route=f.base+`/classes/${classId}/spotlight`,spotlight=await f.request('PUT',route,teacher,{workspaceId:first.id,reason:'Review together',minutes:10},key());expect(spotlight.status,JSON.stringify(spotlight.body)).toBe(200);
    expect((await f.request('GET',route,second)).body.spotlight.workspace_id).toBe(first.id);expect((await f.request('GET',f.base+'/workspaces/'+first.id,second)).status).toBe(404);
    const ws=new WebSocket(`ws://127.0.0.1:${(service.server.address() as AddressInfo).port}/collaboration/v1/schools/${f.tenant}/workspaces/${first.id}`,'netforge.room.v1',{headers:{Origin:f.config.publicOrigin,Host:new URL(f.config.publicOrigin).host,Cookie:second.cookie}});ws.on('error',()=>{});
    const hello=await new Promise<Extract<RoomEvent,{type:'hello'}>>(resolve=>ws.on('message',data=>{const message=decodeRoom(data.toString()) as RoomEvent;if(message.type==='hello')resolve(message);}));expect(hello.state.policy.canEdit).toBe(false);
    const id=randomUUID(),refused=new Promise<Extract<RoomEvent,{type:'response'}>>(resolve=>ws.on('message',data=>{const message=decodeRoom(data.toString()) as RoomEvent;if(message.type==='response'&&message.id===id)resolve(message);}));ws.send(encodeRoom({kind:'call',id,epoch:hello.state.epoch,method:'configure',args:['d_1',['hostname Denied']]}));expect((await refused).ok).toBe(false);
    const closed=new Promise<number>(resolve=>ws.once('close',resolve));expect((await f.request('PUT',route,teacher,{workspaceId:null,reason:'Continue individually'},key())).status).toBe(200);expect(await closed).toBe(1008);
  });
  it('refuses queued actions after instructor session revocation',async()=>{
    await service.close();const queued=await f.request('POST',path(),teacher,{kind:'step',targets:[other.id],reason:'Expired instructor',seconds:1},key());expect(queued.status).toBe(202);
    expect((await f.request('POST','/api/v1/session/logout',teacher,{})).status).toBe(200);teacher=await f.login('instructor');await start();const result=await delivered(queued.body.id,'failed');expect(result[0].result.code).toBe('membership_required');
  });
});
