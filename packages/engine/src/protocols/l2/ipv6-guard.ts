import type {ConfigAst} from '../../contracts/config.js';
import type {PortId} from '../../contracts/ids.js';
import type {PduView} from '../../contracts/pdu.js';
import type {DropRule} from '../../contracts/process.js';
import {configTextLinesOf} from '../../cli/config-text.js';
import {ipv6Scope} from '../../core/addr6.js';
import {interfaceOfContext} from './switchport-config.js';

export type Ipv6GuardKind='ra'|'dhcp';
export interface Ipv6GuardPolicy{name:string;kind:Ipv6GuardKind;role:'host'|'router'|'client'|'server';trusted:boolean;allowUnknown:boolean}
export interface Ipv6GuardBinding{port:PortId;kind:Ipv6GuardKind;policy?:string;line:readonly string[]}
export interface Ipv6GuardConfig{policies:ReadonlyMap<string,Ipv6GuardPolicy>;ports:ReadonlyMap<PortId,readonly Ipv6GuardBinding[]>}
export const guardPolicyKey=(kind:Ipv6GuardKind,name:string)=>`${kind}:${name}`;
export const guardHead=(kind:Ipv6GuardKind):string[]=>kind==='ra'?['ipv6','nd','raguard']:['ipv6','dhcp','guard'];
const starts=(line:readonly string[],head:readonly string[])=>head.every((part,index)=>line[index]===part);
export function readIpv6Guards(config:ConfigAst):Ipv6GuardConfig{
  const policies=new Map<string,Ipv6GuardPolicy>(),ports=new Map<PortId,Ipv6GuardBinding[]>();
  for(const row of configTextLinesOf(config.root)){
    if(row.negate)continue;
    for(const kind of ['ra','dhcp'] as const){
      const head=guardHead(kind),section=row.context.length===1?row.context[0]:undefined;
      if(row.context.length===0&&starts(row.tokens,[...head,'policy'])&&row.tokens.length===5){
        const name=row.tokens[4]!,key=guardPolicyKey(kind,name);
        if(!policies.has(key))policies.set(key,{name,kind,role:kind==='ra'?'host':'client',trusted:false,allowUnknown:false});
      }else if(section&&starts(section,[...head,'policy'])&&section.length===5){
        const name=section[4]!,key=guardPolicyKey(kind,name),policy=policies.get(key)??{name,kind,role:kind==='ra'?'host':'client',trusted:false,allowUnknown:false};
        const line=row.tokens,roles=kind==='ra'?['host','router']:['client','server'];
        if(line[0]==='device-role'&&line.length===2&&roles.includes(line[1]!))policy.role=line[1] as Ipv6GuardPolicy['role'];
        if(line[0]==='trusted-port'&&line.length===1)policy.trusted=true;
        if(line[0]==='unknown-next-header'&&line.length===2)policy.allowUnknown=line[1]==='permit';
        policies.set(key,policy);
      }else if(row.context.length===1&&starts(row.tokens,head)){
        const port=interfaceOfContext(row.context),line=row.tokens;
        if(port===undefined||!(line.length===3||line.length===5&&line[3]==='attach-policy'))continue;
        const binding:Ipv6GuardBinding={port,kind,line:[...line],...(line[4]?{policy:line[4]}:{})},entries=ports.get(port)??[];
        ports.set(port,[...entries.filter(entry=>entry.kind!==kind),binding]);
      }
    }
  }
  return {policies,ports};
}

