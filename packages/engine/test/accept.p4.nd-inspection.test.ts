import {createReplay} from '../src/sim/replay.js';
import {describe,expect,it} from 'vitest';
import type {LayerSpec} from '../src/contracts/pdu.js';
import type {Simulation} from '../src/contracts/simulation.js';
import type {NdRow} from '../src/contracts/tables.js';
import {SEC} from '../src/contracts/time.js';
import {createStagedSimulation} from './staged.world.js';
import {INJECTED_TAG,INJECTOR_HOST_TYPE,injectFrames,withInjector} from './inject.js';
import {ofKind,ping} from './sim.harness.js';

const port='GigabitEthernet0',evil='FastEthernet0/1',host='FastEthernet0/2',uplink='GigabitEthernet0/1',evilMac='02:00:00:00:00:aa',gateway='2001:db8:6::1';
const config=(sim:Simulation,device:string,lines:string[])=>{const result=sim.configure(device,lines);expect(result.ok,JSON.stringify(result.lines.filter(line=>!line.ok))).toBe(true);};
function world(inspect=true,attacker=true){
  const sim=createStagedSimulation({stage:'P3c',seed:166,...(attacker?{factories:withInjector()}:{})});
  sim.addDevice({id:'sw',type:'switch.nfc2960',name:'SW'});
  sim.addDevice({id:'pc',type:'pc.nfpc',name:'PC'});
  sim.addDevice({id:'r',type:'router.nf2911',name:'R'});
  if(attacker)sim.addDevice({id:'rogue',type:INJECTOR_HOST_TYPE,name:'ROGUE'});
  for(const [id,device,from,to] of [['p','pc',port,host],['r','r','GigabitEthernet0/0',uplink],...(attacker?[['x','rogue',port,evil]]:[])])sim.addLink({id,a:{device:device!,port:from!},b:{device:'sw',port:to!}});
  sim.runFor(60*SEC);
  const routerMac=sim.device('r')!.port('GigabitEthernet0/0')!.mac!;
  config(sim,'sw',['ipv6 nd inspection policy CLIENT','tracking enable','limit address-count 4','exit',`ipv6 neighbor binding vlan 1 ${gateway} interface ${uplink} ${routerMac}`,...[host,evil,uplink].flatMap(iface=>[`interface ${iface}`,'switchport mode access','spanning-tree portfast',...(inspect&&iface!==uplink?['ipv6 nd inspection attach-policy CLIENT']:[]),'exit'])]);
  config(sim,'r',['ipv6 unicast-routing','interface GigabitEthernet0/0',`ipv6 address ${gateway}/64`,'no shutdown']);
  config(sim,'pc',['ipv6 autoconfig']);sim.runFor(10*SEC);
  return {sim,routerMac};
}
function poison():LayerSpec[]{return [{proto:'ethernet',fields:{src:evilMac,dst:'33:33:00:00:00:01',type:0x86dd}},{proto:'ipv6',fields:{src:'fe80::bad',dst:'ff02::1',hopLimit:255,nextHeader:58}},{proto:'icmpv6',fields:{type:136,target:gateway,targetLla:evilMac,overrideFlag:true}}];}
function inject(sim:Simulation){const start=sim.trace(0).next;injectFrames(sim,{from:'rogue',port,frames:[poison()],spacingNs:0});sim.runFor(SEC);return sim.trace(start).events;}
const rows=(sim:Simulation)=>sim.device('pc')!.tables.get<NdRow>('nd')!.rows();

