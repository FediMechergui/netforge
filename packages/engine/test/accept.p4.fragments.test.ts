import {describe,expect,it} from 'vitest';
import {SEC} from '../src/contracts/time.js';
import {createStagedSimulation} from './staged.world.js';
import {startup} from './ospf.harness.js';
import {BOOT_NS,createWorld6,recorder} from './ip6.harness.js';

function path(){
  const sim=createStagedSimulation({seed:4747,stage:'P3c'});
  sim.addDevice({id:'source',name:'SOURCE',type:'dcswitch.nfn9k-48',startupConfig:startup([['ip routing'],['ip fragmentation'],['interface Ethernet1/1',' no switchport',' ip address 10.1.0.1 255.255.255.0',' no shutdown'],['ip route 10.2.0.0 255.255.255.0 10.1.0.2']])});
  sim.addDevice({id:'edge',name:'EDGE',type:'dcswitch.nfn9k-48',startupConfig:startup([['ip routing'],['ip fragmentation'],['interface Ethernet1/1',' no switchport',' ip address 10.1.0.2 255.255.255.0',' no shutdown'],['interface Ethernet1/2',' no switchport',' ip address 10.2.0.1 255.255.255.0',' ip mtu 620',' no shutdown']])});
  sim.addDevice({id:'target',name:'TARGET',type:'router.nf2911',startupConfig:startup([['ip fragmentation'],['interface GigabitEthernet0/0',' ip address 10.2.0.2 255.255.255.0',' no shutdown'],['ip route 10.1.0.0 255.255.255.0 10.2.0.1']])});
  sim.addLink({a:{device:'source',port:'Ethernet1/1'},b:{device:'edge',port:'Ethernet1/1'}});sim.addLink({a:{device:'edge',port:'Ethernet1/2'},b:{device:'target',port:'GigabitEthernet0/0'}});sim.runFor(100*SEC);
  return sim;
}
describe('P4 fragmentation through real devices',()=>{
  it('fragments at a routed egress and returns a complete echo across differently sized links',()=>{
    const sim=path(),session=sim.cli.open('source','console'),cursor=sim.trace(0).next;
    expect(sim.cli.exec(session,'ping 10.2.0.2 size 3200 repeat 2').error).toBeUndefined();sim.runFor(8*SEC);
    const events=sim.trace(cursor).events,received=events.filter(e=>e.kind==='frameRx'&&e.device==='target').flatMap(e=>e.kind==='frameRx'?[sim.pdu(e.pdu.id)!]:[]).filter(p=>p.get('ipv4.src')==='10.1.0.1');
    expect(received.length).toBeGreaterThan(5);expect(received.every(p=>Number(p.get('ipv4.totalLength'))<=620)).toBe(true);expect(received.some(p=>Number(p.get('ipv4.fragOffset'))>0)).toBe(true);
    const output=events.filter(e=>e.kind==='cliOutput').map(e=>e.text).join('');expect(output).toContain('!!');expect(output).toContain('Sent 2, received 2');
    const targetSession=sim.cli.open('target','console');expect(sim.cli.exec(targetSession,'show ip reassembly').output).toContain('Completed: 2');expect(sim.cli.exec(targetSession,'show ip reassembly').output).toContain('buffered bytes: 0');
    const dfCursor=sim.trace(0).next;expect(sim.cli.exec(session,'ping 10.2.0.2 size 3200 df-bit repeat 1').error).toBeUndefined();sim.runFor(5*SEC);
    expect(sim.trace(dfCursor).events.some(e=>e.kind==='drop'&&e.device==='edge'&&e.reason==='mtu-exceeded'&&e.detail?.includes("Don't Fragment"))).toBe(true);
  });
  it('uses real CLI configuration, replaces overlap policy and restores the historical default on removal',()=>{
    const sim=path(),session=sim.cli.open('target','console');
    const cmd=(line:string)=>{const result=sim.cli.exec(session,line);expect(result.error,`${line}: ${result.output}`).toBeUndefined();return result.output;};
    cmd('enable');cmd('configure terminal');cmd('ip fragmentation overlap first');cmd('ip fragmentation overlap last');cmd('ipv6 reassembly');cmd('end');
    const running=cmd('show running-config');expect(running).toContain('ip fragmentation overlap last');expect(running).not.toContain('overlap first');expect(cmd('show ip reassembly')).toContain('Overlap policy: last');expect(cmd('show ipv6 reassembly')).toContain('Overlap policy: drop');
    cmd('configure terminal');cmd('no ip fragmentation overlap');cmd('no ip fragmentation');cmd('no ipv6 reassembly');cmd('end');expect(cmd('show ip reassembly')).toContain('disabled');expect(cmd('show ipv6 reassembly')).toContain('disabled');
  });
  it('assembles IPv6 fragments in the destination daemon before any transport delivery',()=>{
    const transport=recorder('udp'),world=createWorld6({extra:{udp:()=>transport},routerProcesses:['udp']});world.add('r','router');world.add('peer','pc');world.link({device:'r',port:'GigabitEthernet0/0'},{device:'peer',port:'GigabitEthernet0'});world.runFor(BOOT_NS);
    world.global('r','ipv6 reassembly');world.iface('r','GigabitEthernet0/0','ipv6 address 2001:db8::2/64','no shutdown');world.runFor(3*SEC);
    const whole=world.build([{proto:'ipv6',fields:{src:'2001:db8::1',dst:'2001:db8::2',nextHeader:17}},{proto:'udp',fields:{srcPort:41000,dstPort:6000}},{proto:'payload',fields:{data:new Uint8Array(256).fill(13)}}]),payload=whole.bytes.slice(40);
    const send=(offset:number,more:boolean,data:Uint8Array)=>world.act('r','test',[{type:'deliver',to:'ipv6',port:'GigabitEthernet0/0',pdu:world.build([{proto:'ipv6',fields:{src:'2001:db8::1',dst:'2001:db8::2',nextHeader:44}},{proto:'ipv6-frag',fields:{id:21,nextHeader:17,offset,more}},{proto:'payload',fields:{data}}])}]);
    send(16,false,payload.slice(128));world.runFor(0);expect(transport.pdus).toHaveLength(0);send(0,true,payload.slice(0,128));world.runFor(0);
    expect(transport.pdus).toHaveLength(1);expect(transport.pdus[0]!.bytes).toEqual(whole.bytes);expect(transport.pdus[0]!.get('udp.checksumValid')).toBe(true);
  });
});
