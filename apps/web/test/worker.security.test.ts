import {describe,expect,it} from 'vitest';
import {createSimulation,SEC,type Topology} from '@netforge/engine';
import {endpointFixture} from '../../../packages/engine/test/security.endpoint-fixture';
import {createWorkerSecurity} from '../src/bridge/worker/security';
import {endpointArgument} from '../src/security/model';

function setup(ranged=false){
  const fixture=endpointFixture();fixture.files=[...fixture.files,{...fixture.files[0]!,path:'/private',mode:0o700},{...fixture.files.find(f=>f.path==='/docs/secret.txt')!,path:'/private/hidden.txt'}];
  const topology:Topology={schema:'netforge.topology/1.5',seed:15,devices:[{id:'pc',type:'pc.nfpc',name:'PC',position:{logical:[0,0]},endpoint:fixture},{id:'plain',type:'pc.nfpc',name:'PLAIN',position:{logical:[100,0]}}],links:[]};
  if(ranged)topology.security={at:0,range:{format:'netforge.range/1',id:'desktop-lab',scopeVersion:1,title:'Assigned endpoint',purpose:'Inspect with the assigned account.',learnerActor:'blue',duration:60*SEC,maxActions:20,maxConcurrent:4,
    actors:[{id:'blue',role:'blue',devices:['pc']},{id:'teacher',role:'instructor',devices:['pc']}],targets:[{device:'pc',label:'Endpoint',actions:['endpoint-command'],principals:{blue:'alice',teacher:'root'}}]}};
  const sim=createSimulation({seed:15});sim.loadTopology(topology);return {sim,api:createWorkerSecurity(()=>sim)};
}
describe('endpoint desktop boundary',()=>{
  it('reassembles long case reports for the assigned analyst without exposing the notes in desktop metadata', () => {
    const { api, sim } = setup(true);
    api.command({ kind: 'range.accept', actor: 'blue', version: 1, confirmation: true });
    const run = (command: string) => api.command({ kind: 'range.start', actor: 'blue', source: 'pc', target: 'pc', family: 'endpoint-command', input: { command } });
    const log = '/docs/review.jsonl';
    const event = { id: 'I5', source: 'identity', time: '2026-02-03T10:20:00Z', observed: '2026-02-03T10:20:01Z',
      machine: 'desk', user: 'lee', logon: 's7', result: 'allowed' };
    expect(run("echo '" + JSON.stringify(event) + "' > " + log).ok).toBe(true);
    expect(run('siem open ' + log + ' CASE-2 I5').ok).toBe(true);
    const note = 'Original analyst note ' + 'a'.repeat(211);
    for (let version = 1; version <= 13; version++) {
      const state = version === 13 ? 'resolved' : 'investigating';
      expect(run(`siem review ${log} CASE-2 ${version} ${state} high checked I5 "${note}"`).ok).toBe(true);
    }
    const report = run('siem report ' + log + ' CASE-2 14');
    expect(report.output!.length).toBeGreaterThan(4000);
    expect(JSON.parse(report.output!).incident.history).toHaveLength(14);
    const parts = sim.rangeState('blue')!.evidence.filter(item => item.action === report.action);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.every(p => p.visibility === 'actor' && p.actor === 'blue' && p.message.length <= 4000)).toBe(true);
    expect(api.desktop('pc', 'alice')).not.toHaveProperty('incidents');
    expect(run('siem inspect ' + log + ' CASE-2 14').output).toBe(report.output);
  });
  it('downloads a full verified package while enforcing range identity, permissions and consent', () => {
    const {api} = setup(true);
    const path = '/docs/case.evidence.json';
    expect(() => api.downloadEvidence('pc', 'alice', '/docs/notes.txt')).toThrow();
    api.command({kind:'range.accept',actor:'blue',version:1,confirmation:true});
    const run = (command: string) => api.command({kind:'range.start',actor:'blue',source:'pc',target:'pc',family:'endpoint-command',input:{command}});
    const content = 'é'.repeat(3900);
    expect(run('echo ' + content + ' > /docs/proof.txt').ok).toBe(true);
    expect(run('evidence collect /docs/proof.txt').ok).toBe(true);
    expect(run('evidence export /docs/proof.txt ' + path).ok).toBe(true);
    expect(() => api.downloadEvidence('pc', 'root', path)).toThrow('assigned');
    expect(() => api.downloadEvidence('pc', 'alice', '/private/hidden.txt')).toThrow();
    const received = api.downloadEvidence('pc','alice',path);
    expect(received.length).toBeGreaterThan(4000);
    expect(JSON.parse(received).content).toBe(content + '\n');
    expect(api.desktop('pc')!.range!.view.evidence.at(-1)?.message).toContain('Verified SHA-256');
    expect(run('echo changed > ' + path).ok).toBe(true);
    expect(() => api.downloadEvidence('pc','alice',path)).toThrow();
  });
  it('offers the desktop only for authored endpoints and returns metadata without file contents or threat indicators',()=>{
    const {sim,api}=setup();expect(sim.snapshot().devices.find(d=>d.id==='pc')!.gui).toContain('desktop.endpoint');expect(sim.snapshot().devices.find(d=>d.id==='plain')!.gui).not.toContain('desktop.endpoint');expect(api.desktop('plain')).toBeUndefined();
    const before=JSON.stringify([sim.journal(),sim.trace(0)]),view=api.desktop('pc')!;
    expect(view.principal).toBe('alice');expect(JSON.stringify(view)).not.toContain('Original learner notes.');expect(JSON.stringify(view)).not.toContain('fixture-ransomware');expect(view.files.some(file=>file.path==='/private/hidden.txt')).toBe(false);
    expect(JSON.stringify([sim.journal(),sim.trace(0)])).toBe(before);expect(api.desktop('pc','root')!.files.some(file=>file.path==='/private/hidden.txt')).toBe(true);
  });
  it('executes through the real shell and respects permissions, quoting and working directories',()=>{
    const {api}=setup();expect(api.command({kind:'endpoint-command',device:'pc',principal:'bob',command:'cat /docs/notes.txt'})).toMatchObject({ok:false});
    const moved=api.command({kind:'endpoint-command',device:'pc',principal:'alice',command:'cd /docs'});expect(moved.cwd).toBe('/docs');
    expect(api.command({kind:'endpoint-command',device:'pc',principal:'alice',command:'cat notes.txt',cwd:moved.cwd}).output).toBe('Original learner notes.');
    expect(api.command({kind:'endpoint-command',device:'pc',principal:'alice',command:`echo proof > ${endpointArgument('/docs/a "quoted" file.txt')}`})).toMatchObject({ok:true});
    expect(api.command({kind:'endpoint-command',device:'pc',principal:'alice',command:`cat ${endpointArgument('/docs/a "quoted" file.txt')}`})).toMatchObject({ok:true,output:'proof\n'});
  });
  it('binds the UI to the published learner actor and account, and returns the exact action evidence',()=>{
    const {sim,api}=setup(true);expect(api.desktop('pc')!.users.map(u=>u.id)).toEqual(['alice']);expect(()=>api.desktop('pc','root')).toThrow('assigned');
    expect(()=>api.command({kind:'range.accept',actor:'teacher',version:1,confirmation:true})).toThrow('assigned');expect(()=>api.command({kind:'endpoint-command',device:'pc',principal:'root',command:'hostname'})).toThrow('assigned');
    expect(()=>api.command({kind:'range.pause',actor:'blue',paused:true})).toThrow('assigned');
    const definition=sim.securityScope()!;definition.learnerActor='teacher';expect(sim.securityScope()!.learnerActor).toBe('blue');
    api.command({kind:'range.accept',actor:'blue',version:1,confirmation:true});
    const read=api.command({kind:'range.start',actor:'blue',source:'pc',target:'pc',family:'endpoint-command',input:{command:'cat /docs/notes.txt'}});
    expect(read).toMatchObject({ok:true,action:1,output:'Original learner notes.'});
    const denied=api.command({kind:'range.start',actor:'blue',source:'pc',target:'pc',family:'endpoint-command',input:{command:'quarantine /bin/bad'}});
    expect(denied).toMatchObject({ok:false,action:2});expect(denied.output).toContain('Administrator access');expect(api.desktop('pc')!.range!.view.evidence.map(e=>e.action)).toEqual([1,2]);
  });
});
