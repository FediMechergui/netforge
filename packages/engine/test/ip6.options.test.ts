import {describe,expect,it} from 'vitest';
import {createPduFactory} from '../src/pdu/factory.js';
import {inspectIpv6Extensions} from '../src/core/ipv6-options.js';
import type {LayerSpec} from '../src/contracts/pdu.js';
import {BOOT_NS,createWorld6} from './ip6.harness.js';
import {SEC} from '../src/contracts/time.js';

const factory=createPduFactory(),meta={origin:'test',born:0};
const packet=(options:number[],destination=false,multicast=false)=>factory.build([{proto:'ipv6',fields:{src:'2001:db8::1',dst:multicast?'ff02::1':'2001:db8::2',nextHeader:destination?60:0}},{proto:destination?'ipv6-dstopts':'ipv6-hopopts',fields:{nextHeader:59,options:Uint8Array.from(options)}}],meta);
describe('P4 IPv6 extension processing',()=>{
  it('accepts padding, Router Alert and skip-unknown options while validating lengths',()=>{
    for(const bytes of [[0],[1,2,0,0],[5,2,0,0],[0x22,2,7,9]]){const pdu=packet(bytes);expect(inspectIpv6Extensions(pdu,pdu.layer('ipv6')!,false)).toBeUndefined();}
    const invalid=packet([5,1,0]);expect(inspectIpv6Extensions(invalid,invalid.layer('ipv6')!,false)).toMatchObject({code:0,pointer:43});
    const truncated=packet([0x22,25]);expect(inspectIpv6Extensions(truncated,truncated.layer('ipv6')!,false)).toMatchObject({code:0,pointer:43});
  });
  it('implements all four unknown-option actions and multicast ICMP exceptions',()=>{
    for(const multicast of [false,true])for(const type of [0x22,0x62,0xa2,0xe2]){
      const pdu=packet([type,0],false,multicast),result=inspectIpv6Extensions(pdu,pdu.layer('ipv6')!,false);
      if(type===0x22)expect(result).toBeUndefined();else if(type===0x62||type===0xe2&&multicast){expect(result).toBeDefined();expect(result!.code).toBeUndefined();}else expect(result).toMatchObject({code:2,pointer:42});
    }
  });
  it('leaves Destination Options to the destination and rejects misplaced Hop-by-Hop headers',()=>{
    const pdu=packet([0x62,0],true);expect(inspectIpv6Extensions(pdu,pdu.layer('ipv6')!,false)).toBeUndefined();expect(inspectIpv6Extensions(pdu,pdu.layer('ipv6')!,true)).toBeDefined();
    const wrong=factory.build([{proto:'ipv6',fields:{src:'2001:db8::1',dst:'2001:db8::2',nextHeader:60}},{proto:'ipv6-dstopts',fields:{nextHeader:0}},{proto:'ipv6-hopopts',fields:{nextHeader:59}}],meta);expect(inspectIpv6Extensions(wrong,wrong.layer('ipv6')!,true)).toMatchObject({code:1,pointer:40});
  });
  it('bounds header chains independently from payload and never walks fragment payload as options',()=>{
    const layers:LayerSpec[]=[{proto:'ipv6',fields:{src:'2001:db8::1',dst:'2001:db8::2',nextHeader:60}},...Array.from({length:17},(_,i):LayerSpec=>({proto:'ipv6-dstopts',fields:{nextHeader:i===16?59:60}}))];
    const pdu=factory.build(layers,meta);expect(inspectIpv6Extensions(pdu,pdu.layer('ipv6')!,true)!.reason).toContain('budget');
    const fragmented=factory.build([{proto:'ipv6',fields:{src:'2001:db8::1',dst:'2001:db8::2',nextHeader:44}},{proto:'ipv6-frag',fields:{nextHeader:60,id:1,offset:8,more:false}},{proto:'payload',fields:{data:Uint8Array.from([0x62,0,1,2,3,4,5,6])}}],meta);expect(inspectIpv6Extensions(fragmented,fragmented.layer('ipv6')!,true)).toBeUndefined();
  });
  it('emits the actual ICMPv6 option pointer and blocks local delivery through a real device',()=>{
    const world=createWorld6();world.add('r','router');world.add('peer','pc');world.link({device:'r',port:'GigabitEthernet0/0'},{device:'peer',port:'GigabitEthernet0'});world.runFor(BOOT_NS);
    world.global('r','ipv6 reassembly');world.iface('r','GigabitEthernet0/0','ipv6 address 2001:db8::2/64','no shutdown');world.iface('peer','GigabitEthernet0','ipv6 address 2001:db8::1/64');world.runFor(3*SEC);
    const pdu=packet([0xa2,0]);world.act('r','test',[{type:'deliver',to:'ipv6',port:'GigabitEthernet0/0',pdu}]);world.runFor(SEC);
    expect(world.kinds('drop').some(e=>e.device==='r'&&e.detail?.includes('option 162'))).toBe(true);
    expect(world.sentBy('r').some(p=>p.get('icmpv6.type')===4&&p.get('icmpv6.code')===2&&p.get('icmpv6.pointer')===42)).toBe(true);
  });
});
