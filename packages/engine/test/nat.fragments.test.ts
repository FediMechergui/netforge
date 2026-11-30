import {describe,expect,it} from 'vitest';
import {splitIpv4} from '../src/core/ipv4-fragments.js';
import type {ProcessRequest} from '../src/contracts/process.js';
import {natFake,GI0,GI1,ACL_LINE,PAT_RULE,PC1,R1_OUT,SRV,udp,type NatFake} from './nat.harness.js';

const sends=(h:NatFake)=>h.arp.requests.filter((r):r is Extract<ProcessRequest,{kind:'arp.sendVia'}>=>r.kind==='arp.sendVia');

describe('P4 NAT fragment boundary',()=>{
  it('assembles out-of-order fragments before PAT and recomputes the complete transport checksum in both directions',()=>{
    const h=natFake();h.iface(GI0,'ip nat inside');h.iface(GI1,'ip nat outside');h.global(ACL_LINE);h.global(PAT_RULE);h.global('ip fragmentation');
    const original=h.fake.build(udp(PC1,41000,SRV,6000,128,3000)),outbound=splitIpv4(original,1500);
    h.outbound([...outbound[2]!]);h.outbound([...outbound[0]!]);expect(h.rows()).toHaveLength(0);
    h.outbound([...outbound[1]!]);const requests=sends(h);expect(requests).toHaveLength(1);
    const translated=requests[0]!.pdu;expect(translated.get('ipv4.src')).toBe(R1_OUT);expect(translated.get('udp.checksumValid')).toBe(true);expect(translated.get('udp.srcPort')).toBe(41000);expect(h.rows()).toHaveLength(1);
    const reply=h.fake.build(udp(SRV,6000,R1_OUT,41000,64,3000)),incoming=splitIpv4(reply,1500);
    h.inbound([...incoming[1]!]);h.inbound([...incoming[0]!]);h.arp.requests.length=0;h.inbound([...incoming[2]!]);const back=sends(h);expect(back).toHaveLength(1);expect(back[0]!.pdu.get('ipv4.dst')).toBe(PC1);expect(back[0]!.pdu.get('udp.checksumValid')).toBe(true);
  });
});
