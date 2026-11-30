import {describe,expect,it} from 'vitest';
import {SecurityEndpoint} from '../src/security/endpoint.js';
import {EndpointShell} from '../src/security/endpoint-shell.js';
import {endpointFixture} from './security.endpoint-fixture.js';

describe('endpoint policy and process controls through the teaching shell',()=>{
  it.each(['linux','windows'] as const)('changes allowlisting and protection on %s through permission-checked commands',os=>{
    const endpoint=new SecurityEndpoint(endpointFixture(os)),shell=new EndpointShell(endpoint,'root'),path=(s:string)=>os==='windows'?'C:'+s:s;
    expect(shell.execute('policy allowlist on').ok).toBe(true);expect(shell.execute(`run ${path('/bin/report')}`).ok).toBe(false);
    expect(shell.execute(`policy allowlist add ${path('/bin/report')}`).ok).toBe(true);expect(shell.execute(`run ${path('/bin/report')}`).ok).toBe(true);
    expect(shell.execute('policy allowlist off').ok).toBe(true);expect(shell.execute('policy protection on').ok).toBe(true);
    expect(shell.execute(`run ${path('/bin/bad')}`).ok).toBe(false);expect(endpoint.snapshot().fixture.files.find(file=>file.path===path('/bin/bad'))!.quarantined).toBe(true);
    expect(JSON.parse(shell.execute('policy show').output).protection.enabled).toBe(true);
    expect(SecurityEndpoint.fromCheckpoint(endpoint.checkpoint()).snapshot()).toEqual(endpoint.snapshot());
  });
  it('preserves firewall ordering, bounds and port validation without adopting invalid policy',()=>{
    const endpoint=new SecurityEndpoint(endpointFixture()),shell=new EndpointShell(endpoint,'root');
    for(const line of ['policy firewall on','policy firewall default-out deny','policy firewall add dns out udp allow 192.0.2.53 remote-port 53','policy firewall add block out any deny any'])expect(shell.execute(line),line).toMatchObject({ok:true});
    expect(endpoint.snapshot().fixture.policy.firewall).toMatchObject({enabled:true,defaultOut:'deny',rules:[{id:'dns',remotePort:53},{id:'block'}]});
    const before=endpoint.snapshot().fixture.policy;
    for(const line of ['policy firewall add dns out udp allow any','policy firewall add bad out udp allow not-an-ip','policy firewall add wrong in icmp deny any local-port 80','policy firewall add repeat out tcp allow any local-port 80 local-port 81','policy firewall add huge out tcp allow any remote-port 65536','policy firewall remove missing']){
      expect(shell.execute(line).ok,line).toBe(false);expect(endpoint.snapshot().fixture.policy).toEqual(before);
    }
    expect(shell.execute('policy firewall remove dns').ok).toBe(true);expect(endpoint.snapshot().fixture.policy.firewall.rules.map(rule=>rule.id)).toEqual(['block']);
  });
  it('requires administrator authority, permits only known access models and loads complete JSON policy atomically',()=>{
    const endpoint=new SecurityEndpoint(endpointFixture()),learner=new EndpointShell(endpoint,'alice'),admin=new EndpointShell(endpoint,'root');
    const before=endpoint.snapshot().fixture.policy;expect(learner.execute('policy protection on')).toMatchObject({ok:false});expect(endpoint.snapshot().fixture.policy).toEqual(before);
    expect(admin.execute('policy access dac mac').ok).toBe(true);expect(learner.execute('cat /docs/secret.txt')).toMatchObject({ok:false});
    for(const line of ['policy access','policy access dac dac','policy access imaginary','policy protection maybe','policy allowlist add /../../host'])expect(admin.execute(line).ok).toBe(false);
    expect(admin.execute('policy access dac').ok).toBe(true);
    const complete={...before,accessModels:['dac','rbac'],roleRules:[{role:'admin',prefix:'/',rights:['read','write','execute']},{role:'analyst',prefix:'/',rights:['read','execute']}],attributeRules:[{id:'soc-hours',prefix:'/docs',rights:['read'],attributes:{department:'soc'},hours:[8,18]}]};
    expect(endpoint.write('root','/docs/policy.json',JSON.stringify(complete)).ok).toBe(true);expect(admin.execute('policy load /docs/policy.json').ok).toBe(true);expect(endpoint.snapshot().fixture.policy).toEqual(complete);
    expect(endpoint.write('root','/docs/policy.json','{"unknown":true}').ok).toBe(true);expect(admin.execute('policy load /docs/policy.json').ok).toBe(false);expect(endpoint.snapshot().fixture.policy).toEqual(complete);
  });
  it('disabling an account cancels its work and does not give another user administrative rights',()=>{
    const endpoint=new SecurityEndpoint(endpointFixture()),admin=new EndpointShell(endpoint,'root');const process=endpoint.execute('alice','/bin/report');expect(process.ok).toBe(true);
    expect(new EndpointShell(endpoint,'bob').execute('user disable alice').ok).toBe(false);expect(admin.execute('user disable alice').ok).toBe(true);
    expect(endpoint.snapshot().pendingJobs).toHaveLength(0);expect(endpoint.snapshot().processes.filter(p=>p.user==='alice').every(p=>p.state==='killed')).toBe(true);expect(new EndpointShell(endpoint,'alice').execute('whoami').ok).toBe(false);
    expect(admin.execute('user enable alice').ok).toBe(true);expect(new EndpointShell(endpoint,'alice').execute('whoami')).toMatchObject({ok:true,output:'alice'});
  });
  it.each(['linux','windows'] as const)('creates, inspects, and stops an owned process tree on %s',os=>{
    const endpoint=new SecurityEndpoint(endpointFixture(os)),admin=new EndpointShell(endpoint,'root'),path=(value:string)=>os==='windows'?'C:'+value:value;
    const parent=endpoint.snapshot().processes.find(process=>process.service==='web')!;
    expect(admin.execute(`spawn ${parent.pid} ${path('/bin/report')} --child`).ok).toBe(true);
    const child=endpoint.snapshot().processes.find(process=>process.parent===parent.pid)!;
    expect(child).toMatchObject({user:'root',state:'running',arguments:['--child']});
    expect(admin.execute('ps').output).toContain(`${child.pid} ${parent.pid} root running`);

    // A running parent must belong to the caller; an administrator cannot adopt another user's process.
    expect(new EndpointShell(endpoint,'alice').execute(`spawn ${parent.pid} ${path('/bin/report')}`).ok).toBe(false);
    expect(admin.execute(`kill ${parent.pid}`).ok).toBe(true);
    expect(endpoint.snapshot().processes.filter(process=>process.pid===parent.pid||process.pid===child.pid).map(process=>process.state)).toEqual(['killed','killed']);
    expect(admin.execute(`spawn ${parent.pid} ${path('/bin/report')}`).ok).toBe(false);

    // Restarting the service creates a fresh root process and listener after the tree is stopped.
    expect(admin.execute('systemctl restart web').ok).toBe(true);
    expect(endpoint.snapshot().processes.some(process=>process.service==='web'&&process.state==='running')).toBe(true);
    expect(endpoint.snapshot().sockets.some(socket=>socket.localPort===8080&&socket.state==='listening')).toBe(true);
  });
});
