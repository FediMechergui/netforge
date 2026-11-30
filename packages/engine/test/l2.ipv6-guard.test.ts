import {describe,expect,it} from 'vitest';
import {createPduFactory} from '../src/pdu/factory.js';
import {parseConfigText} from '../src/cli/config-ast.js';
import {decideIpv6Guards,ipv6GuardUpper,readIpv6Guards} from '../src/protocols/l2/ipv6-guard.js';
import type {LayerSpec} from '../src/contracts/pdu.js';

const f=createPduFactory(),meta={origin:'test',born:0},port='FastEthernet0/1';
const config=(lines='ipv6 nd raguard',policies='')=>readIpv6Guards(parseConfigText(`${policies}\ninterface ${port}\n ${lines.split('\n').join('\n ')}\n!\nend\n`));
const wire=(nextHeader:number,data:Uint8Array,src='fe80::a',hopLimit=255)=>f.build([{proto:'ipv6',fields:{src,dst:'ff02::1',nextHeader,hopLimit}},{proto:'payload',fields:{data}}],meta);
const ra=()=>{const b=new Uint8Array(16);b[0]=134;return b;};
const udp=(source:number)=>{const b=new Uint8Array(12);b[0]=source>>>8;b[1]=source&255;b[2]=2;b[3]=34;b[5]=12;return b;};
const chain=(tail:Uint8Array,next=58,count=1)=>{const b=new Uint8Array(count*8+tail.length);for(let i=0;i<count;i++)b[i*8]=i===count-1?next:60;b.set(tail,count*8);return b;};
const fragment=(tail:Uint8Array,next:number,offset=0,more=true)=>{const b=new Uint8Array(8+tail.length);b[0]=next;const v=offset*8+(more?1:0);b[2]=v>>>8;b[3]=v&255;b[7]=9;b.set(tail,8);return b;};
const decision=(pdu:ReturnType<typeof wire>,lines='ipv6 nd raguard',policies='')=>decideIpv6Guards(config(lines,policies),port,pdu);

