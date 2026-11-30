import {describe,expect,it} from 'vitest';
import {createPduFactory} from '../src/pdu/factory.js';
import {copiedIpv4Options,splitIpv4,ipv4HeaderFields} from '../src/core/ipv4-fragments.js';
import {IpReassembler} from '../src/core/ip-reassembly.js';
import type {LayerView} from '../src/contracts/pdu.js';

const factory=createPduFactory(),meta={born:0,origin:'test'};
const packet=(options?:Uint8Array,flags=0)=>factory.build([{proto:'ipv4',fields:{src:'192.0.2.1',dst:'198.51.100.2',protocol:17,id:47,flags,...(options?{options}:{})}},{proto:'udp',fields:{srcPort:40000,dstPort:53}},{proto:'payload',fields:{data:Uint8Array.from({length:3199},(_,i)=>i%251)}}],meta);
describe('IP fragment wire images and capture decoding',()=>{
  it('splits exact 8-byte boundaries and recovers original payload and transport checksum out of order',()=>{
    const original=packet(),fragments=splitIpv4(original,1500).map(layers=>factory.build(layers,meta));
    expect(fragments.map(p=>[p.get('ipv4.totalLength'),p.get('ipv4.fragOffset'),p.get('ipv4.flags')])).toEqual([[1500,0,1],[1500,185,1],[267,370,0]]);
    expect(fragments[0]!.get('udp.srcPort')).toBe(40000);expect(fragments[0]!.get('udp.checksumValid')).toBeUndefined();expect(fragments[0]!.layer('udp')!.error).toBeUndefined();expect(fragments[0]!.layer('dns')).toBeUndefined();
    expect(fragments[1]!.layer('udp')).toBeUndefined();expect(fragments.every(p=>p.get('ipv4.checksumValid')===true)).toBe(true);
    const reassembly=new IpReassembler<LayerView>();let rebuilt;
    for(const pdu of [fragments[2]!,fragments[0]!,fragments[1]!]){const ip=pdu.layer('ipv4')!,offset=Number(ip.fields.fragOffset)*8,result=reassembly.accept({key:'udp:47',signature:'udp',offset,more:(Number(ip.fields.flags)&1)!==0,data:pdu.bytes.slice(ip.headerLength),maxLength:65535-ip.headerLength,...(offset===0?{first:ip}:{})},0);if(result.status==='complete')rebuilt=factory.build([{proto:'ipv4',fields:{...ipv4HeaderFields(result.first!),flags:0,fragOffset:0}},{proto:'payload',fields:{data:result.data!}}],meta);}
    expect(rebuilt!.bytes).toEqual(original.bytes);expect(rebuilt!.get('udp.checksumValid')).toBe(true);
  });
  it('re-fragments an existing fragment with absolute offsets and preserves the original more bit',()=>{
    const pieces=splitIpv4(packet(),1500).map(layers=>factory.build(layers,meta)),again=splitIpv4(pieces[1]!,620).map(layers=>factory.build(layers,meta));
    expect(again.map(p=>p.get('ipv4.fragOffset'))).toEqual([185,260,335]);expect(again.map(p=>p.get('ipv4.flags'))).toEqual([1,1,1]);expect(again.map(p=>p.get('ipv4.totalLength'))).toEqual([620,620,300]);
  });
  it('copies only copy-bit options to later fragments and retains opaque options on header mutation',()=>{
    const options=Uint8Array.from([0x88,4,7,9,0x44,4,3,5]),original=packet(options),pieces=splitIpv4(original,100).map(layers=>factory.build(layers,meta));
    expect(pieces[0]!.get('ipv4.options')).toEqual(options);expect(pieces[1]!.get('ipv4.options')).toEqual(Uint8Array.from([0x88,4,7,9]));expect(pieces[0]!.get('ipv4.ihl')).toBe(7);expect(pieces[1]!.get('ipv4.ihl')).toBe(6);
    original.mutate({now:0,device:'test'},'ipv4.ttl',9,'TtlDecrement');expect(original.get('ipv4.options')).toEqual(options);expect(original.get('ipv4.checksumValid')).toBe(true);
    expect(()=>copiedIpv4Options(Uint8Array.from([0x88,8,1,2]))).toThrow('Malformed');expect(()=>splitIpv4(packet(undefined,2),1500)).toThrow("Don't Fragment");
  });
  it('parses transport headers only on the first IPv6 fragment and defers checksum verification',()=>{
    const whole=factory.build([{proto:'ipv6',fields:{src:'2001:db8::1',dst:'2001:db8::2',nextHeader:6}},{proto:'tcp',fields:{srcPort:42000,dstPort:80,flags:'PA',seq:10}},{proto:'payload',fields:{data:new TextEncoder().encode('GET / HTTP/1.0\r\n\r\n'+'x'.repeat(200))}}],meta),payload=whole.bytes.slice(40);
    const fragment=(offset:number,more:boolean,data:Uint8Array)=>factory.build([{proto:'ipv6',fields:{src:'2001:db8::1',dst:'2001:db8::2',nextHeader:44}},{proto:'ipv6-frag',fields:{nextHeader:6,id:7,offset,more}},{proto:'payload',fields:{data}}],meta);
    const first=fragment(0,true,payload.slice(0,64)),later=fragment(8,false,payload.slice(64));expect(first.get('tcp.dstPort')).toBe(80);expect(first.get('tcp.checksumValid')).toBeUndefined();expect(first.layer('http')).toBeUndefined();expect(later.layer('tcp')).toBeUndefined();
    const atomic=fragment(0,false,payload);expect(atomic.get('tcp.checksumValid')).toBe(true);expect(atomic.layer('http')).toBeDefined();
  });
  it('does not report an incomplete ICMP checksum as bad',()=>{
    const original=factory.build([{proto:'ipv4',fields:{src:'192.0.2.1',dst:'192.0.2.2',protocol:1}},{proto:'icmpv4',fields:{type:8,id:3,seq:1}},{proto:'payload',fields:{data:new Uint8Array(1500)}}],meta);
    const first=factory.build(splitIpv4(original,1500)[0]!,meta);expect(first.get('icmpv4.id')).toBe(3);expect(first.get('icmpv4.checksumValid')).toBeUndefined();
  });
});