export type GuardUpper={kind:'upper';protocol:number;offset:number;end:number;firstFragment:boolean}|{kind:'later-fragment'}|{kind:'malformed';reason:string;firstFragment:boolean}|{kind:'not-ipv6'};
/** Walk the wire image, not the display decoder's layer list. Progress is bounded by the 65,535-byte payload. */
export function ipv6GuardUpper(pdu:PduView):GuardUpper{
  const ip=pdu.layers.find(layer=>layer.proto==='ipv4'||layer.proto==='ipv6');if(ip?.proto!=='ipv6')return {kind:'not-ipv6'};
  const bytes=pdu.bytes,end=ip.offset+40+Number(ip.fields.payloadLength);let next=Number(ip.fields.nextHeader),at=ip.offset+40,firstFragment=false;
  const bad=(reason:string):GuardUpper=>({kind:'malformed',reason,firstFragment});
  if(ip.error||end>bytes.length||end<at)return bad('Truncated IPv6 packet.');
  while(next===0||next===43||next===60||next===44||next===51){
    if(next===44){
      if(at+8>end)return bad('Truncated Fragment header.');
      if(firstFragment)return bad('Multiple Fragment headers.');
      const offset=((bytes[at+2]!<<8)|bytes[at+3]!)>>>3;if(offset!==0)return {kind:'later-fragment'};
      firstFragment=true;next=bytes[at]!;at+=8;continue;
    }
    if(at+2>end)return bad('Truncated extension header.');
    const size=next===51?(bytes[at+1]!+2)*4:(bytes[at+1]!+1)*8;
    if(size<8||at+size>end)return bad('Incomplete extension header chain.');
    next=bytes[at]!;at+=size;
  }
  if(next===6){if(at+20>end)return bad('Incomplete TCP header.');const size=(bytes[at+12]!>>>4)*4;if(size<20||at+size>end)return bad('Incomplete TCP options.');}
  else if(next===17&&at+8>end)return bad('Incomplete UDP header.');
  else if(next===58){
    if(at+4>end)return bad('Incomplete ICMPv6 header.');
    const type=bytes[at]!,size=type===134?16:type===135||type===136?24:type===137?40:8;
    if(at+size>end)return bad('Incomplete ICMPv6 message header.');
  }
  return {kind:'upper',protocol:next,offset:at,end,firstFragment};
}
const KNOWN_UPPER=new Set([4,6,17,41,47,50,58,59,88,89,112,132]);
export interface Ipv6GuardVerdict{kind:Ipv6GuardKind;port:PortId;policy?:string;drop:boolean;detail:string;rule:DropRule}
/** RA/DHCP shield decisions share the same extension and first-fragment parser. */
export function decideIpv6Guards(config:Ipv6GuardConfig,port:PortId,pdu:PduView):Ipv6GuardVerdict[]{
  const bindings=config.ports.get(port);if(!bindings?.length)return [];
  const ip=pdu.layers.find(layer=>layer.proto==='ipv4'||layer.proto==='ipv6');if(ip?.proto!=='ipv6')return [];
  const candidateRa=ipv6Scope(String(ip.fields.src))==='link-local'&&Number(ip.fields.hopLimit)===255;
  let upper:GuardUpper|undefined,bytes:Uint8Array|undefined;const result:Ipv6GuardVerdict[]=[];
  for(const binding of bindings){
    if(binding.kind==='ra'&&!candidateRa)continue;
    const policy=binding.policy?config.policies.get(guardPolicyKey(binding.kind,binding.policy)):undefined;
    let drop=false,detail=policy?.trusted?'Trusted port.':'No prohibited first-hop message.';
    if(!policy?.trusted){
      upper??=ipv6GuardUpper(pdu);
      if(upper.kind==='malformed'){drop=true;detail=upper.reason;}
      else if(upper.kind==='upper'){
        bytes??=pdu.bytes;
        if(!KNOWN_UPPER.has(upper.protocol)&&!policy?.allowUnknown){drop=true;detail=`Unrecognized next header ${upper.protocol}.`;}
        else if(binding.kind==='ra'&&upper.protocol===58&&(bytes[upper.offset]===134||bytes[upper.offset]===137)&&policy?.role!=='router'){drop=true;detail=`${bytes[upper.offset]===134?'Router Advertisement':'Router Redirect'} received on a host-facing port.`;}
        else if(binding.kind==='dhcp'&&upper.protocol===17&&((bytes[upper.offset]!<<8)|bytes[upper.offset+1]!)===547&&policy?.role!=='server'){drop=true;detail='DHCPv6 server traffic received on a client-facing port.';}
      }
    }
    if(drop&&binding.policy&&!policy)detail+=` Policy ${binding.policy} is missing; default restrictions apply.`;
    result.push({kind:binding.kind,port,...(binding.policy?{policy:binding.policy}:{}),drop,detail,rule:{kind:'ipv6-guard',text:`${binding.kind==='ra'?'RA Guard':'DHCPv6 Guard'} on ${port}: ${detail}`,config:{context:[['interface',port]],line:binding.line},iface:port,dir:'in',family:6}});
    if(drop)break;
  }
  return result;
}
