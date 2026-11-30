import {describe,expect,it} from 'vitest';
import {parseConfigText} from '../src/cli/config-ast.js';
import type {FieldValue} from '../src/contracts/pdu.js';
import {SEC} from '../src/contracts/time.js';
import {solicitedNodeMulticast} from '../src/core/addr6.js';
import {createPduFactory} from '../src/pdu/factory.js';
import {NdInspector,ND_BINDING_LIMIT,ND_BINDING_LIFETIME,readNdInspection,type NdBinding} from '../src/protocols/l2/nd-inspection.js';

const factory=createPduFactory(),meta={origin:'test',born:0},port='FastEthernet0/1',other='FastEthernet0/2',mac='02:00:00:00:00:10',address='2001:db8::10',source='fe80::10';
const staticLine=(ip:string=source,where=port,ethernet=mac,vlan=10)=>`ipv6 neighbor binding vlan ${vlan} ${ip} interface ${where} ${ethernet}`;
const settings=(lines:string[],policy:string[]=[])=>([...lines,'ipv6 nd inspection policy EDGE',...policy.map(line=>` ${line}`),'!',`interface ${port}`,' ipv6 nd inspection attach-policy EDGE','!',`interface ${other}`,' ipv6 nd inspection attach-policy EDGE','!',''].join('\n'));
const setup=(lines=[staticLine(),staticLine(address)],policy:string[]=[])=>{const inspector=new NdInspector();inspector.configure(readNdInspection(parseConfigText(settings(lines,policy))));return inspector;};
const packet=(type:number,fields:Record<string,FieldValue>={},src=source,dst='ff02::1',ethernet=mac,hopLimit=255)=>factory.build([{proto:'ethernet',fields:{src:ethernet,dst:'33:33:00:00:00:01',type:0x86dd}},{proto:'ipv6',fields:{src,dst,hopLimit,nextHeader:58}},{proto:'icmpv6',fields:{type,...(type===135||type===136?{target:address}:{}),...fields}}],meta);
const dad=(target=address)=>packet(135,{target},'::',solicitedNodeMulticast(target));

