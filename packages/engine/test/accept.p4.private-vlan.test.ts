import {describe,expect,it} from 'vitest';
import type {Simulation} from '../src/contracts/simulation.js';
import type {CamRow,StpBridgeRow,VlanRow} from '../src/contracts/tables.js';
import {SEC} from '../src/contracts/time.js';
import {createReplay} from '../src/sim/replay.js';
import {createStagedSimulation} from './staged.world.js';
import {ping} from './sim.harness.js';
const config=(sim:Simulation,id:string,lines:string[])=>{const r=sim.configure(id,lines);expect(r.ok,JSON.stringify(r.lines.filter(l=>!l.ok))).toBe(true);};
const domain=['vlan 101','private-vlan isolated','exit','vlan 102,103','private-vlan community','exit','vlan 100','private-vlan primary','private-vlan association 101-103','exit'];
const members=[['a',101],['b',101],['c',102],['d',102],['e',103],['gateway',0]] as const;
function world(two=false,svi=false){
  const sim=createStagedSimulation({stage:'P3c',seed:455});
  sim.addDevice({id:'sw',type:svi?'mlswitch.nfc3650-24':'switch.nfc2960',name:'SW'});
  if(two){sim.addDevice({id:'remote',type:'switch.nfc2960',name:'REMOTE'});sim.addLink({id:'trunk',a:{device:'sw',port:'GigabitEthernet0/1'},b:{device:'remote',port:'GigabitEthernet0/1'}});}
  members.forEach(([id],i)=>{sim.addDevice({id,type:'pc.nfpc',name:id.toUpperCase()});sim.addLink({id,a:{device:id,port:'GigabitEthernet0'},b:{device:two&&['b','d','e'].includes(id)?'remote':'sw',port:`${svi?'GigabitEthernet1/0/':'FastEthernet0/'}${i+1}`}});});
  sim.runFor(60*SEC);
  for(const id of two?['sw','remote']:['sw']){
    config(sim,id,domain);
    members.forEach(([host,secondary],i)=>{if((two&&['b','d','e'].includes(host)?'remote':'sw')!==id)return;
      config(sim,id,[`interface ${svi?'GigabitEthernet1/0/':'FastEthernet0/'}${i+1}`,`switchport mode private-vlan ${secondary?'host':'promiscuous'}`,secondary?`switchport private-vlan host-association 100 ${secondary}`:'switchport private-vlan mapping 100 101-103','spanning-tree portfast']);});
    if(two)config(sim,id,['interface GigabitEthernet0/1','switchport mode trunk','switchport trunk allowed vlan 100-103']);
  }
  members.forEach(([id],i)=>config(sim,id,[`ip address 10.50.0.${i+1} 255.255.255.0`]));
  if(svi)config(sim,'sw',['ip routing','interface Vlan100','private-vlan mapping 101-103','ip address 10.50.0.254 255.255.255.0','no shutdown']);
  sim.runFor(40*SEC);return sim;
}
const success=(sim:Simulation,from:string,last:number)=>expect(ping(sim,from,`10.50.0.${last}`).text).toContain('!!!!!');
const denied=(sim:Simulation,from:string,last:number)=>expect(ping(sim,from,`10.50.0.${last}`).text).not.toContain('!');
describe('Private VLAN real forwarding, gateway access and isolation',()=>{
  it('permits gateway and same-community traffic while refusing isolated and cross-community traffic',()=>{
    const sim=world();for(const [id] of members)if(id!=='gateway')success(sim,id,6);
    success(sim,'c',4);success(sim,'d',3);success(sim,'gateway',1);
    denied(sim,'a',2);denied(sim,'c',5);denied(sim,'c',1);denied(sim,'a',3);
    const cam=sim.device('sw')!.tables.get<CamRow>('cam')!.rows();expect(cam.length).toBeGreaterThan(4);expect(cam.every(row=>row.vlan===100)).toBe(true);
    const snapshot=sim.snapshot().devices.find(d=>d.id==='sw')!,vlans=snapshot.tables.extra!.find(t=>t.name==='vlans')!;
    expect(vlans.columns.some(c=>c.key==='privateRole')).toBe(true);expect(vlans.rows.find(r=>r.vlan===101)?.privateRole).toBe('isolated');
    (vlans.rows.find(r=>r.vlan===100)!.privateVlan as {secondaries:number[]}).secondaries.push(999);
    expect(sim.device('sw')!.tables.get<VlanRow>('vlans')!.rows().find(r=>r.vlan===100)!.privateVlan!.secondaries).toEqual([101,102,103]);
  });
  it('preserves isolation and same-community access across a standard 802.1Q trunk',()=>{
    const sim=world(true);success(sim,'b',6);success(sim,'e',6);success(sim,'c',4);success(sim,'gateway',2);
    denied(sim,'a',2);denied(sim,'c',5);denied(sim,'b',4);
    const bridges=sim.device('sw')!.tables.get<StpBridgeRow>('stp-bridge')!.rows();expect(bridges.some(r=>r.vlan===100)).toBe(true);expect(bridges.some(r=>[101,102,103].includes(r.vlan))).toBe(false);
  });
  it('routes through the primary SVI and removes unmapped secondary access immediately',()=>{
    const sim=world(false,true);success(sim,'a',254);success(sim,'c',254);
    config(sim,'sw',['interface Vlan100','private-vlan mapping remove 101']);denied(sim,'a',254);success(sim,'c',254);
    config(sim,'sw',['interface Vlan101','ip address 10.51.0.1 255.255.255.0','no shutdown']);expect(sim.device('sw')!.port('Vlan101')!.operUp).toBe(false);
    config(sim,'sw',['interface Vlan100','private-vlan mapping add 101']);success(sim,'a',254);
  });
  it('keeps stale MAC entries from bypassing a new host role and fails closed on deleted associations',()=>{
    const sim=world();success(sim,'c',4);
    config(sim,'sw',['interface FastEthernet0/4','switchport private-vlan host-association 100 103']);denied(sim,'c',4);success(sim,'d',6);
    config(sim,'sw',['vlan 100','private-vlan association remove 101']);denied(sim,'a',6);success(sim,'c',6);
    config(sim,'sw',['vlan 100','private-vlan association add 101']);success(sim,'a',6);
    config(sim,'sw',['no vlan 101']);denied(sim,'a',6);
  });
  it('does not permit a normal access port to bypass the private domain',()=>{
    const sim=world();config(sim,'sw',['interface FastEthernet0/2','switchport mode access','switchport access vlan 100']);denied(sim,'b',6);denied(sim,'gateway',2);success(sim,'a',6);
  });
  it('prunes a secondary on the trunk without disabling other communities',()=>{
    const sim=world(true);success(sim,'b',6);config(sim,'sw',['interface GigabitEthernet0/1','switchport trunk allowed vlan remove 101']);denied(sim,'b',6);success(sim,'d',6);
  });
  it('retains legitimate DHCP, DAI and source-guard traffic in the shared primary namespace',()=>{
    const sim=world();sim.removeLink('gateway');sim.addDevice({id:'router',type:'router.nf2911',name:'R'});sim.addLink({id:'service',a:{device:'router',port:'GigabitEthernet0/0'},b:{device:'sw',port:'FastEthernet0/6'}});sim.runFor(60*SEC);
    config(sim,'router',['ip dhcp excluded-address 10.50.0.1 10.50.0.20','ip dhcp pool PRIVATE','network 10.50.0.0 255.255.255.0','default-router 10.50.0.6','exit','interface GigabitEthernet0/0','ip address 10.50.0.6 255.255.255.0','no shutdown']);
    config(sim,'sw',['ip dhcp snooping','ip dhcp snooping vlan 100','ip arp inspection vlan 100','interface FastEthernet0/6','ip dhcp snooping trust','ip arp inspection trust','exit','interface FastEthernet0/1','ip verify source','exit','interface FastEthernet0/2','ip verify source']);
    config(sim,'a',['ip address dhcp']);config(sim,'b',['ip address dhcp']);sim.runFor(10*SEC);success(sim,'a',6);success(sim,'b',6);
    const address=sim.device('b')!.port('GigabitEthernet0')!.l3.ipv4!.address;expect(ping(sim,'a',address).text).not.toContain('!');
    const session=sim.cli.open('sw','console');expect(sim.cli.exec(session,'show ip dhcp snooping binding').output).toContain('100');
  });
  it('replays packet paths and configuration changes with exact snapshots',()=>{
    const sim=world(true);success(sim,'c',4);denied(sim,'a',2);config(sim,'remote',['interface FastEthernet0/4','switchport private-vlan host-association 100 103']);denied(sim,'c',4);
    const replay=createReplay(sim.journal(),{traceCapacity:10000});expect(replay.advance(sim.position()).reached).toBe(true);expect(replay.sim.snapshot()).toEqual(sim.snapshot());expect(replay.sim.trace(0).events).toEqual(sim.trace(0).events);
  });
});
