import {describe,expect,it} from 'vitest';
import {createSimulation} from '../src/sim/simulation.js';
import {createReplay} from '../src/sim/replay.js';
import {parseTopology} from '../src/io/schema.js';
import {readNetforge,writeNetforge,topologyFromJson,topologyToJson} from '../src/io/netforge-file.js';
import {SecurityWorld} from '../src/security/world.js';
import {MAX_SECURITY_ENDPOINTS} from '../src/security/topology.js';
import {schemaIdFor,TOPOLOGY_SCHEMA_ID_1_5,type Topology} from '../src/contracts/topology.js';
import type {RangeDefinition} from '../src/contracts/security-range.js';
import type {EndpointCheckpoint} from '../src/contracts/security.js';
import {SEC} from '../src/contracts/time.js';
import {endpointFixture} from './security.endpoint-fixture.js';

function topology(ranged=false):Topology{
  const definition:RangeDefinition={format:'netforge.range/1',id:'endpoint-lab',scopeVersion:1,title:'Endpoint investigation',purpose:'Inspect the contained fixture.',learnerActor:'blue',duration:60*SEC,maxActions:20,maxConcurrent:4,
    actors:[{id:'blue',role:'blue',devices:['station']},{id:'teacher',role:'instructor',devices:['station']}],
    targets:[{device:'server',label:'Service endpoint',actions:['endpoint-command'],principals:{blue:'root',teacher:'root'}}]};
  return {schema:TOPOLOGY_SCHEMA_ID_1_5,seed:12,devices:[{id:'station',type:'pc.nfpc',name:'STATION',position:{logical:[0,0]}},{id:'server',type:'server.nfserver',name:'SERVER',position:{logical:[100,0]},endpoint:endpointFixture()}],links:[],security:ranged?{at:0,range:definition}:{at:0}};
}
function load(ranged=false){const sim=createSimulation({seed:12});sim.loadTopology(topology(ranged));return sim;}
function start(sim:ReturnType<typeof load>,command:string,delay=0){return sim.securityCommand({kind:'range.start',actor:'blue',family:'endpoint-command',source:'station',target:'server',input:{command,delay}});}

