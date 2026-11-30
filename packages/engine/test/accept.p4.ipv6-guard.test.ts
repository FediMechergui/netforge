import {describe,expect,it} from 'vitest';
import type {LayerSpec} from '../src/contracts/pdu.js';
import type {Simulation} from '../src/contracts/simulation.js';
import {SEC} from '../src/contracts/time.js';
import {createStagedSimulation} from './staged.world.js';
import {INJECTED_TAG,INJECTOR_HOST_TYPE,injectFrames,withInjector} from './inject.js';
import {ofKind,ping} from './sim.harness.js';

const fa='FastEthernet0/1',peer='GigabitEthernet0',evilMac='02:00:00:00:00:aa';
const cfg=(sim:Simulation,device:string,lines:string[])=>expect(sim.configure(device,lines).ok,lines.join('\n')).toBe(true);
function world(guard=true){
  const sim=createStagedSimulation({seed:66,stage:'P3c',factories:withInjector()});
  sim.addDevice({id:'sw',type:'switch.nfc2960',name:'SW',startupConfig:[
    'hostname SW','ipv6 nd raguard policy ROUTER',' device-role router','!',
    'ipv6 dhcp guard policy SERVER',' device-role server','!',
    `interface ${fa}`,' switchport mode access',' spanning-tree portfast',...(guard?[' ipv6 nd raguard',' ipv6 dhcp guard']:[]),'!',
    'interface FastEthernet0/2',' switchport mode access',' spanning-tree portfast',' ipv6 nd raguard',' ipv6 dhcp guard','!',
    'interface GigabitEthernet0/1',' switchport mode access',' spanning-tree portfast',' ipv6 nd raguard attach-policy ROUTER',' ipv6 dhcp guard attach-policy SERVER','!','end','',
  ].join('\n')});
  sim.addDevice({id:'rogue',type:INJECTOR_HOST_TYPE,name:'ROGUE'});
  sim.addDevice({id:'pc',type:'pc.nfpc',name:'PC'});
  sim.addDevice({id:'r',type:'router.nf2911',name:'R'});
  for(const [id,from,to] of [['a','rogue',fa],['p','pc','FastEthernet0/2'],['r','r','GigabitEthernet0/1']])sim.addLink({id,a:{device:from!,port:from==='r'?'GigabitEthernet0/0':peer},b:{device:'sw',port:to!}});
  sim.runFor(60*SEC);
  cfg(sim,'r',['ipv6 unicast-routing','ipv6 dhcp pool LAN6','address prefix 2001:db8:6::/64 lifetime 86400 3600','dns-server 2001:db8:6::53','exit','interface GigabitEthernet0/0','ipv6 address 2001:db8:6::1/64','ipv6 dhcp server LAN6','ipv6 nd managed-config-flag','no shutdown']);
  cfg(sim,'pc',['ipv6 autoconfig']);sim.runFor(30*SEC);
  return sim;
}
function frames(kind:'ra'|'server'|'client',extensions=0,fragment=false):LayerSpec[]{
  const upper=kind==='ra'?58:17,bytes=kind==='ra'?new Uint8Array(16):new Uint8Array(12);
  if(kind==='ra'){bytes[0]=134;bytes[6]=7;bytes[7]=8;}else{bytes[0]=2;bytes[1]=kind==='server'?35:34;bytes[2]=2;bytes[3]=kind==='server'?34:35;bytes[5]=12;bytes[8]=kind==='server'?7:1;}
  let payload=bytes,next=upper;
  if(extensions){const data=new Uint8Array(extensions*8+bytes.length);for(let i=0;i<extensions;i++)data[i*8]=i===extensions-1?upper:60;data.set(bytes,extensions*8);payload=data;next=60;}
  if(fragment){const data=new Uint8Array(payload.length+8);data[0]=next;data[3]=1;data[7]=3;data.set(payload,8);payload=data;next=44;}
  return [{proto:'ethernet',fields:{src:evilMac,dst:'33:33:00:00:00:01',type:0x86dd}},{proto:'ipv6',fields:{src:'fe80::bad',dst:'ff02::1',hopLimit:255,nextHeader:next}},{proto:'payload',fields:{data:payload}}];
}
const inject=(sim:Simulation,packets:LayerSpec[][])=>{const start=sim.trace(0).next;injectFrames(sim,{from:'rogue',port:peer,frames:packets,spacingNs:0});sim.runFor(SEC);return sim.trace(start).events;};
const guardDrops=(events:ReturnType<typeof inject>)=>ofKind(events,'drop').filter(e=>e.reason==='ipv6-ra-guard'||e.reason==='dhcpv6-guard');
const rogueRx=(events:ReturnType<typeof inject>)=>ofKind(events,'frameRx').filter(e=>e.device==='pc'&&e.pdu.tag===INJECTED_TAG);

