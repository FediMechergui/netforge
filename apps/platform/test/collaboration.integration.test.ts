import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import pg from 'pg';
import * as Y from 'yjs';
import { WebSocket } from 'ws';
import { afterAll,beforeAll,describe,expect,it } from 'vitest';
import { platformFixture,type TestLogin } from './platform-fixture.ts';
import { securityContentFixture as contentFixture } from './security-content-fixture.ts';
import { createCollaborationServer } from '../src/collaboration-server.ts';
import { engineBuild,runEngine } from '../src/engine-service.ts';
import { DEV_ACCOUNTS } from '../src/seed.ts';
import { decodeRoom,encodeRoom,type RoomEvent } from '../../web/src/classroom/room-protocol.ts';
import { gradingWorkspace } from '../src/workspace-runtime.ts';

describe('shared classroom authorization, replay and recovery',()=>{
  let f:Awaited<ReturnType<typeof platformFixture>>,service:ReturnType<typeof createCollaborationServer>,dispatcher:pg.Pool;
  let teacher:TestLogin,student:TestLogin,second:TestLogin,workspace:any,assignment:any,one:Connection,two:Connection,mentor:Connection,cli:string;
  const key=()=>({'Idempotency-Key':randomUUID()}),rev=(n:number)=>({'If-Match':`"${n}"`});
  const secondId=DEV_ACCOUNTS.find(a=>a.subject==='student-two')!.id,studentId=DEV_ACCOUNTS.find(a=>a.subject==='student')!.id;
  const connections:Connection[]=[];
  function socket(who?:TestLogin,origin=f.config.publicOrigin){return new WebSocket(`ws://127.0.0.1:${(service.server.address() as AddressInfo).port}/collaboration/v1/schools/${f.tenant}/workspaces/${workspace.id}`,'netforge.room.v1',{headers:{Origin:origin,Host:new URL(f.config.publicOrigin).host,...(who?{Cookie:who.cookie}:{})}});}
  class Connection {
    events:RoomEvent[]=[];state!:Extract<RoomEvent,{type:'hello'}>;socket:WebSocket;
    private listeners=new Set<(event:RoomEvent)=>void>();
    constructor(who:TestLogin){this.socket=socket(who);this.socket.on('error',()=>{});this.socket.on('message',data=>{const event=decodeRoom(data.toString()) as RoomEvent;this.events.push(event);if(this.events.length>200)this.events.shift();for(const listener of this.listeners)listener(event);});connections.push(this);}
    next<T extends RoomEvent>(predicate:(event:RoomEvent)=>boolean):Promise<T>{return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{this.listeners.delete(listener);reject(new Error('Timed out waiting for classroom event. Last: '+JSON.stringify(this.events.slice(-3)).slice(0,1500)));},15000);const listener=(event:RoomEvent)=>{if(predicate(event)){clearTimeout(timer);this.listeners.delete(listener);resolve(event as T);}};this.listeners.add(listener);});}
    async ready(){this.state=await this.next<Extract<RoomEvent,{type:'hello'}>>(e=>e.type==='hello');return this;}
    async call(method:string,args:unknown[]=[],id=randomUUID()){const response=this.next<Extract<RoomEvent,{type:'response'}>>(e=>e.type==='response'&&e.id===id);this.socket.send(encodeRoom({kind:'call',id,epoch:this.state.state.epoch,method,args}));return response;}
    async edit(action:(doc:Y.Doc)=>void){const latest=[...this.events].reverse().find(e=>e.type==='document') as Extract<RoomEvent,{type:'document'}>|undefined;const doc=new Y.Doc();Y.applyUpdate(doc,latest?.document??this.state.document);const vector=Y.encodeStateVector(doc);action(doc);const id=randomUUID(),response=this.next<Extract<RoomEvent,{type:'response'}>>(e=>e.type==='response'&&e.id===id);this.socket.send(encodeRoom({kind:'edit',id,epoch:this.state.state.epoch,update:Y.encodeStateAsUpdate(doc,vector)}));doc.destroy();return response;}
  }
  async function refresh(){workspace=(await f.request('GET',f.base+'/workspaces/'+workspace.id,student)).body;}
  beforeAll(async()=>{
    f=await platformFixture();teacher=await f.login('instructor');student=await f.login('student');second=await f.login('student-two');
    const url=new URL(f.config.databaseUrl);url.username='netforge_dispatcher';url.password='netforge-local-dispatcher';dispatcher=new pg.Pool({connectionString:url.href});await dispatcher.query('SELECT register_grading_build($1)',[await engineBuild()]);
    const classroom=await f.request('POST',f.base+'/classes',teacher,{name:'Live classroom'},key());
    for(const userId of [studentId,secondId])expect((await f.request('POST',f.base+`/classes/${classroom.body.id}/roster`,teacher,{userId},key())).status).toBe(201);
    const lab=await f.request('POST',f.base+'/labs',teacher,{title:'Shared router',content:contentFixture()},key());
    const published=await f.request('POST',f.base+`/labs/${lab.body.id}/publish`,teacher,{}, {...key(),...rev(1)});expect(published.status,JSON.stringify(published.body)).toBe(201);
    const created=await f.request('POST',f.base+`/classes/${classroom.body.id}/assignments`,teacher,{title:'Shared assignment',labRevisionId:published.body.id},key());expect(created.status).toBe(201);assignment=created.body;
    workspace=(await f.request('POST',f.base+`/assignments/${assignment.id}/workspaces`,student,{},key())).body;
    service=createCollaborationServer(f.config,f.pool);await new Promise<void>(done=>service.server.listen(0,'127.0.0.1',done));
  },60_000);
  afterAll(async()=>{for(const c of connections)c.socket.terminate();if(service)await service.close();if(dispatcher)await dispatcher.end();if(f)await f.close();});
  it('refuses cross-origin, unauthenticated and unassigned peers at the handshake',async()=>{
    async function refused(who?:TestLogin,origin?:string){const ws=socket(who,origin);return new Promise<number>((resolve,reject)=>{ws.on('unexpected-response',(_request,response)=>{response.resume();resolve(response.statusCode!);ws.terminate();});ws.on('open',()=>{ws.close();reject(new Error('Unexpected accepted connection'));});ws.on('error',()=>{});});}
    expect(await refused(student,'https://another-school.invalid')).toBe(403);expect(await refused()).toBe(401);expect(await refused(second)).toBe(404);
    expect((await f.request('PUT',f.base+`/workspaces/${workspace.id}/team`,teacher,{members:[{userId:secondId,role:'editor'}]},rev(workspace.revision))).status).toBe(200);await refresh();
    one=await new Connection(student).ready();two=await new Connection(second).ready();mentor=await new Connection(teacher).ready();
  });
  it('serializes mutations, refuses device conflicts without stopping the room, and isolates console sessions',async()=>{
    expect((await one.call('stepTime',[90e9])).ok).toBe(true);
    const opened=await one.call('cliOpen',['d_1','console']);expect(opened.ok,opened.message).toBe(true);cli=(opened.result as {id:string}).id;
    expect((await two.call('configure',['d_1',['hostname Stolen']])).code).toBe('device_leased');
    expect((await two.call('cliExec',[cli,'show running-config'])).code).toBe('session_owner');
    expect((await two.call('snapshot')).result).toMatchObject({sessions:[]});
    expect((await one.call('snapshot')).ok).toBe(true);
    const id=randomUUID(),first=await one.call('configure',['d_1',['hostname Campus']],id);expect(first.ok).toBe(true);
    expect(await one.call('configure',['d_1',['hostname Campus']],id)).toEqual(first);
    expect((await one.call('configure',['d_1',['hostname Other']],id)).code).toBe('command_conflict');
    await expect.poll(()=>one.events.some(e=>e.type==='feedback'&&e.grade?.score===10),{timeout:5000}).toBe(true);
    expect((await two.call('traceQuery',[{from:0,limit:4096}])).result).toMatchObject({events:expect.not.arrayContaining([expect.objectContaining({event:expect.objectContaining({session:cli})})])});
  });
  it('accepts author notes, rejects foreign-note edits, and blocks HTTP overwrite of active simulation',async()=>{
    const delivered=two.next(e=>{if(e.type!=='document')return false;const doc=new Y.Doc();Y.applyUpdate(doc,e.document);const found=doc.getMap('notes').has('note1');doc.destroy();return found;});
    expect((await one.edit(doc=>doc.getMap('notes').set('note1',{text:'<img src=x> shared note',x:25,y:40,owner:'forged',color:'blue'}))).ok).toBe(true);
    await delivered;
    expect((await two.edit(doc=>doc.getMap('notes').delete('note1'))).code).toBe('note_owner');
    expect((await one.call('snapshot')).ok).toBe(true);
    const overwrite=await f.request('PUT',f.base+'/workspaces/'+workspace.id,student,{topology:contentFixture().solution},rev(workspace.revision));expect(overwrite.body.error.code).toBe('shared_workspace_active');
    const checkpoint=await f.request('POST',f.base+`/workspaces/${workspace.id}/checkpoints`,student,{name:'Needs save'}, {...key(),...rev(workspace.revision)});expect(checkpoint.body.error.code).toBe('save_shared_workspace');
  });
  it('lets instructors take control and assign devices; learners cannot inject faults',async()=>{
    expect((await one.call('takeover',[{enabled:true,reason:'Unauthorized'}])).code).toBe('instructor_required');
    expect((await mentor.call('takeover',[{enabled:true,reason:'Demonstrate the command'}])).ok).toBe(true);
    expect((await one.call('configure',['d_1',['hostname Denied']])).code).toBe('instructor_control');
    expect((await mentor.call('configure',['d_1',['hostname Campus']])).ok).toBe(true);
    expect((await mentor.call('takeover',[{enabled:false,reason:'Continue'}])).ok).toBe(true);
    expect((await mentor.call('assignDevices',[{d_1:studentId}])).ok).toBe(true);
    expect((await two.call('configure',['d_1',['hostname Denied']])).code).toBe('device_assigned');
    expect((await one.call('fault',[{reason:'No',fault:{id:'unapproved',kind:'power-loss',target:{device:'d_1'}}}])).code).toBe('instructor_required');
    expect((await one.call('snapshot')).ok).toBe(true);
  });
  it('keeps scheduled faults private and carries authorized faults into reproducible grading',async()=>{
    expect((await mentor.call('fault',[{delay:1000e9,reason:'Practice recovery',fault:{id:'instructor-private-fault',kind:'power-loss',target:{device:'d_1'},hiddenFromStudent:true}}])).ok).toBe(true);
    expect((await one.call('save',[{}])).ok).toBe(true);await refresh();
    expect(workspace.shared_runtime).toBe(true);expect(workspace.content.evidence).toBeUndefined();expect(JSON.stringify(workspace)).not.toContain('instructor-private-fault');expect(workspace.runtime_digest).toBeUndefined();expect(workspace.assignment.can_manage).toBe(false);
    const row=(await f.owner.query('SELECT content_digest,runtime_digest FROM workspaces WHERE id=$1',[workspace.id])).rows[0],work=await gradingWorkspace(f.config,f.tenant,row.content_digest,row.runtime_digest);
    expect(await runEngine('grade',{content:contentFixture(),...work})).toMatchObject({score:10,total:10});
    await expect(runEngine('grade',{content:contentFixture(),...work,instructorFaults:[]})).rejects.toThrow(/unscheduled faults/);
    expect((await f.request('PUT',f.base+'/workspaces/'+workspace.id,student,{topology:contentFixture().solution,instructorFaults:[{index:0,entry:{}}]},rev(workspace.revision))).status).toBe(400);
    const checkpoint=await f.request('POST',f.base+`/workspaces/${workspace.id}/checkpoints`,student,{name:'Shared checkpoint'}, {...key(),...rev(workspace.revision)});expect(checkpoint.status,JSON.stringify(checkpoint.body)).toBe(201);expect(JSON.stringify(checkpoint.body)).not.toContain('instructor-private-fault');
    expect((await f.request('POST',f.base+`/assignments/${assignment.id}/submissions`,student,{workspaceId:workspace.id,workspaceRevision:workspace.revision},key())).status).toBe(201);
  });
  it('binds shared endpoint actions to the published identity and device lease',async()=>{
    expect((await one.call('endpointDesktop',['endpoint'])).result).toMatchObject({principal:'alice',users:[{id:'alice'}]});
    expect((await one.call('endpointDesktop',['endpoint','root'])).ok).toBe(false);
    expect((await one.call('securityCommand',[{kind:'range.accept',actor:'teacher',version:1,confirmation:true}])).code).toBe('range_identity');
    expect((await one.call('securityCommand',[{kind:'range.pause',actor:'blue',paused:true}])).code).toBe('range_identity');
    expect((await one.call('addDevice',[{type:'pc.nfpc',endpoint:{format:'netforge.endpoint/1'}}])).code).toBe('range_identity');
    expect((await one.call('securityCommand',[{kind:'range.accept',actor:'blue',version:1,confirmation:true}])).ok).toBe(true);
    const command={kind:'range.start',actor:'blue',source:'endpoint',target:'endpoint',family:'endpoint-command',input:{command:'echo shared > /docs/shared.txt'}};
    expect((await one.call('securityCommand',[command])).result).toMatchObject({ok:true});
    expect((await two.call('securityCommand',[command])).code).toBe('device_leased');
    expect((await one.call('securityCommand',[{...command,input:{command:'cat /docs/shared.txt'}}])).result).toMatchObject({ok:true,output:'shared\n'});
    const pending=await one.call('securityCommand',[{...command,input:{command:'echo delayed > /docs/delayed.txt',delay:60e9}}]);
    const action=(pending.result as {action:number}).action;
    expect((await two.call('securityCommand',[{kind:'range.cancel',actor:'blue',action}])).code).toBe('device_leased');
    expect((await one.call('securityCommand',[{kind:'range.cancel',actor:'blue',action}])).result).toMatchObject({ok:true});
    await refresh();
  });
  it('applies freeze to pending mutations and revokes active sockets after team removal',async()=>{
    const freeze=await f.request('PUT',f.base+`/workspaces/${workspace.id}/freeze`,teacher,{frozen:true,reason:'Review'},rev(workspace.revision));expect(freeze.status).toBe(200);workspace=freeze.body;
    expect((await one.call('configure',['d_1',['hostname Denied']])).code).toBe('workspace_frozen');expect((await one.call('snapshot')).ok).toBe(true);
    const thaw=await f.request('PUT',f.base+`/workspaces/${workspace.id}/freeze`,teacher,{frozen:false,reason:'Continue'},rev(workspace.revision));expect(thaw.status).toBe(200);workspace=thaw.body;
    const closed=new Promise<number>(resolve=>two.socket.once('close',resolve));expect((await f.request('PUT',f.base+`/workspaces/${workspace.id}/team`,teacher,{members:[]},rev(workspace.revision))).status).toBe(200);
    expect(await closed).toBe(1008);expect((await one.call('snapshot')).ok).toBe(true);
  });
  it('restores the durable journal after service loss without inheriting another console',async()=>{
    await service.close();service=createCollaborationServer(f.config,f.pool);await new Promise<void>(done=>service.server.listen(0,'127.0.0.1',done));
    const retry=await new Connection(student).ready();expect(retry.state.batch.snapshot?.sessions).toEqual([]);expect(retry.state.batch.timelineHead?.t).toBe(90e9);
    expect((await retry.call('checkLab')).result).toMatchObject({score:10,total:10});
    expect((await retry.call('cliExec',[cli,'show running-config'])).code).toBe('session_owner');
    expect((await retry.call('save',[{}])).ok).toBe(true);
  });
  it('restores a checkpoint over unsaved edits even when its saved digest is unchanged, including notes',async()=>{
    const peer=await new Connection(student).ready();await refresh();
    const checkpoint=await f.request('POST',f.base+`/workspaces/${workspace.id}/checkpoints`,student,{name:'Keep this room'}, {...key(),...rev(workspace.revision)});expect(checkpoint.status).toBe(201);
    expect((await peer.call('configure',['d_1',['hostname Unwanted']])).ok).toBe(true);
    expect((await peer.edit(doc=>doc.getMap('notes').delete('note1'))).ok).toBe(true);
    const closed=new Promise(resolve=>peer.socket.once('close',resolve));
    const restored=await f.request('POST',f.base+`/checkpoints/${checkpoint.body.id}/restore`,student,{}, {...key(),...rev(workspace.revision)});expect(restored.status,JSON.stringify(restored.body)).toBe(200);await closed;
    await expect.poll(async()=>Number((await f.owner.query('SELECT count(*) FROM collaboration_rooms WHERE workspace_id=$1 AND lease_until>now()',[workspace.id])).rows[0].count)).toBe(0);
    const reopened=await new Connection(student).ready();expect((await reopened.call('checkLab')).result).toMatchObject({score:10,total:10});
    const doc=new Y.Doc();Y.applyUpdate(doc,reopened.state.document);expect(doc.getMap<any>('notes').get('note1')?.text).toContain('shared note');doc.destroy();
  });
});