describe('P4 security state in the simulation world',()=>{
  it('runs finite endpoint jobs on scheduler events and resumes their absolute clock from a checkpoint',()=>{
    const original=load();original.runUntil(7*SEC);const saved=original.exportTopology();
    expect(saved.schema).toBe(TOPOLOGY_SCHEMA_ID_1_5);expect(saved.security?.at).toBe(7*SEC);expect((saved.devices[1]!.endpoint as EndpointCheckpoint).pendingJobs[0]!.nextAt).toBe(10*SEC);
    const reopened=createSimulation({seed:12});reopened.loadTopology(saved);expect(reopened.now).toBe(7*SEC);
    expect(reopened.endpointState('server')).toEqual(original.endpointState('server'));
    original.runUntil(20*SEC);reopened.runUntil(20*SEC);expect(reopened.endpointState('server')).toEqual(original.endpointState('server'));
    expect(reopened.endpointState('server')!.events.filter(e=>e.action==='job.run').map(e=>e.at)).toEqual([5*SEC,10*SEC,15*SEC]);
  });
  it('restores delayed range commands once, without replaying completed effects or leaking the assigned identity',()=>{
    const original=load(true);expect(start(original,'hostname').ok).toBe(false);original.securityCommand({kind:'range.accept',actor:'blue',version:1,confirmation:true});
    expect(original.securityCommand({kind:'endpoint-command',device:'server',principal:'root',command:'hostname'}).ok).toBe(false);
    start(original,'echo retained > /docs/proof.txt');start(original,'cat /docs/proof.txt',10*SEC);original.runUntil(3*SEC);
    const saved=original.exportTopology(),reopened=createSimulation({seed:12});reopened.loadTopology(saved);
    expect(reopened.rangeState('teacher')).toEqual(original.rangeState('teacher'));expect(reopened.endpointState('server')).toEqual(original.endpointState('server'));
    original.runUntil(12*SEC);reopened.runUntil(12*SEC);expect(reopened.rangeState('teacher')).toEqual(original.rangeState('teacher'));expect(reopened.endpointState('server')).toEqual(original.endpointState('server'));
    expect(reopened.rangeState('teacher')!.actions.map(a=>a.status)).toEqual(['succeeded','succeeded']);expect(reopened.rangeState('teacher')!.evidence).toHaveLength(2);
  });
  it('records learner security actions in the ordinary replay journal with identical endpoint and range state',()=>{
    const sim=load(true);sim.securityCommand({kind:'range.accept',actor:'blue',version:1,confirmation:true});start(sim,'echo replayed > /docs/proof.txt',9*SEC);sim.runUntil(6*SEC);start(sim,'quarantine /bin/bad');sim.runUntil(12*SEC);
    const replay=createReplay(sim.journal());expect(replay.advance(sim.position()).reached).toBe(true);
    expect(replay.sim.endpointState('server')).toEqual(sim.endpointState('server'));expect(replay.sim.rangeState('teacher')).toEqual(sim.rangeState('teacher'));
  });
  it('cancels owned jobs and delayed actions when a target or source loses power',()=>{
    for(const device of ['server','station']){
      const sim=load(true);sim.securityCommand({kind:'range.accept',actor:'blue',version:1,confirmation:true});start(sim,'quarantine /bin/bad',10*SEC);sim.runUntil(3*SEC);sim.setPower(device,false);sim.runUntil(20*SEC);
      expect(sim.rangeState('teacher')!.actions[0]!.status).toBe('cancelled');expect(sim.endpointState('server')!.fixture.files.find(f=>f.path==='/bin/bad')!.quarantined).toBe(false);
      if(device==='server'){expect(sim.endpointState('server')!.pendingJobs).toEqual([]);expect(sim.endpointState('server')!.processes.every(p=>p.state!=='running')).toBe(true);}
    }
  });
  it('connects shell shutdown and physical restoration without resurrecting cancelled jobs',()=>{
    const sim=load();sim.runUntil(3*SEC);expect(sim.securityCommand({kind:'endpoint-command',device:'server',principal:'root',command:'shutdown'}).ok).toBe(true);
    expect(sim.device('server')!.power).toBe(false);sim.setPower('server',true);sim.runUntil(20*SEC);
    expect(sim.endpointState('server')!.events.filter(e=>e.action==='job.run')).toEqual([]);expect(sim.endpointState('server')!.processes.some(p=>p.service==='web'&&p.state==='running')).toBe(true);
  });
  it('starts newly added fixtures at the existing simulation clock and rejects unsupported devices atomically',()=>{
    const sim=createSimulation({seed:12});sim.runUntil(30*SEC);sim.addDevice({id:'late',type:'pc.nfpc',endpoint:endpointFixture()});
    expect(sim.endpointState('late')!.at).toBe(30*SEC);expect(sim.endpointState('late')!.pendingJobs[0]!.nextAt).toBe(35*SEC);
    expect(()=>sim.addDevice({id:'router',type:'router.nf2911',endpoint:endpointFixture()})).toThrow('host capability');expect(sim.device('router')).toBeUndefined();
    const restored=createSimulation({seed:12});restored.loadTopology(sim.exportTopology());expect(restored.endpointState('late')).toEqual(sim.endpointState('late'));
  });
  it('keeps a permission-checked working directory across separately journaled shell requests',()=>{
    const sim=load(),changed=sim.securityCommand({kind:'endpoint-command',device:'server',principal:'alice',command:'cd /docs'});expect(changed.cwd).toBe('/docs');
    expect(sim.securityCommand({kind:'endpoint-command',device:'server',principal:'alice',command:'cat notes.txt',cwd:changed.cwd}).output).toBe('Original learner notes.');
    expect(sim.securityCommand({kind:'endpoint-command',device:'server',principal:'alice',command:'pwd',cwd:'/missing'}).ok).toBe(false);
    const ranged=load(true);ranged.securityCommand({kind:'range.accept',actor:'blue',version:1,confirmation:true});const moved=start(ranged,'cd /docs');expect(moved.cwd).toBe('/docs');
    ranged.securityCommand({kind:'range.start',actor:'blue',family:'endpoint-command',source:'station',target:'server',input:{command:'cat notes.txt',cwd:moved.cwd}});expect(ranged.rangeState('blue')!.evidence.at(-1)!.message).toBe('Original learner notes.');
    const replay=createReplay(ranged.journal());replay.advance(ranged.position());expect(replay.sim.endpointState('server')).toEqual(ranged.endpointState('server'));
  });
  it('rejects mismatched clocks, malformed driver state and unknown principals before replacing the live world',()=>{
    const sim=load(true);sim.securityCommand({kind:'range.accept',actor:'blue',version:1,confirmation:true});start(sim,'hostname',10*SEC);sim.runUntil(3*SEC);
    const good=sim.exportTopology(),before=sim.position(),trace=sim.traceQuery({from:0,limit:10000}).next;
    const badClock=structuredClone(good);badClock.security!.at++;expect(()=>sim.loadTopology(badClock)).toThrow('clock');
    const badDriver=structuredClone(good);if(badDriver.security!.range?.format==='netforge.range-state/1')badDriver.security!.range.pending[0]!.state={command:'hostname',delay:1};expect(()=>sim.loadTopology(badDriver)).toThrow('checkpoint');
    const badPrincipal=topology(true),definition=badPrincipal.security!.range;if(definition?.format==='netforge.range/1')definition.targets=[{...definition.targets[0]!,principals:{blue:'invented'}}];expect(()=>sim.loadTopology(badPrincipal)).toThrow('principal');
    expect(sim.position()).toEqual(before);expect(sim.traceQuery({from:0,limit:10000}).next).toBe(trace);expect(sim.exportTopology()).toEqual(good);
  });
  it('keeps scope references valid by rejecting removal and cancels pending work on reset',()=>{
    const sim=load(true);expect(()=>sim.removeDevice('server')).toThrow('range scope');expect(sim.device('server')).toBeDefined();
    sim.securityCommand({kind:'range.accept',actor:'blue',version:1,confirmation:true});start(sim,'quarantine /bin/bad',10*SEC);sim.loadTopology(topology(true));sim.runUntil(20*SEC);
    expect(sim.rangeState('teacher')!.actions).toEqual([]);expect(sim.endpointState('server')!.fixture.files.find(f=>f.path==='/bin/bad')!.quarantined).toBe(false);
  });
  it('preserves older field sets and writes schema 1.5 only when security content has meaning',()=>{
    for(const schema of ['netforge.topology/1.1','netforge.topology/1.2','netforge.topology/1.3','netforge.topology/1.4'] as const){
      const old=parseTopology({...topology(),schema});expect(old.security).toBeUndefined();expect(old.devices[1]!.endpoint).toBeUndefined();expect(schemaIdFor(old)).toBe('netforge.topology/1.1');
      const sim=createSimulation({seed:12});sim.loadTopology(old);expect(sim.now).toBe(0);expect(sim.exportTopology().security).toBeUndefined();expect(sim.exportTopology().schema).toBe('netforge.topology/1.1');
    }
  });
  it('round-trips the real JSON and .netforge formats including pending actions and saved fault metadata',()=>{
    const sim=load(true);sim.securityCommand({kind:'range.accept',actor:'blue',version:1,confirmation:true});start(sim,'echo later > /docs/proof.txt',10*SEC);sim.runUntil(3*SEC);
    const saved=sim.exportTopology();saved.lab={name:'security-fixture',version:1,pendingFaults:[{at:20*SEC,fault:{id:'power-test',kind:'power-loss',target:{device:'station'}}}]};
    const json=topologyToJson(saved);expect(topologyToJson(topologyFromJson(json))).toBe(json);expect(topologyFromJson(json).lab).toEqual(saved.lab);
    const archive=writeNetforge({manifest:{format:1,app:'netforge-test',created:'2026-11-26T00:00:00Z',modified:'2026-11-26T00:00:00Z'},topology:saved,configs:{}}),project=readNetforge(archive);
    expect(topologyToJson(project.topology)).toBe(json);
    const reopened=createSimulation({seed:12});reopened.loadTopology(project.topology);expect(reopened.now).toBe(3*SEC);expect(reopened.rangeState('teacher')).toEqual(sim.rangeState('teacher'));
    sim.runUntil(12*SEC);reopened.runUntil(12*SEC);expect(reopened.endpointState('server')).toEqual(sim.endpointState('server'));
  });
  it('rejects oversized endpoint inventories before evaluating their contents',()=>{
    const value=topology(),device=value.devices[1]!;value.devices=Array.from({length:MAX_SECURITY_ENDPOINTS+1},(_,i)=>({...device,id:'endpoint-'+i}));
    let visited=false;Object.defineProperty(device.endpoint!,'users',{get(){visited=true;throw new Error('Must not be read');},enumerable:true});
    expect(()=>parseTopology(value)).toThrow('at most');expect(visited).toBe(false);
  });
  it('enforces the shared storage budget during edits as well as file import',()=>{
    const fixture=endpointFixture(),template=fixture.files.find(f=>f.path==='/docs/notes.txt')!;
    fixture.files=[...fixture.files,...Array.from({length:26},(_,i)=>({...template,path:'/docs/data-'+i,content:'x'.repeat(60000)}))];
    const world=new SecurityWorld();for(let i=0;i<5;i++)world.attach('endpoint-'+i,world.prepare(fixture,true));
    expect(()=>world.prepare(fixture,true)).toThrow('shared endpoint storage');
    let refused=false;for(let i=0;i<30;i++){
      const endpoint=world.endpoints.get('endpoint-'+i%5)!,before=endpoint.snapshot().fixture,result=endpoint.write('alice','/docs/extra-'+i,'y'.repeat(60000));
      if(!result.ok){expect(result.reason).toContain('shared endpoint storage');expect(endpoint.snapshot().fixture).toEqual(before);refused=true;break;}
    }
    expect(refused).toBe(true);
  });
});
