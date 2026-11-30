import { afterEach,describe,expect,it } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import * as Y from 'yjs';
import { ClassroomRuntime } from '../src/collaboration/runtime.ts';
import { SharedDocument } from '../src/collaboration/shared-document.ts';
import { contentFixture } from './content-fixture.ts';
import {securityContentFixture} from './security-content-fixture.ts';
import type { PrivateRuntime } from '../src/workspace-runtime.ts';
import { runEngine } from '../src/engine-service.ts';
import type { Topology } from '../../../packages/engine/src/contracts/topology.ts';

describe('bounded shared engine and collaborative document',()=>{
  it('loads the school collaboration entry using the native Node runtime used by Compose', async () => {
    const entry = new URL('../src/collaboration-server.ts', import.meta.url).href;
    await promisify(execFile)(process.execPath, ['--experimental-strip-types', '--input-type=module', '--eval', 'await import(' + JSON.stringify(entry) + ')']);
  });
  const runtimes:ClassroomRuntime[]=[];
  afterEach(()=>{for(const runtime of runtimes.splice(0))runtime.close();});
  const runtime=()=>{const value=new ClassroomRuntime();runtimes.push(value);return value;};
  it('continues assigned endpoint commands and delayed work exactly once after a shared worker restart',async()=>{
    const first=runtime(),content=securityContentFixture();await first.value('initialize',content.document);
    expect(await first.value('endpointDesktop','endpoint')).toMatchObject({principal:'alice',users:[{id:'alice'}]});
    await expect(first.value('endpointDesktop','endpoint','root')).rejects.toThrow(/assigned/);
    await expect(first.value('securityCommand',{kind:'range.accept',actor:'teacher',version:1,confirmation:true})).rejects.toThrow(/assigned/);
    await first.value('securityCommand',{kind:'range.accept',actor:'blue',version:1,confirmation:true});
    const pending=await first.value<any>('securityCommand',{kind:'range.start',actor:'blue',family:'endpoint-command',source:'endpoint',target:'endpoint',input:{command:'echo continued > /docs/continued.txt',delay:5e9}});
    expect(pending.ok).toBe(true);await first.value('stepTime',2e9);
    const state=await first.value<PrivateRuntime>('checkpoint'),second=runtime();await second.value('initialize',content.document,state);await second.value('stepTime',4e9);
    const view=await second.value<any>('endpointDesktop','endpoint');expect(view.range.view.actions).toHaveLength(1);expect(view.range.view.actions[0].status).toBe('succeeded');expect(view.range.view.evidence.filter((item:any)=>item.action===pending.action)).toHaveLength(1);
    expect(await second.value('securityCommand',{kind:'range.start',actor:'blue',family:'endpoint-command',source:'endpoint',target:'endpoint',input:{command:'cat /docs/continued.txt'}})).toMatchObject({ok:true,output:'continued\n'});
    const restored=await second.value<PrivateRuntime>('checkpoint');expect(restored.evidence.journal.entries.filter(entry=>entry.op.op==='securityCommand')).toHaveLength(3);
  });
  it('runs the real simulator, preserves evidence across restart, and grades the private replay',async()=>{
    const one=runtime(),content=contentFixture();await one.value('initialize',content.document);
    const snapshot=await one.value<any>('stepTime',90e9);expect(snapshot.now).toBe(90e9);
    await one.value('configure','d_1',['hostname Campus']);
    const state=await one.value<PrivateRuntime>('checkpoint');expect(state.evidence.journal.entries.some(e=>e.op.op==='configure')).toBe(true);
    const two=runtime();await two.value('initialize',content.document,state);
    expect(await two.value('evaluate')).toMatchObject({score:10,total:10});
    const grade=await runEngine<any>('grade',{content,topology:state.evidence.topology,evidence:state.evidence,instructorFaults:state.instructorFaults});
    expect(grade).toMatchObject({score:10,total:10});
  });
  it('allows layout and author notes, refuses config injection, foreign notes and oversized updates',()=>{
    const shared=new SharedDocument(),topology=contentFixture().document.topology as unknown as Topology;shared.load(undefined,topology);
    function edit(action:(doc:Y.Doc)=>void){const doc=new Y.Doc();Y.applyUpdate(doc,shared.encode());const vector=Y.encodeStateVector(doc);action(doc);const delta=Y.encodeStateAsUpdate(doc,vector);doc.destroy();return delta;}
    const update=edit(doc=>{doc.getMap('layout').set('d_1',{x:120,y:35});doc.getMap('notes').set('note1',{text:'Explain this path',x:10,y:15,owner:'forged',color:'blue'});});
    expect(shared.prepare(update,topology).devices).toEqual(['d_1']);expect(shared.commit('student',false)).toEqual([{device:'d_1',x:120,y:35}]);expect(shared.doc.getMap<any>('notes').get('note1').owner).toBe('student');
    const foreign=edit(doc=>doc.getMap('notes').delete('note1'));shared.prepare(foreign,topology);expect(()=>shared.commit('another',false)).toThrow(/author/);
    const attack=edit(doc=>doc.getMap('topology').set('value',{...topology,devices:[]}));expect(()=>shared.prepare(attack,topology)).toThrow(/configuration/);
    const unknown=edit(doc=>doc.getMap('secret').set('value',1));expect(()=>shared.prepare(unknown,topology)).toThrow(/Unknown/);
    expect(()=>shared.prepare(new Uint8Array(65537),topology)).toThrow(/large/);shared.destroy();
  });
  it('validates instructor faults against the current network and preserves approved replay',async()=>{
    const instance=runtime(),content=contentFixture(),replacement={...content.document.topology,devices:[{...content.document.topology.devices[0]!,id:'new-router'}]};
    await instance.value('initialize',content.document,undefined,{topology:replacement});
    await expect(instance.value('fault',1e9,{id:'absent',kind:'power-loss',target:{device:'d_1'}})).rejects.toThrow(/does not exist/);
    await expect(instance.value('fault',1e9,{id:'invalid',kind:'unrecognized',target:{device:'new-router'}})).rejects.toThrow();
    await instance.value('fault',1e9,{id:'new-device-fault',kind:'power-loss',target:{device:'new-router'},hiddenFromStudent:true});
    const saved=await instance.value<PrivateRuntime>('checkpoint');expect(saved.instructorFaults).toHaveLength(1);
    const restored=runtime();await restored.value('initialize',content.document,saved);await restored.value('stepTime',2e9);
    expect((await restored.value<any>('snapshot')).devices[0].power).toBe(false);
  });
});
