import { afterEach,beforeEach,describe,expect,it,vi } from 'vitest';
import type { LabDocument } from '@netforge/engine';
import type { EngineApi } from '../src/bridge/protocol';

let api:EngineApi;
vi.mock('comlink',()=>({expose:(value:EngineApi)=>{api=value;},proxy:<T>(value:T)=>value,transfer:<T>(value:T)=>value}));
const document:LabDocument={format:'netforge.lab/1',meta:{name:'school-router',version:3,title:'Name a router',seed:99,instructions:'Name R1 Campus.'},
  topology:{schema:'netforge.topology/1.1',seed:99,devices:[{id:'d_1',type:'router.nf2911',name:'R1',position:{logical:[0,0]},config:'hostname R1\n'}],links:[]},
  tasks:[{id:'name',title:'Router name',description:'Name R1 Campus.',points:10,assertions:[{kind:'config',device:'R1',path:'hostname',equals:'Campus'}]}],
  faults:[{at:120e9,fault:{id:'power',kind:'power-loss',target:{device:'d_1'},hiddenFromStudent:true}}]};
describe('school lab worker preview and evidence capture',()=>{
  beforeEach(async()=>{vi.useFakeTimers({toFake:['setInterval','clearInterval','performance']});vi.resetModules();await import('../src/bridge/worker/index');await api.init({seed:1});},60_000);
  afterEach(()=>{vi.useRealTimers();});
  it('loads the authored seed, checks real commands and captures their atomic replay evidence',async()=>{
    const {faults:_,...practice}=document;
    await api.loadLabDocument(practice);await api.stepTime(90e9);expect((await api.checkLab())?.score).toBe(0);
    expect((await api.configure('d_1',['hostname Campus'])).ok).toBe(true);expect((await api.checkLab())?.score).toBe(10);
    const capture=await api.captureEvidence();expect(capture.journal.origin.seed).toBe(99);expect(capture.topology.seed).toBe(99);
    expect(capture.journal.origin.topology?.lab).toEqual({name:'school-router',version:3});
    expect(capture.journal.entries.map(e=>e.op.op)).toContain('configure');
    expect(capture.topology).toEqual(await api.exportTopology());expect(capture.at.now).toBe((await api.snapshot()).now);
  });
  it('records authored fault schedules and waits for their trigger before reporting a completed lab',async()=>{
    await api.loadLabDocument(document);await api.stepTime(90e9);await api.configure('d_1',['hostname Campus']);
    expect((await api.checkLab())?.score).toBe(0);
    const capture=await api.captureEvidence();expect(capture.journal.entries[0]?.op).toMatchObject({op:'injectFault',at:120e9,fault:document.faults![0]!.fault});
  });
  it('rejects malformed authoring data without replacing the open world',async()=>{
    await api.loadLabDocument(document);const before=await api.exportTopology();
    await expect(api.loadLabDocument({...document,tasks:[{...document.tasks[0]!,assertions:[{kind:'config',device:'Missing',path:'hostname',equals:'bad'}]}]})).rejects.toThrow();
    expect(await api.exportTopology()).toEqual(before);
  });
  it('resumes the exact saved journal and continues recording new work without changing its origin',async()=>{
    const {faults:_,...practice}=document;
    await api.loadLabDocument(practice);await api.stepTime(90e9);await api.configure('d_1',['hostname Campus']);
    const saved=await api.captureEvidence();await api.loadLabDocument(practice);await api.resumeEvidence(saved);
    const restored=await api.captureEvidence();expect(restored).toEqual(saved);
    await api.configure('d_1',['hostname CampusTwo']);const continued=await api.captureEvidence();
    expect(continued.journal.origin).toEqual(saved.journal.origin);expect(continued.journal.entries.slice(0,saved.journal.entries.length)).toEqual(saved.journal.entries);
    expect(continued.journal.entries).toHaveLength(saved.journal.entries.length+1);
    await expect(api.resumeEvidence({...saved,topology:continued.topology})).rejects.toThrow('does not match');
    expect(await api.exportTopology()).toEqual(continued.topology);
  });
});