describe('P4 ND inspection through switch ports and the learner CLI',()=>{
  it('learns SLAAC bindings and preserves real address resolution and ping',()=>{
    const {sim}=world();
    expect(ping(sim,'pc',gateway).text).toContain('!!!!!');
    expect(sim.trace(0).events.filter(e=>e.kind==='drop'&&e.reason==='nd-inspection')).toEqual([]);
    const session=sim.cli.open('sw','console');
    expect(sim.cli.exec(session,'show ipv6 neighbor binding').output).toContain(' dad ');
    expect(sim.cli.exec(session,'show ipv6 nd inspection').output).toContain('first-claim ND tracking');
  });
  it('demonstrates neighbor poisoning without inspection, then blocks the same packet with its binding intact',()=>{
    const exposed=world(false);expect(ping(exposed.sim,'pc',gateway).text).toContain('!!!!!');inject(exposed.sim);
    expect(rows(exposed.sim).find(row=>row.ip===gateway)?.mac).toBe(evilMac);
    const {sim,routerMac}=world();expect(ping(sim,'pc',gateway).text).toContain('!!!!!');const events=inject(sim);
    expect(ofKind(events,'frameRx').filter(e=>e.device==='pc'&&e.pdu.tag===INJECTED_TAG)).toHaveLength(0);
    expect(ofKind(events,'drop').filter(e=>e.reason==='nd-inspection')).toMatchObject([{device:'sw',port:evil,rule:{kind:'ipv6-guard',config:{context:[['interface',evil]],line:['ipv6','nd','inspection','attach-policy','CLIENT']}}}]);
    expect(rows(sim).find(row=>row.ip===gateway)?.mac).toBe(routerMac);
    expect(ping(sim,'pc',gateway).text).toContain('!!!!!');
  });
  it('applies static binding edits and exact named removal through the CLI',()=>{
    const {sim,routerMac}=world(),session=sim.cli.open('sw','console');
    const cmd=(line:string)=>{const result=sim.cli.exec(session,line);expect(result.error,line).toBeUndefined();return result;};
    cmd('enable');cmd('configure terminal');
    expect(sim.cli.exec(session,`ipv6 neighbor binding vlan 1 ff02::1 interface ${uplink} ${routerMac}`).error?.message).toContain('unicast');
    cmd('ipv6 nd inspection policy STATIC');cmd('device-role router');cmd('trusted-port');cmd('no trusted-port');cmd('limit address-count 12');cmd('no limit address-count');cmd('no tracking');cmd('exit');
    cmd(`interface ${evil}`);cmd('ipv6 nd inspection attach-policy STATIC');cmd('no ipv6 nd inspection attach-policy OTHER');cmd('end');
    expect(cmd('show ipv6 nd inspection').output).toContain(`${evil}: STATIC`);
    cmd('configure terminal');cmd(`interface ${evil}`);cmd('no ipv6 nd inspection attach-policy STATIC');cmd('end');
    expect(cmd('show ipv6 nd inspection').output).not.toContain(`${evil}:`);
    expect(ofKind(inject(sim),'drop').filter(e=>e.reason==='nd-inspection')).toHaveLength(0);
  });
  it('flushes learned bindings on link removal and retains pinned infrastructure bindings',()=>{
    const {sim}=world();ping(sim,'pc',gateway);sim.removeLink('p');sim.runFor(SEC);
    const session=sim.cli.open('sw','console'),output=sim.cli.exec(session,'show ipv6 neighbor binding').output;
    expect(output).not.toContain(`  ${host}  `);expect(output).toContain(`${gateway}  `);expect(output).toContain('static');
  });
  it('repeats seeded decisions and binding lifetimes exactly',()=>{
    const run=()=>{const {sim}=world();ping(sim,'pc',gateway);const events=inject(sim);return JSON.stringify([events,sim.device('sw')!.processes.get('eth-switch')!.stateSnapshot()]);};
    expect(run()).toBe(run());
  });
  it('replays learning, expiry and policy changes from the input journal with exact network state',()=>{
    const {sim}=world(true,false);ping(sim,'pc',gateway);sim.runFor(310*SEC);ping(sim,'pc',gateway);
    config(sim,'sw',['ipv6 nd inspection policy CLIENT','tracking disable']);sim.runFor(2*SEC);
    config(sim,'sw',['ipv6 nd inspection policy CLIENT','tracking enable']);ping(sim,'pc',gateway);
    const replay=createReplay(sim.journal(),{traceCapacity:10000});expect(replay.advance(sim.position()).reached).toBe(true);
    expect(replay.sim.snapshot()).toEqual(sim.snapshot());expect(replay.sim.trace(0).events).toEqual(sim.trace(0).events);
    expect(replay.sim.device('sw')!.processes.get('eth-switch')!.stateSnapshot()).toEqual(sim.device('sw')!.processes.get('eth-switch')!.stateSnapshot());
  });
  it('expires quiet learned bindings on the simulated clock and relearns valid traffic without losing static ownership',()=>{
    const {sim}=world();expect(ping(sim,'pc',gateway).text).toContain('!!!!!');
    sim.runFor(310*SEC);
    const session=sim.cli.open('sw','console'),expired=sim.cli.exec(session,'show ipv6 neighbor binding').output;
    expect(expired).not.toContain(`  ${host}  `);expect(expired).toContain('static');
    expect(ping(sim,'pc',gateway).text).toContain('!!!!!');
    expect(sim.cli.exec(session,'show ipv6 neighbor binding').output).toContain(`  ${host}  `);
  });
});
