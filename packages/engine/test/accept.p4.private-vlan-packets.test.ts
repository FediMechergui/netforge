import {describe,expect,it} from 'vitest';
import type {Simulation} from '../src/contracts/simulation.js';
import type {LayerSpec} from '../src/contracts/pdu.js';
import {SEC} from '../src/contracts/time.js';
import {createStagedSimulation} from './staged.world.js';
import {INJECTED_TAG,INJECTOR_HOST_TYPE,injectFrames,withInjector} from './inject.js';
import {ofKind,ping} from './sim.harness.js';
const config=(sim:Simulation,id:string,lines:string[])=>{const r=sim.configure(id,lines);expect(r.ok,JSON.stringify(r.lines.filter(l=>!l.ok))).toBe(true);};
const domain=['vlan 101','private-vlan isolated','exit','vlan 102','private-vlan community','exit','vlan 100','private-vlan primary','private-vlan association 101,102','exit'];

function wireTags(sim:Simulation,device:string){const tags:unknown[]=[];sim.onTrace(e=>{if(e.kind==='frameRx'&&e.device===device&&e.port.startsWith('GigabitEthernet')){const p=sim.pdu(e.pdu.id);if(p?.layer('ipv4'))tags.push(p.layer('dot1q')?.fields.vid);}});return tags;}
function injected(){
  const sim=createStagedSimulation({stage:'P3c',seed:75,factories:withInjector()});sim.addDevice({id:'sw',type:'switch.nfc2960',name:'SW'});
  const names=['a','b','c','d','gateway'];names.forEach((id,i)=>{sim.addDevice({id,type:INJECTOR_HOST_TYPE,name:id});sim.addLink({id,a:{device:id,port:'GigabitEthernet0'},b:{device:'sw',port:`FastEthernet0/${i+1}`}});});sim.runFor(60*SEC);config(sim,'sw',domain);
  names.forEach((id,i)=>config(sim,'sw',[`interface FastEthernet0/${i+1}`,`switchport mode private-vlan ${id==='gateway'?'promiscuous':'host'}`,id==='gateway'?'switchport private-vlan mapping 100 101,102':`switchport private-vlan host-association 100 ${i<2?101:102}`,'spanning-tree portfast']));sim.runFor(SEC);
  const mac=(id:string)=>sim.device(id)!.port('GigabitEthernet0')!.mac!;
  const send=(from:string,dst:string,tags:number[]=[])=>{const cursor=sim.trace(0).next;const layers:LayerSpec[]=[{proto:'ethernet',fields:{src:mac(from),dst,type:tags.length?0x8100:0x0800}},...tags.map(vid=>({proto:'dot1q',fields:{vid}})),{proto:'ipv4',fields:{src:'10.1.1.1',dst:'10.1.1.2',protocol:17,ttl:64}},{proto:'udp',fields:{srcPort:5000,dstPort:5001}},{proto:'payload',fields:{data:new Uint8Array([1,2,3])}}];injectFrames(sim,{from,port:'GigabitEthernet0',frames:[layers],spacingNs:0});sim.runFor(SEC);const ev=sim.trace(cursor).events;return {ev,targets:[...new Set(ofKind(ev,'frameRx').filter(e=>e.device!=='sw'&&e.pdu.tag===INJECTED_TAG).map(e=>e.device))].sort()};};
  return {sim,mac,send};
}
describe('Private VLAN packet isolation and boundary translation',()=>{
  it('filters broadcasts, unknown unicast, multicast and learned unicast by the same private role',()=>{
    const {send,mac}=injected();
    for(const dst of ['ff:ff:ff:ff:ff:ff','01:00:5e:00:00:01','02:00:00:ff:ff:ff']){
      expect(send('a',dst).targets).toEqual(['gateway']);expect(send('c',dst).targets).toEqual(['d','gateway']);expect(send('gateway',dst).targets).toEqual(['a','b','c','d']);
    }
    send('b','ff:ff:ff:ff:ff:ff');const blocked=send('a',mac('b'));expect(blocked.targets).toEqual([]);expect(ofKind(blocked.ev,'drop').some(e=>e.reason==='vlan-filtered')).toBe(true);
    send('d','ff:ff:ff:ff:ff:ff');expect(send('c',mac('d')).targets).toEqual(['d']);
  });
  it('rejects single and double tagged host attempts without learning their source',()=>{
    const {sim,send,mac}=injected();for(const tags of [[100],[101],[100,102],[0,102]])expect(send('a',mac('gateway'),tags).targets).toEqual([]);
    expect(sim.device('sw')!.tables.cam.rows().some(r=>r.mac===mac('a'))).toBe(false);
  });
  it.each([false,'on','active','desirable','native'] as const)('connects an ordinary downstream VLAN through an isolated trunk (bundle=%s)',kind=>{
    const native=kind==='native',bundle=kind==='native'?false:kind;
    const sim=createStagedSimulation({stage:'P3c',seed:88});for(const id of ['core','edge'])sim.addDevice({id,type:'switch.nfc2960',name:id});
    for(const id of ['a','b','gateway'])sim.addDevice({id,type:'pc.nfpc',name:id});
    sim.addLink({id:'a',a:{device:'a',port:'GigabitEthernet0'},b:{device:'edge',port:'FastEthernet0/1'}});
    sim.addLink({id:'b',a:{device:'b',port:'GigabitEthernet0'},b:{device:'core',port:'FastEthernet0/1'}});
    sim.addLink({id:'g',a:{device:'gateway',port:'GigabitEthernet0'},b:{device:'core',port:'FastEthernet0/2'}});
    for(let i=1;i<=(bundle?2:1);i++)sim.addLink({id:`t${i}`,a:{device:'core',port:`GigabitEthernet0/${i}`},b:{device:'edge',port:`GigabitEthernet0/${i}`}});
    sim.runFor(60*SEC);config(sim,'core',domain);
    config(sim,'core',['interface FastEthernet0/1','switchport mode private-vlan host','switchport private-vlan host-association 100 101','spanning-tree portfast','exit','interface FastEthernet0/2','switchport mode private-vlan promiscuous','switchport private-vlan mapping 100 101,102','spanning-tree portfast']);
    config(sim,'edge',['vlan 101','exit','interface FastEthernet0/1','switchport mode access','switchport access vlan 101','spanning-tree portfast']);
    for(const id of ['core','edge']){
      for(let i=1;i<=(bundle?2:1);i++)config(sim,id,[`interface GigabitEthernet0/${i}`,'switchport mode trunk',...(bundle?[`channel-group 1 mode ${bundle}`]:[])]);
      const iface=bundle?'Port-channel1':'GigabitEthernet0/1';
      config(sim,id,[`interface ${iface}`,...(id==='core'?['switchport mode private-vlan trunk secondary','switchport private-vlan association trunk 100 101','switchport private-vlan trunk allowed vlan 100']:['switchport trunk allowed vlan 101']),...(native?[id==='core'?'switchport private-vlan trunk native vlan 101':'switchport trunk native vlan 101']:[])]);
    }
    ['gateway','a','b'].forEach((id,i)=>config(sim,id,[`ip address 10.80.0.${i+1} 255.255.255.0`]));sim.runFor(60*SEC);
    const tags=wireTags(sim,'edge');
    expect(ping(sim,'a','10.80.0.1').text).toContain('!!!!!');expect(ping(sim,'gateway','10.80.0.2').text).toContain('!!!!!');expect(ping(sim,'a','10.80.0.3').text).not.toContain('!');
    expect(tags.length).toBeGreaterThan(0);expect(tags.every(v=>v===(native?undefined:101))).toBe(true);
  });
  it('translates host secondary traffic onto a router primary dot1q subinterface',()=>{
    const sim=createStagedSimulation({stage:'P3c',seed:99});sim.addDevice({id:'s',type:'switch.nfc2960',name:'S'});sim.addDevice({id:'r',type:'router.nf2911',name:'R'});sim.addDevice({id:'a',type:'pc.nfpc',name:'A'});
    sim.addLink({id:'a',a:{device:'a',port:'GigabitEthernet0'},b:{device:'s',port:'FastEthernet0/1'}});sim.addLink({id:'r',a:{device:'r',port:'GigabitEthernet0/0'},b:{device:'s',port:'GigabitEthernet0/1'}});sim.runFor(60*SEC);config(sim,'s',domain);
    config(sim,'s',['interface FastEthernet0/1','switchport mode private-vlan host','switchport private-vlan host-association 100 101','spanning-tree portfast','exit','interface GigabitEthernet0/1','switchport mode private-vlan trunk promiscuous','switchport private-vlan mapping trunk 100 101,102','switchport private-vlan trunk allowed vlan 100']);
    config(sim,'r',['interface GigabitEthernet0/0','no shutdown','exit','interface GigabitEthernet0/0.100','encapsulation dot1q 100','ip address 10.90.0.1 255.255.255.0']);config(sim,'a',['ip address 10.90.0.2 255.255.255.0']);sim.runFor(40*SEC);
    const tags=wireTags(sim,'r');expect(ping(sim,'a','10.90.0.1').text).toContain('!!!!!');expect(tags.length).toBeGreaterThan(0);expect(tags.every(v=>v===100)).toBe(true);
  });
});