describe('IPv6 first-hop guards inspect the complete wire image',()=>{
  it('blocks a host RA with the exact interface configuration provenance',()=>{
    expect(decision(wire(58,ra()))).toMatchObject([{kind:'ra',drop:true,rule:{kind:'ipv6-guard',family:6,iface:port,config:{context:[['interface',port]],line:['ipv6','nd','raguard']}}}]);
    expect(decideIpv6Guards(config(), 'FastEthernet0/2',wire(58,ra()))).toEqual([]);
  });
  it('passes non-candidate source addresses and hop limits as required by RFC 7113',()=>{
    expect(decision(wire(58,ra(),'2001:db8::a'))).toEqual([]);
    expect(decision(wire(58,ra(),'fe80::a',254))).toEqual([]);
  });
  it('blocks a router redirect on a host-facing port',()=>{
    const data=new Uint8Array(40);data[0]=137;
    expect(decision(wire(58,data))[0]).toMatchObject({drop:true,detail:expect.stringContaining('Redirect')});
  });
  it('finds RAs past extension chains longer than the display decoder limit',()=>{
    const p=wire(60,chain(ra(),58,80));
    expect(p.layer('icmpv6')).toBeUndefined();
    expect(ipv6GuardUpper(p)).toMatchObject({kind:'upper',protocol:58,offset:680});
    expect(decision(p)[0]).toMatchObject({drop:true,detail:expect.stringContaining('Advertisement')});
  });
  it('finds RAs in first and atomic fragments, but passes later fragments without mistaking payload for a header',()=>{
    for(const more of [true,false])expect(decision(wire(44,fragment(chain(ra()),60,0,more)))[0]?.drop).toBe(true);
    expect(decision(wire(44,fragment(ra(),58,8)))[0]?.drop).toBe(false);
  });
  it('rejects truncated extension chains, incomplete first-fragment upper headers, and repeated Fragment headers',()=>{
    for(const data of [Uint8Array.from([58,10,0,0]),fragment(new Uint8Array(4),6),fragment(new Uint8Array(4),17),fragment(ra().slice(0,8),58),fragment(fragment(ra(),58,8),44)]){
      const p=wire(data[0]===58&&data[1]===10?60:44,data);
      expect(decision(p)[0]?.drop).toBe(true);expect(ipv6GuardUpper(p).kind).toBe('malformed');
    }
  });
  it('rejects TCP options that extend past the first fragment',()=>{
    const tcp=new Uint8Array(24);tcp[12]=15<<4;
    expect(decision(wire(44,fragment(tcp,6)))[0]?.detail).toContain('TCP options');
  });
  it('denies unknown next headers by default and explicitly permits them only under the named policy',()=>{
    const packet=wire(253,new Uint8Array(8));
    expect(decision(packet)[0]?.drop).toBe(true);
    expect(decision(packet,'ipv6 nd raguard attach-policy FUTURE','ipv6 nd raguard policy FUTURE\n unknown-next-header permit\n!')[0]?.drop).toBe(false);
    expect(decision(wire(50,new Uint8Array(16)))[0]?.drop).toBe(false);
  });
  it('keeps router-role inspection while trusted-port bypasses it explicitly',()=>{
    const attach='ipv6 nd raguard attach-policy UPLINK';
    const policy='ipv6 nd raguard policy UPLINK\n device-role router\n!';
    expect(decision(wire(58,ra()),attach,policy)[0]?.drop).toBe(false);
    expect(decision(wire(253,new Uint8Array(8)),attach,policy)[0]?.drop).toBe(true);
    expect(decision(wire(253,new Uint8Array(8)),attach,'ipv6 nd raguard policy UPLINK\n trusted-port\n!')[0]?.drop).toBe(false);
  });
  it('uses default restrictions when an attached policy was deleted',()=>{
    expect(decision(wire(58,ra()),'ipv6 nd raguard attach-policy DELETED')[0]).toMatchObject({drop:true,detail:expect.stringContaining('missing')});
  });
  it('blocks DHCPv6 server packets and relays while allowing clients, including beyond extensions',()=>{
    for(const data of [udp(547),chain(udp(547),17,80)]){
      expect(decision(wire(data.length===12?17:60,data,'2001:db8::a',64),'ipv6 dhcp guard')[0]?.drop).toBe(true);
    }
    expect(decision(wire(17,udp(546)),'ipv6 dhcp guard')[0]?.drop).toBe(false);
    expect(decision(wire(17,udp(547)),'ipv6 dhcp guard attach-policy DHCP','ipv6 dhcp guard policy DHCP\n device-role server\n!')[0]?.drop).toBe(false);
  });
  it('does not inspect encapsulated IPv6 as an Ethernet-facing RA',()=>{
    const layers:LayerSpec[]=[{proto:'ipv4',fields:{src:'192.0.2.1',dst:'192.0.2.2',protocol:41}},{proto:'ipv6',fields:{src:'fe80::1',dst:'ff02::1',nextHeader:58,hopLimit:255}},{proto:'payload',fields:{data:ra()}}];
    expect(decision(f.build(layers,meta))).toEqual([]);
  });
  it('round-trips both policy families, defaults and interface replacement through the real config AST',()=>{
    const text='ipv6 nd raguard policy HOST\n device-role host\n!\nipv6 dhcp guard policy DHCP\n device-role server\n trusted-port\n!\ninterface FastEthernet0/1\n ipv6 nd raguard attach-policy HOST\n ipv6 dhcp guard attach-policy DHCP\n!\ninterface FastEthernet0/2\n ipv6 nd raguard\n!\n';
    const ast=parseConfigText(text),again=parseConfigText(ast.render());
    expect(readIpv6Guards(again)).toEqual(readIpv6Guards(ast));
    expect(readIpv6Guards(again).policies.size).toBe(2);
    expect(readIpv6Guards(again).ports.get(port)).toHaveLength(2);
    expect(readIpv6Guards(again).ports.get('FastEthernet0/2')).toHaveLength(1);
  });
});
