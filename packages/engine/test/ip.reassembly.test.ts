import {describe,expect,it} from 'vitest';
import {createConfigAst} from '../src/cli/config-ast.js';
import {SEC} from '../src/contracts/time.js';
import type {Pdu} from '../src/contracts/pdu.js';
import {splitIpv4} from '../src/core/ipv4-fragments.js';
import {IpFragmentReceiver,IP_REASSEMBLY_TIMER,fragmentSettings} from '../src/protocols/ip-fragments.js';
import {makeHarness} from './arp.harness.js';

const port='GigabitEthernet0/0';
function fixture(family:4|6){
  const h=makeHarness({kind:'router',ports:[{id:port,mac:'02:00:00:00:00:01',address:'192.0.2.2'}]});
  h.ctx.config.apply([], family===4?['ip','fragmentation']:['ipv6','reassembly'],false);
  const receiver=new IpFragmentReceiver(family);receiver.configure(h.ctx);
  return {...h,receiver,receive:(pdu:Pdu)=>receiver.receive(h.ctx,pdu,pdu.layer(family===4?'ipv4':'ipv6')!,port)!};
}
function udp4(h:ReturnType<typeof fixture>,id=47){return h.build([{proto:'ipv4',fields:{src:'192.0.2.1',dst:'192.0.2.2',protocol:17,id}},{proto:'udp',fields:{srcPort:41000,dstPort:6000}},{proto:'payload',fields:{data:Uint8Array.from({length:3100},(_,i)=>i%251)}}]);}
function udp6(h:ReturnType<typeof fixture>){return h.build([{proto:'ipv6',fields:{src:'2001:db8::1',dst:'2001:db8::2',nextHeader:17}},{proto:'udp',fields:{srcPort:41000,dstPort:6000}},{proto:'payload',fields:{data:Uint8Array.from({length:136},(_,i)=>i)}}]);}
function fragment6(h:ReturnType<typeof fixture>,payload:Uint8Array,offset:number,more:boolean,id=71,nextHeader=17){return h.build([{proto:'ipv6',fields:{src:'2001:db8::1',dst:'2001:db8::2',nextHeader:44}},{proto:'ipv6-frag',fields:{nextHeader,id,offset,more}},{proto:'payload',fields:{data:payload}}]);}