describe('P4 IPv6 first-hop defense on real switch links',()=>{
  it('preserves legitimate RA, DHCPv6 address assignment, ND and echo through guarded ports',()=>{
    const sim=world();
    expect(sim.device('pc')!.port(peer)!.l3.ipv6?.some(a=>a.origin==='dhcpv6'&&a.state==='preferred')).toBe(true);
    expect(ping(sim,'pc','2001:db8:6::1').text).toContain('!!!!!');
    expect(guardDrops(sim.trace(0).events)).toEqual([]);
  });
  it('demonstrates the baseline exposure, then blocks rogue RA/server traffic before forwarding or CAM learning',()=>{
    expect(rogueRx(inject(world(false),[frames('ra'),frames('server')]))).toHaveLength(2);
    const sim=world(),events=inject(sim,[frames('ra'),frames('server'),frames('ra',80),frames('server',80),frames('ra',1,true)]);
    expect(rogueRx(events)).toHaveLength(0);expect(guardDrops(events)).toHaveLength(5);
    expect(guardDrops(events)[0]).toMatchObject({device:'sw',port:fa,reason:'ipv6-ra-guard',rule:{kind:'ipv6-guard',config:{context:[['interface',fa]],line:['ipv6','nd','raguard']}}});
    expect(sim.device('sw')!.tables.cam.find(r=>r.port===fa)).toEqual([]);
    expect(rogueRx(inject(sim,[frames('client')]))).toHaveLength(1);
    const session=sim.cli.open('sw','console');
    expect(sim.cli.exec(session,'show ipv6 nd raguard').output).toContain(`${fa}: default; inspected 6, dropped 3`);
    expect(sim.cli.exec(session,'show ipv6 dhcp guard').output).toContain(`${fa}: default; inspected 3, dropped 2`);
  });
  it('reacts to policy changes, removal and reattachment without stale trust or stale counters',()=>{
    const sim=world();
    cfg(sim,'sw',[`interface ${fa}`,'ipv6 nd raguard attach-policy ROUTER','ipv6 dhcp guard attach-policy SERVER']);
    expect(rogueRx(inject(sim,[frames('ra'),frames('server')]))).toHaveLength(2);
    cfg(sim,'sw',['ipv6 nd raguard policy ROUTER','device-role host']);
    expect(guardDrops(inject(sim,[frames('ra')]))).toHaveLength(1);
    cfg(sim,'sw',[`interface ${fa}`,'no ipv6 nd raguard','no ipv6 dhcp guard']);
    expect(rogueRx(inject(sim,[frames('ra'),frames('server')]))).toHaveLength(2);
    cfg(sim,'sw',[`interface ${fa}`,'ipv6 nd raguard']);
    const session=sim.cli.open('sw','console');
    expect(sim.cli.exec(session,'show ipv6 nd raguard').output).toContain(`${fa}: default; inspected 0, dropped 0`);
    expect(guardDrops(inject(sim,[frames('ra')]))).toHaveLength(1);
  });
  it('produces identical packet decisions and counters for a repeated seeded world',()=>{
    const run=()=>{const sim=world();const trace=inject(sim,[frames('ra',5),frames('server'),frames('client')]);return JSON.stringify([trace,sim.device('sw')!.processes.get('eth-switch')!.stateSnapshot()]);};
    expect(run()).toBe(run());
  });
  it('inspects tagged VLAN traffic and reports the logical Port-channel for bundled ingress',()=>{
    const tagged=world();
    cfg(tagged,'sw',['vlan 10','exit',`interface ${fa}`,'switchport mode trunk','switchport trunk allowed vlan 10','exit','interface FastEthernet0/2','switchport access vlan 10']);tagged.runFor(40*SEC);
    const raw=frames('ra'),packet:LayerSpec[]=[{proto:'ethernet',fields:{...raw[0]!.fields,type:0x8100}},{proto:'dot1q',fields:{vid:10,type:0x86dd}},...raw.slice(1)];
    const taggedEvents=inject(tagged,[packet]);expect(guardDrops(taggedEvents),JSON.stringify(ofKind(taggedEvents,'drop'))).toMatchObject([{reason:'ipv6-ra-guard'}]);
    const bundle=world();
    cfg(bundle,'sw',[`interface ${fa}`,'no ipv6 nd raguard','no ipv6 dhcp guard','channel-group 1 mode on','exit','interface Port-channel1','ipv6 nd raguard','ipv6 dhcp guard']);bundle.runFor(40*SEC);
    expect(guardDrops(inject(bundle,[frames('ra')]))).toMatchObject([{rule:{iface:'Port-channel1'}}]);
  });
});
