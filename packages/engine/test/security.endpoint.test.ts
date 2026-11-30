import {describe,expect,it} from 'vitest';
import {SecurityEndpoint} from '../src/security/endpoint.js';
import {EndpointShell,endpointWords} from '../src/security/endpoint-shell.js';
import {ENDPOINT_LIMITS,endpointPath,parseEndpointFixture} from '../src/security/endpoint-schema.js';
import {endpointRemoteMatches} from '../src/security/endpoint-policy.js';
import {HOUR,SEC} from '../src/contracts/time.js';
import {endpointFixture} from './security.endpoint-fixture.js';
import type {EndpointResult,EndpointPolicy} from '../src/contracts/security.js';

function value<T>(result:EndpointResult<T>):T{if(!result.ok)throw new Error(result.reason);return result.value;}
function change(endpoint:SecurityEndpoint,changes:Partial<EndpointPolicy>){return value(endpoint.setPolicy('root',{...endpoint.snapshot().fixture.policy,...changes}));}
describe('P4 staged deterministic endpoint',()=>{
  it('isolates caller fixtures and snapshots, requires traversal and enforces discretionary permissions',()=>{
    const fixture=endpointFixture(),e=new SecurityEndpoint(fixture);fixture.files[6]!.content='external mutation';
    expect(value(e.read('alice','/docs/notes.txt'))).toBe('Original learner notes.');expect(e.read('bob','/docs/notes.txt').ok).toBe(false);
    value(e.chmod('alice','/docs/notes.txt',0o644));expect(value(e.read('bob','/docs/notes.txt'))).toBe('Original learner notes.');expect(e.write('bob','/docs/notes.txt','replacement').ok).toBe(false);
    const snapshot=e.snapshot();snapshot.fixture.files[6]!.content='snapshot mutation';expect(value(e.read('alice','/docs/notes.txt'))).toBe('Original learner notes.');
    value(e.chmod('root','/docs',0o700));expect(e.read('alice','/docs/notes.txt')).toMatchObject({ok:false,reason:expect.stringContaining('/docs')});
    expect(e.chmod('bob','/docs/notes.txt',0o777).ok).toBe(false);
  });
  it('applies explicit ACL denies even to an administrator and blocks execution without an execute grant',()=>{
    const f=endpointFixture();f.files[6]!.acl=[{principal:'everyone',allow:[],deny:['read']}];const e=new SecurityEndpoint(f);
    expect(e.read('root','/docs/notes.txt').ok).toBe(false);value(e.chmod('root','/bin/report',0o644));expect(e.execute('root','/bin/report').ok).toBe(false);
  });
  it('applies mandatory no-read-up and no-write-down without an administrator bypass',()=>{
    const e=new SecurityEndpoint(endpointFixture());change(e,{accessModels:['mac']});
    expect(e.read('alice','/docs/secret.txt').ok).toBe(false);expect(e.read('root','/docs/secret.txt').ok).toBe(true);
    expect(e.write('root','/docs/secret.txt','downgrade').ok).toBe(false);expect(e.write('alice','/docs/secret.txt','classified submission').ok).toBe(true);
  });
  it('requires role grants and attributes and uses simulated hour boundaries including midnight',()=>{
    const e=new SecurityEndpoint(endpointFixture());change(e,{accessModels:['rbac'],roleRules:[{role:'analyst',prefix:'/',rights:['execute']},{role:'analyst',prefix:'/docs',rights:['read']}]});
    expect(e.read('alice','/docs/notes.txt').ok).toBe(true);expect(e.read('bob','/docs/notes.txt').ok).toBe(false);expect(e.write('alice','/docs/notes.txt','denied').ok).toBe(false);
    change(e,{accessModels:['abac'],attributeRules:[{id:'traverse',prefix:'/',rights:['execute'],attributes:{department:'soc'}},{id:'night',prefix:'/docs',rights:['read'],attributes:{department:'soc'},hours:[22,6]}]});
    expect(e.read('alice','/docs/notes.txt').ok).toBe(true);e.advance(6*HOUR);expect(e.read('alice','/docs/notes.txt').ok).toBe(false);e.advance(22*HOUR);expect(e.read('alice','/docs/notes.txt').ok).toBe(true);expect(e.read('bob','/docs/notes.txt').ok).toBe(false);
  });
  it('atomically refuses invalid files and policies and cannot delete an executable still referenced by a service',()=>{
    const e=new SecurityEndpoint(endpointFixture()),before=e.snapshot().fixture;
    expect(e.write('alice','/docs/new.txt','x'.repeat(ENDPOINT_LIMITS.fileChars+1)).ok).toBe(false);expect(e.snapshot().fixture).toEqual(before);
    expect(e.setPolicy('bob',before.policy).ok).toBe(false);expect(e.setPolicy('root',{...before.policy,accessModels:['unknown']}).ok).toBe(false);expect(e.snapshot().fixture).toEqual(before);
    expect(e.remove('root','/bin/web').ok).toBe(false);value(e.service('root','web','stop'));expect(e.remove('root','/bin/web').ok).toBe(false);
    value(e.write('alice','/docs/new.txt','new data'));expect(value(e.read('alice','/docs/new.txt'))).toBe('new data');value(e.remove('alice','/docs/new.txt'));expect(e.read('alice','/docs/new.txt').ok).toBe(false);
  });
  it('preserves process lineage, refuses foreign parents and closes descendant sockets on kill',()=>{
    const e=new SecurityEndpoint(endpointFixture()),parent=value(e.execute('alice','/bin/report')),child=value(e.execute('alice','/bin/report',['child'],parent));
    expect(e.execute('bob','/bin/report',[],parent).ok).toBe(false);expect(e.kill('bob',parent).ok).toBe(false);
    const socket=value(e.connect('alice',child,'192.0.2.1',443));expect(e.snapshot().sockets.find(s=>s.id===socket)?.state).toBe('requested');expect(e.connectionResult(socket,true)).toBe(true);
    value(e.kill('alice',parent));expect(e.snapshot().processes.filter(p=>p.user==='alice').every(p=>p.state==='killed')).toBe(true);expect(e.snapshot().sockets.some(s=>s.pid===child)).toBe(false);expect(e.connectionResult(socket,true)).toBe(false);
  });
  it('enforces process limits with no partial spawn and releases space only for unreferenced completed rows',()=>{
    const f=endpointFixture();f.services=[];f.jobs=[];const e=new SecurityEndpoint(f);let last=0;
    for(let i=0;i<ENDPOINT_LIMITS.processes;i++)last=value(e.execute('alice','/bin/report'));
    expect(e.execute('alice','/bin/report').ok).toBe(false);expect(e.snapshot().processes).toHaveLength(ENDPOINT_LIMITS.processes);
    value(e.kill('alice',last));expect(value(e.execute('alice','/bin/report'))).toBeGreaterThan(last);expect(e.snapshot().processes).toHaveLength(ENDPOINT_LIMITS.processes);
  });
  it('restarts enabled services and releases listening ports without restarting cancelled scheduled work',()=>{
    const e=new SecurityEndpoint(endpointFixture());expect(e.snapshot().sockets.filter(s=>s.state==='listening')).toHaveLength(1);
    expect(e.service('alice','web','stop').ok).toBe(false);value(e.service('root','web','restart'));expect(e.snapshot().processes.filter(p=>p.service==='web'&&p.state==='running')).toHaveLength(1);
    value(e.shutdown('root'));expect(e.nextWakeAt()).toBeUndefined();expect(e.snapshot().sockets).toEqual([]);e.advance(60*SEC);expect(e.execute('alice','/bin/report').ok).toBe(false);
    value(e.restart('root'));expect(e.snapshot().sockets).toHaveLength(1);expect(e.nextWakeAt()).toBeUndefined();
  });
  it('runs a finite schedule at exact simulated times and is identical across repeated worlds',()=>{
    const a=new SecurityEndpoint(endpointFixture()),b=new SecurityEndpoint(endpointFixture());expect(a.nextWakeAt()).toBe(5*SEC);
    a.advance(30*SEC);b.advance(7*SEC);b.advance(30*SEC);expect(a.snapshot()).toEqual(b.snapshot());expect(a.nextWakeAt()).toBeUndefined();
    expect(a.snapshot().events.filter(e=>e.action==='job.run').map(e=>e.at)).toEqual([5*SEC,10*SEC,15*SEC]);expect(()=>a.advance(1)).toThrow('backwards');
    a.advance(30*SEC);expect(a.snapshot()).toEqual(b.snapshot());
  });
  it('round-trips a validated checkpoint and continues with the same event and process identities',()=>{
    const a=new SecurityEndpoint(endpointFixture());a.advance(7*SEC);const pid=value(a.execute('alice','/bin/report')),socket=value(a.connect('alice',pid,'192.0.2.2',443));
    const b=SecurityEndpoint.fromCheckpoint(JSON.parse(JSON.stringify(a.checkpoint())));expect(b.checkpoint()).toEqual(a.checkpoint());
    a.connectionResult(socket,true);b.connectionResult(socket,true);a.advance(30*SEC);b.advance(30*SEC);expect(a.checkpoint()).toEqual(b.checkpoint());
    const malformed=a.checkpoint();malformed.processes[0]!.parent=malformed.processes[0]!.pid;expect(()=>SecurityEndpoint.fromCheckpoint(malformed)).toThrow('ancestry');
    const schedule=new SecurityEndpoint(endpointFixture()).checkpoint();schedule.pendingJobs[0]!.nextAt=1;expect(()=>SecurityEndpoint.fromCheckpoint(schedule)).toThrow('schedule');
    const transcript=a.checkpoint();transcript.events[0]!.sequence=99;expect(()=>SecurityEndpoint.fromCheckpoint(transcript)).toThrow('order');
  });
  it('keeps quarantine originals while cancelling related processes, descendants, sockets and jobs',()=>{
    const f=endpointFixture();f.jobs=[{...f.jobs[0]!,executable:'/bin/bad'}];const e=new SecurityEndpoint(f),pid=value(e.execute('alice','/bin/bad')),child=value(e.execute('alice','/bin/report',[],pid));value(e.connect('alice',child,'198.51.100.7',443));
    const original=e.snapshot().fixture.files.find(f=>f.path==='/bin/bad')!.content;value(e.quarantine('root','/bin/bad'));
    expect(e.snapshot().fixture.files.find(f=>f.path==='/bin/bad')!.content).toBe(original);expect(e.snapshot().processes.find(p=>p.pid===child)!.state).toBe('quarantined');expect(e.nextWakeAt()).toBeUndefined();expect(e.read('root','/bin/bad').ok).toBe(false);expect(e.remove('root','/bin/bad').ok).toBe(false);
    value(e.releaseQuarantine('root','/bin/bad'));expect(value(e.read('root','/bin/bad'))).toBe(original);expect(e.nextWakeAt()).toBeUndefined();expect(e.snapshot().sockets.some(s=>s.pid===child)).toBe(false);
  });
  it('applies application allowlisting and simulated protection independently',()=>{
    const e=new SecurityEndpoint(endpointFixture());change(e,{applicationAllowlist:{enabled:true,paths:['/bin/report']}});expect(e.execute('alice','/bin/bad').ok).toBe(false);expect(e.snapshot().fixture.files.find(f=>f.path==='/bin/bad')!.quarantined).toBe(false);
    change(e,{applicationAllowlist:{enabled:false,paths:[]},protection:{enabled:true,quarantineOnExecute:true}});expect(e.execute('alice','/bin/bad').ok).toBe(false);expect(e.snapshot().fixture.files.find(f=>f.path==='/bin/bad')!.quarantined).toBe(true);expect(e.execute('alice','/bin/report').ok).toBe(true);
  });
  it('disables accounts with running work but refuses removal of the last enabled administrator',()=>{
    const e=new SecurityEndpoint(endpointFixture()),pid=value(e.execute('alice','/bin/report'));value(e.setUserDisabled('root','alice',true));expect(e.snapshot().processes.find(p=>p.pid===pid)!.state).toBe('killed');expect(e.nextWakeAt()).toBeUndefined();expect(e.read('alice','/docs/notes.txt').ok).toBe(false);expect(e.setUserDisabled('root','root',true).ok).toBe(false);
  });
  it('preserves filesystem references while changing ownership, creating directories and removing scheduled persistence',()=>{
    const e=new SecurityEndpoint(endpointFixture()),root=new EndpointShell(e,'root'),alice=new EndpointShell(e,'alice');
    expect(alice.execute('mkdir /docs/review').ok).toBe(true);expect(alice.execute('echo proof > /docs/review/report.txt').ok).toBe(true);expect(e.remove('alice','/docs/review').ok).toBe(false);
    expect(alice.execute('chown bob /docs/review/report.txt').ok).toBe(false);expect(root.execute('chown bob /docs/review/report.txt').ok).toBe(true);expect(alice.execute('chmod 777 /docs/review/report.txt').ok).toBe(false);
    expect(root.execute('schedule list').output).toContain('report');expect(alice.execute('schedule remove report').ok).toBe(false);expect(root.execute('schedule remove report').ok).toBe(true);e.advance(30*SEC);expect(e.snapshot().events.filter(e=>e.action==='job.run')).toEqual([]);
    expect(()=>SecurityEndpoint.fromCheckpoint(e.checkpoint())).not.toThrow();
  });
  it('supports Windows ACL exercises without a grant silently removing an explicit deny',()=>{
    const e=new SecurityEndpoint(endpointFixture('windows')),admin=new EndpointShell(e,'root'),bob=new EndpointShell(e,'bob');
    expect(admin.execute('icacls C:\\docs\\notes.txt /grant bob:R').ok).toBe(true);expect(bob.execute('type C:\\docs\\notes.txt').ok).toBe(true);
    expect(admin.execute('icacls C:\\docs\\notes.txt /deny bob:R').ok).toBe(true);expect(admin.execute('icacls C:\\docs\\notes.txt /grant bob:F').ok).toBe(true);expect(bob.execute('type C:\\docs\\notes.txt').ok).toBe(false);
  });
  it('evaluates ordered dual-stack host firewall rules and retains the matching rule identity',()=>{
    const e=new SecurityEndpoint(endpointFixture());change(e,{firewall:{enabled:true,defaultIn:'deny',defaultOut:'deny',rules:[{id:'deny-sensitive',direction:'out',protocol:'tcp',remote:'192.0.2.5',remotePort:443,action:'deny'},{id:'web-v4',direction:'out',protocol:'tcp',remote:'192.0.2.0/24',remotePort:443,action:'allow'},{id:'web-v6',direction:'out',protocol:'tcp',remote:'2001:db8::/32',remotePort:443,action:'allow'}]}});
    expect(e.firewall('out','tcp','192.0.2.5',50000,443)).toEqual({allowed:false,rule:'deny-sensitive'});expect(e.firewall('out','tcp','192.0.2.8',50000,443)).toEqual({allowed:true,rule:'web-v4'});
    expect(e.firewall('out','tcp','2001:db8:1::9',50000,443).allowed).toBe(true);expect(e.firewall('in','tcp','192.0.2.8',8080,50000).allowed).toBe(false);expect(e.firewall('out','udp','192.0.2.8',50000,443).allowed).toBe(false);expect(e.firewall('out','tcp','example.org',50000,443).allowed).toBe(false);
    expect(endpointRemoteMatches('2001:db8::1','2001:0db8:0:0::1')).toBe(true);expect(endpointRemoteMatches('192.0.2.0/24','2001:db8::1')).toBe(false);
  });
  it('bounds audit history and accounts explicitly for discarded old events',()=>{
    const e=new SecurityEndpoint(endpointFixture());for(let i=0;i<ENDPOINT_LIMITS.events+3;i++)e.read('bob','/docs/notes.txt');const view=e.snapshot();expect(view.events.length).toBeLessThanOrEqual(ENDPOINT_LIMITS.events);expect(view.events.reduce((sum,event)=>sum+JSON.stringify(event).length,0)).toBeLessThanOrEqual(ENDPOINT_LIMITS.eventChars);expect(view.droppedEvents).toBeGreaterThan(0);expect(view.events.at(-1)!.sequence).toBe(view.droppedEvents+view.events.length);expect(SecurityEndpoint.fromCheckpoint(e.checkpoint()).checkpoint()).toEqual(e.checkpoint());
  });
});