describe('P4 destination reassembly',()=>{
  it('reads canonical grouped configuration and round-trips independent enable and overlap settings',()=>{
    const config=createConfigAst();
    for(const line of [['ip','fragmentation','overlap','last'],['ip','fragmentation'],['ipv6','reassembly']])config.apply([],line,false);
    expect(fragmentSettings(config,4)).toEqual({enabled:true,overlap:'last'});expect(fragmentSettings(config,6).enabled).toBe(true);
    config.apply([], ['ip','fragmentation','overlap','first'],false);expect(fragmentSettings(config,4)).toEqual({enabled:true,overlap:'first'});
    config.apply([], ['ip','fragmentation','overlap'],true);expect(fragmentSettings(config,4)).toEqual({enabled:true,overlap:'drop'});
    config.apply([], ['ip','fragmentation'],true);expect(fragmentSettings(config,4).enabled).toBe(false);
  });
  it('delivers exactly one complete datagram with original payload and valid UDP checksum after out-of-order arrival',()=>{
    const h=fixture(4),original=udp4(h),pieces=splitIpv4(original,1500).map(spec=>h.build(spec));
    expect(h.receive(pieces[2]!).packet).toBeUndefined();expect(h.receive(pieces[0]!).packet).toBeUndefined();
    const result=h.receive(pieces[1]!);expect(result.packet!.bytes).toEqual(original.bytes);expect(result.packet!.get('udp.checksumValid')).toBe(true);expect(result.packet!.meta.parent).toBe(pieces[0]!.id);
    expect(result.actions).toContainEqual({type:'cancelTimer',key:IP_REASSEMBLY_TIMER});expect(h.receiver.snapshot()).toMatchObject({completed:1,bufferBytes:0,contexts:[]});
  });
  it('times out once at the first arrival deadline and quotes the first fragment for ICMP',()=>{
    const h=fixture(4),first=h.build(splitIpv4(udp4(h),1500)[0]!);h.setNow(7*SEC);
    expect(h.receive(first).actions).toContainEqual({type:'timer',key:IP_REASSEMBLY_TIMER,delay:60*SEC});
    h.setNow(66*SEC);expect(h.receive(first).actions.some(a=>a.type==='timer')).toBe(false);h.setNow(67*SEC);
    const expired=h.receiver.timer(h.ctx,IP_REASSEMBLY_TIMER);expect(expired).toContainEqual({type:'request',to:'icmpv4',req:{kind:'icmp.error',original:first,type:11,code:1,inPort:port}});expect(h.receiver.snapshot()).toMatchObject({bufferBytes:0,expired:1,duplicates:1});
    expect(h.receiver.timer(h.ctx,IP_REASSEMBLY_TIMER).some(a=>a.type==='request')).toBe(false);
  });
  it('expires missing-first assemblies without generating an ICMP error',()=>{
    const h=fixture(4),last=h.build(splitIpv4(udp4(h),1500)[2]!);h.receive(last);h.setNow(60*SEC);
    expect(h.receiver.timer(h.ctx,IP_REASSEMBLY_TIMER).some(a=>a.type==='request')).toBe(false);
  });
  it('keeps IPv6 atomic fragments independent from incomplete packets with the same ID',()=>{
    const h=fixture(6),whole=udp6(h),data=whole.bytes.slice(40),first=fragment6(h,data.slice(0,64),0,true),last=fragment6(h,data.slice(64),8,false);
    h.receive(first);const atomic=h.receive(fragment6(h,data,0,false));expect(atomic.packet!.bytes).toEqual(whole.bytes);expect(h.receiver.snapshot()!.contexts).toHaveLength(1);
    expect(h.receive(last).packet!.bytes).toEqual(whole.bytes);expect(h.receiver.snapshot()).toMatchObject({completed:1,contexts:[]});
  });
  it('discards an entire IPv6 datagram on duplicate/overlap and cannot revive it with later pieces',()=>{
    const h=fixture(6),data=udp6(h).bytes.slice(40),first=fragment6(h,data.slice(0,64),0,true);h.receive(first);
    expect(h.receive(first).actions.some(a=>a.type==='drop'&&a.detail?.includes('Overlapping'))).toBe(true);
    expect(h.receive(fragment6(h,data.slice(64),8,false)).packet).toBeUndefined();expect(h.receiver.snapshot()).toMatchObject({completed:0,bufferBytes:0,overlaps:1});
    h.setNow(60*SEC);expect(h.receiver.timer(h.ctx,IP_REASSEMBLY_TIMER).some(a=>a.type==='request')).toBe(false);
  });
  it('requires the complete first IPv6 header chain and refuses fragmented ND, including atomic ND',()=>{
    const h=fixture(6),short=fragment6(h,new Uint8Array(8),0,true,81,6);expect(h.receive(short).actions.some(a=>a.type==='drop'&&a.detail?.includes('complete supported header chain'))).toBe(true);
    const nd=h.build([{proto:'ipv6',fields:{src:'2001:db8::1',dst:'2001:db8::2',nextHeader:58}},{proto:'icmpv6',fields:{type:133,code:0}}]);
    expect(h.receive(fragment6(h,nd.bytes.slice(40),0,false,82,58)).actions.some(a=>a.type==='drop'&&a.detail?.includes('Neighbor Discovery'))).toBe(true);
    expect(h.receive(fragment6(h,new Uint8Array(0),0,false,83,59)).packet!.get('ipv6.nextHeader')).toBe(59);
  });
  it('clears pending buffers and cancels expiration when disabled or its overlap policy changes',()=>{
    const h=fixture(4);h.receive(h.build(splitIpv4(udp4(h),1500)[0]!));
    h.ctx.config.apply([], ['ip','fragmentation','overlap','first'],false);expect(h.receiver.configure(h.ctx)).toEqual([{type:'cancelTimer',key:IP_REASSEMBLY_TIMER}]);expect(h.receiver.snapshot()).toMatchObject({overlap:'first',bufferBytes:0,contexts:[]});
    h.ctx.config.apply([], ['ip','fragmentation'],true);h.receiver.configure(h.ctx);expect(h.receiver.snapshot()).toBeUndefined();expect(h.receive(udp4(h))).toBeUndefined();
  });
  it('preserves congestion marks and refuses mixed Not-ECT and ECN-capable fragments',()=>{
    const run=(firstEcn:number,laterEcn:number)=>{const h=fixture(4),pieces=splitIpv4(udp4(h),1500).map(spec=>h.build(spec));
      pieces.forEach((p,i)=>h.ctx.mutate(p,'ipv4.ecn',i===0?firstEcn:laterEcn,'Other','test congestion'));
      const results=pieces.map(p=>h.receive(p));return {h,results};};
    const marked=run(2,3);expect(marked.results.at(-1)!.packet!.get('ipv4.ecn')).toBe(3);expect(marked.results.at(-1)!.packet!.get('udp.checksumValid')).toBe(true);
    const mixed=run(0,3);expect(mixed.results.every(r=>r.packet===undefined)).toBe(true);expect(mixed.results.flatMap(r=>r.actions).some(a=>a.type==='drop'&&a.detail?.includes('Not-ECT'))).toBe(true);
  });
  it('removes the Fragment header and relinks an existing Hop-by-Hop header without changing its options',()=>{
    const h=fixture(6),whole=h.build([{proto:'ipv6',fields:{src:'2001:db8::1',dst:'2001:db8::2',nextHeader:0}},{proto:'ipv6-hopopts',fields:{nextHeader:17,options:Uint8Array.from([1,4,0,0,0,0])}},{proto:'udp',fields:{srcPort:41000,dstPort:6000}},{proto:'payload',fields:{data:new Uint8Array(136).fill(42)}}]),payload=whole.bytes.slice(48);
    const fragment=(offset:number,more:boolean,data:Uint8Array)=>h.build([{proto:'ipv6',fields:{src:'2001:db8::1',dst:'2001:db8::2',nextHeader:0}},{proto:'ipv6-hopopts',fields:{nextHeader:44,options:Uint8Array.from([1,4,0,0,0,0])}},{proto:'ipv6-frag',fields:{nextHeader:17,id:91,offset,more}},{proto:'payload',fields:{data}}]);
    h.receive(fragment(8,false,payload.slice(64)));const result=h.receive(fragment(0,true,payload.slice(0,64)));
    expect(result.packet!.bytes).toEqual(whole.bytes);expect(result.packet!.get('udp.checksumValid')).toBe(true);
  });
});