describe('Neighbor Discovery ownership and packet validation',()=>{
  it('accepts bound NS/NA and DAD while rejecting spoofed ports, MACs, VLANs and advertised targets',()=>{
    const inspector=setup(),na=packet(136,{targetLla:mac});
    expect(inspector.inspect(port,10,na,0)?.drop).toBe(false);
    expect(inspector.inspect(port,10,packet(135,{sourceLla:mac,target:'2001:db8::20'}),0)?.drop).toBe(false);
    expect(inspector.inspect(port,10,dad(),0)?.drop).toBe(false);
    for(const [where,vlan,pdu] of [[other,10,na],[port,20,na],[port,10,packet(136,{target:'2001:db8::99'})],[port,10,packet(136,{targetLla:'02:00:00:00:00:11'},source,'ff02::1','02:00:00:00:00:11')]] as const)expect(inspector.inspect(where,vlan,pdu,0)?.drop).toBe(true);
  });
  it('validates hop limit, code, source option, multicast flags and router role before trusting a binding',()=>{
    const inspector=setup();
    const cases=[packet(136,{},source,'ff02::1',mac,64),packet(136,{code:1}),packet(135,{sourceLla:'02:00:00:00:00:11'}),packet(136,{solicitedFlag:true}),packet(136,{routerFlag:true}),packet(134),packet(135,{sourceLla:mac},'::',solicitedNodeMulticast(address)),packet(135,{},'::','ff02::1')];
    for(const pdu of cases)expect(inspector.inspect(port,10,pdu,0)?.drop).toBe(true);
  });
  it('checks the checksum and full ND options even when the display decoder tolerates the malformed option',()=>{
    const inspector=setup(),original=packet(136,{targetLla:mac}),bytes=original.bytes;
    const checksumAt=original.layer('icmpv6')!.offset+2;bytes[checksumAt]=bytes[checksumAt]!^1;
    expect(inspector.inspect(port,10,factory.decode(bytes,meta),0)?.detail).toContain('checksum');
    const malformed=factory.build([{proto:'ethernet',fields:{src:mac,dst:'33:33:00:00:00:01',type:0x86dd}},{proto:'ipv6',fields:{src:source,dst:'ff02::1',hopLimit:255,nextHeader:58}},{proto:'icmpv6',fields:{type:136,target:address}},{proto:'payload',fields:{data:Uint8Array.from([2,0,0,0,0,0,0,0])}}],meta);
    expect(inspector.inspect(port,10,malformed,0)?.detail).toContain('option length');
  });
  it('rejects atomic and first-fragment ND independently from any display checksum result',()=>{
    const pdu=packet(136,{targetLla:mac}),payload=pdu.bytes.slice(pdu.layer('icmpv6')!.offset,pdu.layer('ipv6')!.offset+40+Number(pdu.get('ipv6.payloadLength')));
    for(const more of [false,true]){
      const fragment=factory.build([{proto:'ethernet',fields:{src:mac,dst:'33:33:00:00:00:01',type:0x86dd}},{proto:'ipv6',fields:{src:source,dst:'ff02::1',hopLimit:255,nextHeader:44}},{proto:'ipv6-frag',fields:{id:3,nextHeader:58,offset:0,more}},{proto:'payload',fields:{data:payload}}],meta);
      expect(setup().inspect(port,10,fragment,0)?.detail).toContain('Fragmented');
    }
  });
  it('learns valid first claims, retains ownership during duplicate-address probing, and expires only dynamic rows',()=>{
    const inspector=setup([staticLine()],['tracking enable']);
    expect(inspector.inspect(port,10,dad(),0)?.drop).toBe(false);
    expect(inspector.snapshot().bindings).toContainEqual(expect.objectContaining({address,origin:'dad',port,expiresAt:ND_BINDING_LIFETIME}));
    expect(inspector.inspect(other,10,dad(),SEC)?.detail).toContain('ownership retained');
    expect(inspector.inspect(other,10,packet(136,{targetLla:mac}),2*SEC)?.drop).toBe(true);
    inspector.expire(ND_BINDING_LIFETIME);
    expect(inspector.snapshot().bindings).toHaveLength(1);expect(inspector.snapshot().bindings[0]!.origin).toBe('static');
    expect(inspector.inspect(port,10,packet(135,{target:'2001:db8::20'},address),ND_BINDING_LIFETIME)?.drop).toBe(false);
    expect(inspector.snapshot().bindings.some(row=>row.origin==='nd'&&row.address===address)).toBe(true);
  });
  it('does not learn any partial ownership from a failed multi-address advertisement',()=>{
    const inspector=setup([staticLine(address,other)],['tracking enable']);
    expect(inspector.inspect(port,10,packet(136,{targetLla:mac}),0)?.drop).toBe(true);
    expect(inspector.snapshot().bindings).toHaveLength(1);
  });
  it('bounds learning per port and removes dynamic bindings when tracking is disabled or the port goes down',()=>{
    const inspector=setup([],['tracking enable','limit address-count 1']);
    expect(inspector.inspect(port,10,dad(),0)?.drop).toBe(false);
    expect(inspector.inspect(port,10,dad('2001:db8::11'),0)?.detail).toContain('limit');
    inspector.flush(port);expect(inspector.snapshot().bindings).toEqual([]);
    expect(inspector.inspect(port,10,dad(),0)?.drop).toBe(false);
    inspector.configure(readNdInspection(parseConfigText(settings([],['tracking disable']))));
    expect(inspector.snapshot().bindings).toEqual([]);
    expect(inspector.inspect(port,10,dad(),0)?.drop).toBe(true);
  });
  it('keeps static bindings authoritative over learned ownership and preserves configuration on round-trip',()=>{
    const inspector=setup([],['tracking enable']);inspector.inspect(port,10,dad(),0);
    const ast=parseConfigText(settings([staticLine(address,other)],['tracking enable']));
    expect(readNdInspection(parseConfigText(ast.render()))).toEqual(readNdInspection(ast));
    inspector.configure(readNdInspection(ast));
    expect(inspector.snapshot().bindings).toEqual([expect.objectContaining({address,port:other,origin:'static'})]);
    expect(inspector.inspect(port,10,packet(136,{targetLla:mac}),0)?.drop).toBe(true);
  });
  it('skips unconfigured, trusted, and non-ND traffic while returning detached snapshots',()=>{
    const inspector=setup();expect(inspector.inspect('FastEthernet0/8',10,packet(136),0)).toBeUndefined();
    expect(inspector.inspect(port,10,packet(128),0)).toBeUndefined();
    expect(setup([],['trusted-port']).inspect(port,10,packet(136),0)).toBeUndefined();
    inspector.inspect(port,10,packet(136),0);const snapshot=inspector.snapshot();snapshot.bindings[0]!.mac='changed';snapshot.counters[0]!.dropped=999;
    expect(inspector.snapshot().bindings[0]!.mac).toBe(mac);expect(inspector.snapshot().counters[0]!.dropped).toBe(0);
  });
  it('keeps the global limit when new static configuration displaces learned ownership',()=>{
    const inspector=setup([],['tracking enable']);inspector.inspect(port,10,dad(),0);
    const bindings=new Map<string,NdBinding>();
    for(let index=1;index<=ND_BINDING_LIMIT;index++){const address=`2001:db8:1::${index.toString(16)}`;bindings.set(`10|${address}`,{address,mac,vlan:10,port:other,origin:'static'});}
    const config=readNdInspection(parseConfigText(settings([],['tracking enable'])));inspector.configure({...config,bindings});
    expect(inspector.snapshot().bindings).toHaveLength(ND_BINDING_LIMIT);expect(inspector.nextExpiry()).toBeUndefined();
    expect(inspector.inspect(port,10,dad(),SEC)?.detail).toContain('limit');
  });
});