describe('P4 endpoint fixture boundaries and teaching shells',()=>{
  it('normalizes only the simulated volumes and rejects escapes, duplicate paths, unknown principals and unbounded jobs',()=>{
    expect(endpointPath('C:\\DOCS\\..\\bin\\REPORT','windows')).toBe('C:/bin/report');expect(endpointPath('../notes.txt','linux','/docs/sub')).toBe('/docs/notes.txt');
    for(const path of ['D:\\private','\\\\server\\share','C:/../../outside'])expect(()=>endpointPath(path,'windows')).toThrow();
    const duplicate=endpointFixture('windows');duplicate.files=[...duplicate.files,{...duplicate.files[6]!,path:'c:/DOCS/NOTES.txt'}];expect(()=>parseEndpointFixture(duplicate)).toThrow('Duplicate');
    const principal=endpointFixture();principal.files[6]!.acl=[{principal:'user:alice:extra',allow:['read'],deny:[]}];expect(()=>parseEndpointFixture(principal)).toThrow('principal');
    const job=endpointFixture();job.jobs=[{...job.jobs[0]!,interval:0}];expect(()=>parseEndpointFixture(job)).toThrow('schedule');
    const cyclic:Record<string,unknown>={};cyclic.self=cyclic;expect(()=>parseEndpointFixture(cyclic)).toThrow('cycles');
  });
  it.each(['linux','windows'] as const)('%s shell operates on endpoint state and reports denied operations',os=>{
    const e=new SecurityEndpoint(endpointFixture(os)),shell=new EndpointShell(e,'alice');
    expect(shell.execute(os==='linux'?'cd /docs':'Set-Location C:\\DOCS').ok).toBe(true);expect(shell.execute('echo "Revised notes" > notes.txt').ok).toBe(true);
    expect(shell.execute(os==='linux'?'cat notes.txt':'type notes.txt').output).toBe('Revised notes\n');expect(shell.execute(os==='linux'?'ls':'dir').output).toContain('notes.txt');
    expect(shell.execute(os==='linux'?'systemctl stop web':'sc stop web').ok).toBe(false);expect(shell.execute(os==='linux'?'ps':'tasklist').output).toContain('web');
    expect(shell.execute(os==='linux'?'journalctl':'Get-WinEvent').output).toContain('file.write');expect(shell.execute('hostname; shutdown').ok).toBe(false);expect(e.snapshot().powered).toBe(true);
    expect(shell.execute('echo "Access refused: literal text" > notes.txt').ok).toBe(true);expect(shell.execute('cat notes.txt').ok).toBe(true);
  });
  it('bounds and parses shell arguments without executing host expansion or accepting an incomplete quote',()=>{
    expect(endpointWords('run "/bin/report" "a b"')).toEqual(['run','/bin/report','a b']);expect(endpointWords('type C:\\docs\\notes.txt')).toEqual(['type','C:\\docs\\notes.txt']);
    expect(()=>endpointWords('echo $(whoami)')).toThrow('expansion');expect(()=>endpointWords('cat "missing')).toThrow('quote');expect(()=>endpointWords('x'.repeat(4097))).toThrow('limits');
  });
});
