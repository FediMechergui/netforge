import {describe,expect,it} from 'vitest';
import {IpReassembler,IP_REASSEMBLY_LIMITS,type FragmentInput} from '../src/core/ip-reassembly.js';
import {SEC} from '../src/contracts/time.js';

const piece=(offset:number,length:number,more=true,fill=offset/8):FragmentInput<string>=>({key:'4:a>b:17:1',signature:'udp',offset,more,data:new Uint8Array(length).fill(fill),maxLength:65515,...(offset===0?{first:'original header'}:{})});
describe('bounded IP fragment reassembly',()=>{
  it('reassembles out of order only when the first header, final length and every byte are present',()=>{
    const r=new IpReassembler<string>();expect(r.accept(piece(16,5,false),0).status).toBe('pending');expect(r.accept(piece(0,8),SEC).status).toBe('pending');
    expect(r.snapshot().contexts[0]).toMatchObject({bytes:13,length:21,first:true});expect(r.nextExpiry()).toBe(60*SEC);
    const result=r.accept(piece(8,8),2*SEC);expect(result.status).toBe('complete');expect(result.first).toBe('original header');expect([...result.data!]).toEqual([...Array(8).fill(0),...Array(8).fill(1),...Array(5).fill(2)]);expect(r.snapshot().bufferBytes).toBe(0);expect(r.nextExpiry()).toBeUndefined();
  });
  it('ignores exact IPv4 duplicates without extending lifetime and expires missing pieces',()=>{
    const r=new IpReassembler<string>();r.accept(piece(0,8),0);expect(r.accept(piece(0,8),59*SEC).status).toBe('duplicate');expect(r.nextExpiry()).toBe(60*SEC);expect(r.expire(60*SEC)).toEqual([{key:'4:a>b:17:1',first:'original header',blocked:false}]);expect(r.snapshot().bufferBytes).toBe(0);
    expect(()=>r.expire(SEC)).toThrow('backwards');
  });
  it('rejects overlapping IPv6 fragments including duplicates and holds a bounded tombstone',()=>{
    const r=new IpReassembler<string>('drop','drop');r.accept(piece(0,16),0);expect(r.accept(piece(0,16),1).status).toBe('dropped');expect(r.snapshot().bufferBytes).toBe(0);
    expect(r.accept(piece(16,4,false),2).reason).toContain('Overlapping');expect(r.snapshot().contexts).toHaveLength(1);expect(r.expire(60*SEC)).toEqual([{key:'4:a>b:17:1',blocked:true}]);
    expect(r.accept(piece(0,8),61*SEC).status).toBe('pending');
  });
  it.each(['first','last'] as const)('makes the explicit IPv4 %s overlap policy reproducible',policy=>{
    const r=new IpReassembler<string>(policy);r.accept(piece(0,16,true,1),0);r.accept(piece(8,16,true,9),1);const result=r.accept(piece(24,1,false,7),2);expect(result.status).toBe('complete');expect([...result.data!.slice(8,16)]).toEqual(Array(8).fill(policy==='first'?1:9));expect(r.snapshot().overlaps).toBe(1);
  });
  it('does not confuse a repeated byte pattern with an identical fragment',()=>{
    const r=new IpReassembler<string>();r.accept(piece(0,16,true,1),0);expect(r.accept(piece(8,8,true,1),1).status).toBe('dropped');
  });
  it('bounds allocation, context count and fragment count, and frees buffers on refusal',()=>{
    const r=new IpReassembler<string>('drop','ignore',{...IP_REASSEMBLY_LIMITS,contexts:2,bufferBytes:64,fragments:2});r.accept(piece(0,8),0);expect(r.accept({...piece(0,8),key:'second'},0).status).toBe('pending');expect(r.accept({...piece(0,8),key:'third'},0).reason).toContain('context limit');
    expect(r.accept(piece(24,16),1).reason).toContain('byte budget');expect(r.snapshot().bufferBytes).toBe(16);r.forget('second');expect(r.snapshot().bufferBytes).toBe(0);r.clear();expect(r.snapshot().contexts).toHaveLength(0);
    r.accept(piece(0,8),2);r.accept(piece(8,8),3);expect(r.accept(piece(16,8),4).reason).toContain('fragment limit');expect(r.snapshot().bufferBytes).toBe(0);
  });
  it('rejects malformed offsets, terminal lengths, headers and oversized datagrams before completion',()=>{
    for(const invalid of [{...piece(0,8),offset:1},{...piece(0,7)},{...piece(0,8),first:undefined},{...piece(65528,8)},{...piece(0,8),data:new Uint8Array(0)}])expect(new IpReassembler<string>().accept(invalid,0).status).toBe('dropped');
    const r=new IpReassembler<string>();r.accept(piece(16,8),0);expect(r.accept(piece(8,4,false),1).reason).toContain('length');
    const s=new IpReassembler<string>();s.accept(piece(0,8),0);expect(s.accept({...piece(8,8),signature:'tcp'},1).reason).toContain('headers');
    const t=new IpReassembler<string>();t.accept(piece(24,5,false),0);expect(t.accept({...piece(0,8),maxLength:24},1).reason).toContain('length');
  });
  it('reports expired contexts with the next arrival and copies incoming byte arrays',()=>{
    const r=new IpReassembler<string>(),first=piece(0,8);r.accept(first,0);first.data.fill(8);const last=r.accept(piece(8,1,false),SEC);expect([...last.data!.slice(0,8)]).toEqual(Array(8).fill(0));
    r.accept(piece(0,8),2*SEC);const next=r.accept({...piece(0,8),key:'new'},63*SEC);expect(next.expired).toHaveLength(1);expect(r.snapshot().contexts.map(c=>c.key)).toEqual(['new']);
  });
});
