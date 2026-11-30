import {describe,expect,it} from 'vitest';
import {SecurityRange,parseRangeDefinition,rangeInputBudget,type RangeDefinition,type RangeDriver} from '../src/security/range.js';
import {endpointCommandDriver} from '../src/security/range-endpoints.js';
import {SecurityEndpoint} from '../src/security/endpoint.js';
import {SEC} from '../src/contracts/time.js';
import {endpointFixture} from './security.endpoint-fixture.js';
import {RANGE_EVIDENCE_CHARS} from '../src/security/range-schema.js';

const devices=['blue-station','red-station','instructor-station','server'];
function scope():RangeDefinition{return {format:'netforge.range/1',id:'contained-endpoint',scopeVersion:1,title:'A contained endpoint exercise',purpose:'Inspect and contain the authored endpoint fixture while preserving its business service.',learnerActor:'learner-blue',duration:60*SEC,maxActions:20,maxConcurrent:4,
  actors:[{id:'learner-blue',role:'blue',devices:['blue-station']},{id:'learner-red',role:'red',devices:['red-station']},{id:'teacher',role:'instructor',devices:['instructor-station']}],
  targets:[{device:'server',label:'Business service fixture',actions:['endpoint-command'],principals:{'learner-blue':'root','learner-red':'alice',teacher:'root'}}]};}
function range(definition=scope()){
  const endpoint=new SecurityEndpoint(endpointFixture()),runtime=new SecurityRange(definition,devices,[endpointCommandDriver(new Map([['server',endpoint]]))]);
  return {endpoint,runtime,start:(command:string,delay=0)=>runtime.start('learner-blue','endpoint-command','blue-station','server',{command,delay})};
}
describe('P4 scoped range controller',()=>{
  it('requires explicit current-scope acceptance and refuses foreign sources, targets and unavailable actions',()=>{
    const {runtime,start,endpoint}=range();expect(start('quarantine /bin/bad').ok).toBe(false);expect(runtime.acceptScope('learner-blue',0,true).ok).toBe(false);expect(runtime.acceptScope('learner-blue',1,false).ok).toBe(false);
    expect(runtime.acceptScope('learner-blue',1,true).ok).toBe(true);
    expect(runtime.start('learner-blue','endpoint-command','red-station','server',{command:'quarantine /bin/bad'}).ok).toBe(false);
    expect(runtime.start('learner-blue','endpoint-command','blue-station','outside',{command:'quarantine /bin/bad'}).ok).toBe(false);
    expect(runtime.start('learner-blue','invented-exploit','blue-station','server',{}).ok).toBe(false);
    expect(endpoint.snapshot().fixture.files.find(f=>f.path==='/bin/bad')!.quarantined).toBe(false);expect(runtime.view('learner-blue').actions).toEqual([]);
  });
  it('checks assigned roles and endpoint identity, and preserves legitimate services while containing the fixture',()=>{
    const {runtime,start,endpoint}=range();runtime.acceptScope('learner-blue',1,true);runtime.acceptScope('learner-red',1,true);
    expect(runtime.start('learner-red','endpoint-command','red-station','server',{command:'quarantine /bin/bad'}).ok).toBe(false);
    expect(start('quarantine /bin/bad').ok).toBe(true);expect(runtime.view('learner-blue').actions[0]!.status).toBe('succeeded');
    expect(endpoint.snapshot().fixture.files.find(f=>f.path==='/bin/bad')!.quarantined).toBe(true);expect(endpoint.snapshot().processes.some(p=>p.service==='web'&&p.state==='running')).toBe(true);
    expect(runtime.view('learner-red').actions).toEqual([]);expect(runtime.view('learner-red').evidence).toEqual([]);expect(runtime.view('teacher').actions).toHaveLength(1);
  });
  it('does not leak command output to the opposing role or allow the opposing actor to cancel work',()=>{
    const {runtime,start}=range();runtime.acceptScope('learner-blue',1,true);const job=start('cat /docs/secret.txt',5*SEC);expect(job.ok).toBe(true);if(!job.ok)return;
    expect(runtime.cancel('learner-red',job.value).ok).toBe(false);runtime.advance(5*SEC);expect(runtime.view('learner-blue').evidence[0]!.message).toBe('Fixture classified record');expect(runtime.view('learner-red').evidence).toEqual([]);
  });
  it('orders delayed work deterministically, never executes a cancelled action and preserves bounded time',()=>{
    const a=range(),b=range();for(const item of [a,b]){item.runtime.acceptScope('learner-blue',1,true);item.start('echo first > /docs/timeline.txt',5*SEC);item.start('cat /docs/timeline.txt',5*SEC);const cancel=item.start('quarantine /bin/bad',10*SEC);if(cancel.ok)item.runtime.cancel('learner-blue',cancel.value);}
    a.runtime.advance(30*SEC);b.runtime.advance(7*SEC);b.runtime.advance(30*SEC);expect(a.runtime.view('teacher')).toEqual(b.runtime.view('teacher'));expect(a.endpoint.checkpoint()).toEqual(b.endpoint.checkpoint());
    expect(a.runtime.view('teacher').evidence[1]!.message).toBe('first\n');expect(a.endpoint.snapshot().fixture.files.find(f=>f.path==='/bin/bad')!.quarantined).toBe(false);expect(a.runtime.nextWakeAt()).toBeUndefined();expect(()=>a.runtime.advance(1)).toThrow('backwards');
  });
  it('cancels all pending effects on instructor freeze and range disposal',()=>{
    const {runtime,start,endpoint}=range();runtime.acceptScope('learner-blue',1,true);start('quarantine /bin/bad',5*SEC);expect(runtime.setPaused('learner-blue',true).ok).toBe(false);expect(runtime.setPaused('teacher',true).ok).toBe(true);
    runtime.advance(10*SEC);expect(start('quarantine /bin/bad').ok).toBe(false);expect(endpoint.snapshot().fixture.files.find(f=>f.path==='/bin/bad')!.quarantined).toBe(false);
    runtime.setPaused('teacher',false);start('quarantine /bin/bad',5*SEC);runtime.dispose();runtime.advance(30*SEC);expect(endpoint.snapshot().fixture.files.find(f=>f.path==='/bin/bad')!.quarantined).toBe(false);
  });
  it('times out work beyond the range deadline without running its delayed effects',()=>{
    const {runtime,start,endpoint}=range({...scope(),duration:5*SEC});runtime.acceptScope('learner-blue',1,true);expect(start('quarantine /bin/bad',10*SEC).ok).toBe(true);expect(runtime.nextWakeAt()).toBe(5*SEC);
    runtime.advance(20*SEC);expect(runtime.view('teacher').actions[0]!.status).toBe('timed-out');expect(endpoint.snapshot().fixture.files.find(f=>f.path==='/bin/bad')!.quarantined).toBe(false);expect(start('hostname').ok).toBe(false);
  });
  it('enforces total and concurrent budgets and validates input before consuming an action',()=>{
    const {runtime,start}=range({...scope(),maxActions:2,maxConcurrent:1});runtime.acceptScope('learner-blue',1,true);
    expect(start('x'.repeat(4097)).ok).toBe(false);expect(runtime.view('teacher').actions).toEqual([]);const first=start('hostname',5*SEC);expect(first.ok).toBe(true);expect(start('hostname').ok).toBe(false);
    runtime.advance(5*SEC);expect(start('hostname').ok).toBe(true);expect(start('hostname').ok).toBe(false);expect(runtime.view('teacher').actions).toHaveLength(2);
  });
  it('contains an incorrect driver that schedules zero-time loops and closes its resources',()=>{
    let closed=0;const broken:RangeDriver={family:'endpoint-command',roles:['blue'],validate:v=>v,start:c=>({nextAt:c.now}),step:()=>{throw new Error('Must never run');},close:()=>{closed++;}};
    const runtime=new SecurityRange(scope(),devices,[broken]);runtime.acceptScope('learner-blue',1,true);runtime.start('learner-blue','endpoint-command','blue-station','server',{});
    expect(closed).toBe(1);expect(runtime.view('teacher').actions[0]!.status).toBe('failed');expect(runtime.nextWakeAt()).toBeUndefined();
  });
  it('does not give a purple exercise role instructor-only capabilities',()=>{
    const restricted:RangeDriver={family:'endpoint-command',roles:['instructor'],validate:v=>v,start:()=>({finished:{success:true,reason:'Done'}}),step:()=>({}),close:()=>{}};
    const spec=scope();spec.actors=[...spec.actors,{id:'purple',role:'purple',devices:['blue-station']}];const runtime=new SecurityRange(spec,devices,[restricted]);runtime.acceptScope('purple',1,true);
    expect(runtime.start('purple','endpoint-command','blue-station','server',{}).ok).toBe(false);runtime.acceptScope('teacher',1,true);expect(runtime.start('teacher','endpoint-command','instructor-station','server',{}).ok).toBe(true);
  });
  it('rejects unavailable driver claims, unknown device references, cycles and getter-backed input',()=>{
    expect(()=>parseRangeDefinition(scope(),devices,[])).toThrow('unavailable');expect(()=>parseRangeDefinition(scope(),['server'],['endpoint-command'])).toThrow('source');
    const cycle:Record<string,unknown>={};cycle.self=cycle;expect(()=>rangeInputBudget(cycle)).toThrow('cycles');let read=false;const getter={get secret(){read=true;return 'value';}};expect(()=>rangeInputBudget(getter)).toThrow('accessors');expect(read).toBe(false);
    const original=scope(),{runtime}=range(original);original.targets[0]!.label='mutated';expect(runtime.view('teacher').targets[0]!.label).toBe('Business service fixture');
  });
  it('bounds retained evidence by characters and preserves explicit truncation on checkpoint restoration',()=>{
    const driver:RangeDriver={family:'endpoint-command',roles:['blue'],validate:v=>v,start:()=>({finished:{success:true,reason:'Observed'},evidence:[{device:'server',kind:'fixture',message:'x'.repeat(4000),visibility:'public'}]}),step:()=>({}),close:()=>{}};
    const runtime=new SecurityRange({...scope(),maxActions:500},devices,[driver]);runtime.acceptScope('learner-blue',1,true);
    for(let i=0;i<400;i++)expect(runtime.start('learner-blue','endpoint-command','blue-station','server',{}).ok).toBe(true);
    const state=runtime.checkpoint();expect(state.droppedEvidence).toBeGreaterThan(0);expect(state.evidence.reduce((sum,item)=>sum+JSON.stringify(item).length,0)).toBeLessThanOrEqual(RANGE_EVIDENCE_CHARS);
    expect(SecurityRange.fromCheckpoint(state,devices,[driver]).view('teacher')).toEqual(runtime.view('teacher'));
  });
});
