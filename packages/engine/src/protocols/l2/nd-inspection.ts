import {bytesToMac,normalizeMac} from '../../contracts/addr.js';
import type {ConfigAst} from '../../contracts/config.js';
import type {PortId} from '../../contracts/ids.js';
import type {PduView} from '../../contracts/pdu.js';
import type {DropRule} from '../../contracts/process.js';
import {SEC,type SimTime} from '../../contracts/time.js';
import {configTextLinesOf} from '../../cli/config-text.js';
import {bytesToIpv6,ipv6Scope,normalizeIpv6,solicitedNodeMulticast} from '../../core/addr6.js';
import {finishChecksum,onesSum,pseudoHeaderSumV6} from '../../pdu/checksum.js';
import {ipv6GuardUpper} from './ipv6-guard.js';
import {interfaceOfContext} from './switchport-config.js';

/** NetForge models static bindings and bounded first-claim ND learning. SEND/CGA verification is not simulated. */
export interface NdInspectionPolicy {
  name:string;
  role:'host'|'router';
  trusted:boolean;
  learning:boolean;
  addressLimit:number;
}
export interface NdBinding {
  address:string;
  mac:string;
  vlan:number;
  port:PortId;
  origin:'static'|'dad'|'nd';
  learnedAt?:SimTime;
  expiresAt?:SimTime;
}
export interface NdInspectionConfig {
  policies:ReadonlyMap<string,NdInspectionPolicy>;
  ports:ReadonlyMap<PortId,{policy?:string;line:readonly string[]}>;
  bindings:ReadonlyMap<string,NdBinding>;
}
export const ND_BINDING_LIMIT=4096;
export const ND_BINDING_LIFETIME=300*SEC;
export const ndBindingKey=(vlan:number,address:string)=>`${vlan}|${address}`;
const defaultPolicy=(name='default'):NdInspectionPolicy=>({name,role:'host',trusted:false,learning:false,addressLimit:64});
const head=['ipv6','nd','inspection'];
const starts=(line:readonly string[],prefix:readonly string[])=>prefix.every((word,index)=>line[index]===word);

export function readNdInspection(config:ConfigAst):NdInspectionConfig {
  const policies=new Map<string,NdInspectionPolicy>(),ports=new Map<PortId,{policy?:string;line:readonly string[]}>(),bindings=new Map<string,NdBinding>();
  for(const row of configTextLinesOf(config.root)){
    if(row.negate)continue;
    const line=row.tokens,section=row.context[0];
    if(row.context.length===0&&starts(line,[...head,'policy'])&&line.length===5){
      if(!policies.has(line[4]!))policies.set(line[4]!,defaultPolicy(line[4]));
    }else if(row.context.length===1&&section&&starts(section,[...head,'policy'])&&section.length===5){
      const name=section[4]!,policy=policies.get(name)??defaultPolicy(name);
      if(line[0]==='device-role'&&(line[1]==='host'||line[1]==='router'))policy.role=line[1];
      if(line[0]==='trusted-port')policy.trusted=true;
      if(line.join(' ')==='tracking enable')policy.learning=true;
      if(line.join(' ')==='tracking disable')policy.learning=false;
      if(line[0]==='limit'&&line[1]==='address-count'&&Number.isInteger(Number(line[2]))&&Number(line[2])>=1&&Number(line[2])<=1024)policy.addressLimit=Number(line[2]);
      policies.set(name,policy);
    }else if(row.context.length===1&&starts(line,head)&&(line.length===3||line.length===5&&line[3]==='attach-policy')){
      const port=interfaceOfContext(row.context);if(port!==undefined)ports.set(port,{line:[...line],...(line[4]?{policy:line[4]}:{})});
    }else if(row.context.length===0&&starts(line,['ipv6','neighbor','binding','vlan'])&&line.length===9&&line[6]==='interface'){
      const vlan=Number(line[4]),address=normalizeIpv6(line[5]!),mac=normalizeMac(line[8]!);
      if(!address||!mac||!Number.isInteger(vlan)||vlan<1||vlan>4094||!unicast(address)||!unicastMac(mac))continue;
      const key=ndBindingKey(vlan,address);
      if(bindings.size<ND_BINDING_LIMIT||bindings.has(key))bindings.set(key,{vlan,address,mac,port:line[7]!,origin:'static'});
    }
  }
  return {policies,ports,bindings};
}

const unicast=(address:string)=>!['unspecified','multicast','loopback','ipv4-mapped'].includes(ipv6Scope(address));
const unicastMac=(mac:string)=>(parseInt(mac.slice(0,2),16)&1)===0&&mac!=='00:00:00:00:00:00';
export interface NdInspectionDecision {drop:boolean;detail:string;rule:DropRule}
export interface NdInspectionCounter {port:PortId;inspected:number;dropped:number;learned:number;conflicts:number;lastReason?:string}

/** Device-owned, bounded binding state. The caller owns the one expiry timer. */
export class NdInspector {
  private config:NdInspectionConfig={policies:new Map(),ports:new Map(),bindings:new Map()};
  private readonly dynamic=new Map<string,NdBinding>();
  private readonly counters=new Map<PortId,NdInspectionCounter>();
  configure(config:NdInspectionConfig):void {
    this.config=config;
    for(const [key,row] of this.dynamic){
      const attachment=config.ports.get(row.port),policy=attachment?.policy?config.policies.get(attachment.policy):undefined;
      if(!attachment||!policy?.learning||config.bindings.has(key))this.dynamic.delete(key);
    }
    // Newly pinned addresses take precedence over the oldest learned entries, including at the global limit.
    while(config.bindings.size+this.dynamic.size>ND_BINDING_LIMIT){const oldest=this.dynamic.keys().next().value;if(oldest===undefined)break;this.dynamic.delete(oldest);}
    for(const port of this.counters.keys())if(!config.ports.has(port))this.counters.delete(port);
  }
  expire(now:SimTime):void {for(const [key,row] of this.dynamic)if(row.expiresAt!<=now)this.dynamic.delete(key);}
  flush(port:PortId):void {for(const [key,row] of this.dynamic)if(row.port===port)this.dynamic.delete(key);}
  flushVlan(vlan:number):void {for(const [key,row] of this.dynamic)if(row.vlan===vlan)this.dynamic.delete(key);}
  attached(port:PortId):boolean {return this.config.ports.has(port);}
  get active():boolean {return this.config.ports.size>0||this.config.bindings.size>0;}
  nextExpiry():SimTime|undefined {let at:number|undefined;for(const row of this.dynamic.values())if(at===undefined||row.expiresAt!<at)at=row.expiresAt;return at;}
  snapshot():{bindings:NdBinding[];counters:NdInspectionCounter[]} {
    return {bindings:[...this.config.bindings.values(),...this.dynamic.values()].map(row=>({...row})),counters:[...this.counters.values()].map(row=>({...row}))};
  }
  inspect(port:PortId,vlan:number,pdu:PduView,now:SimTime):NdInspectionDecision|undefined {
    const attached=this.config.ports.get(port);if(!attached)return undefined;
    this.expire(now);
    const policy=attached.policy?this.config.policies.get(attached.policy)??defaultPolicy(attached.policy):defaultPolicy();
    if(policy.trusted)return undefined;
    const ip=pdu.layers.find(layer=>layer.proto==='ipv4'||layer.proto==='ipv6');if(ip?.proto!=='ipv6')return undefined;
    const source=String(ip.fields.src),ethernetSource=normalizeMac(String(pdu.layer('ethernet')?.fields.src));
    const activeBinding=this.dynamic.get(ndBindingKey(vlan,source));
    if(activeBinding?.port===port&&activeBinding.mac===ethernetSource)activeBinding.expiresAt=now+ND_BINDING_LIFETIME;
    const upper=ipv6GuardUpper(pdu);
    if(upper.kind==='not-ipv6'||upper.kind==='later-fragment'||upper.kind==='upper'&&upper.protocol!==58)return undefined;
    const bytes=pdu.bytes;
    if(upper.kind==='upper'&&(bytes[upper.offset]!<133||bytes[upper.offset]!>137))return undefined;
    const counts=this.counters.get(port)??{port,inspected:0,dropped:0,learned:0,conflicts:0};this.counters.set(port,counts);counts.inspected++;
    const result=(drop:boolean,detail:string):NdInspectionDecision=>{
      if(drop){counts.dropped++;counts.lastReason=detail;}
      return {drop,detail,rule:{kind:'ipv6-guard',text:`ND inspection on ${port}: ${detail}`,config:{context:[['interface',port]],line:attached.line},iface:port,dir:'in',family:6}};
    };
    if(upper.kind==='malformed')return result(true,upper.reason);
    if(upper.kind!=='upper')return undefined;
    const at=upper.offset,type=bytes[at]!,src=String(ip.fields.src),dst=String(ip.fields.dst),mac=normalizeMac(String(pdu.layer('ethernet')?.fields.src));
    if(upper.firstFragment)return result(true,'Fragmented Neighbor Discovery is prohibited.');
    if(Number(ip.fields.hopLimit)!==255||bytes[at+1]!==0)return result(true,'Neighbor Discovery requires hop limit 255 and ICMPv6 code 0.');
    const pseudo=pseudoHeaderSumV6(bytes.subarray(ip.offset+8,ip.offset+24),bytes.subarray(ip.offset+24,ip.offset+40),58,upper.end-at);
    if(finishChecksum(onesSum(bytes,at,upper.end-at,pseudo))!==0)return result(true,'Invalid ICMPv6 checksum.');
    if(!mac||!unicastMac(mac))return result(true,'Invalid Ethernet source address.');
    if(type===134||type===137){
      if(ipv6Scope(src)!=='link-local')return result(true,'Router advertisements and redirects require a link-local source.');
      if(policy.role!=='router')return result(true,'Router control message on a host-facing port.');
    }
    if(src!=='::'&&!unicast(src)||src==='::'&&type!==133&&type!==135)return result(true,'Invalid Neighbor Discovery source address.');
    const headerSize=type===134?16:type===135||type===136?24:type===137?40:8;
    let sourceOption=false;
    for(let offset=at+headerSize;offset<upper.end;){
      if(offset+2>upper.end)return result(true,'Truncated Neighbor Discovery option.');
      const option=bytes[offset]!,length=bytes[offset+1]!*8;
      if(length===0||offset+length>upper.end)return result(true,'Invalid Neighbor Discovery option length.');
      if(option===1||option===2){
        if(length!==8)return result(true,'Invalid link-layer address option length.');
        // A Redirect target option describes another neighbor, not the sending router.
        if(!(type===137&&option===2)&&bytesToMac(bytes,offset+2)!==mac)return result(true,'Link-layer address option does not match the Ethernet source.');
        if(option===1)sourceOption=true;
      }
      offset+=length;
    }
    if(src==='::'&&sourceOption)return result(true,'An unspecified source cannot include a source link-layer address option.');
    const lookup=(address:string)=>this.config.bindings.get(ndBindingKey(vlan,address))??this.dynamic.get(ndBindingKey(vlan,address));
    const owns=(address:string)=>{const row=lookup(address);return row?.port===port&&row.mac===mac;};
    const target=type===135||type===136||type===137?bytesToIpv6(bytes,at+8):undefined;
    if(target&&!unicast(target))return result(true,'Neighbor Discovery target must be a unicast address.');
    if(type===136&&ipv6Scope(dst)==='multicast'&&(bytes[at+4]!&0x40)!==0)return result(true,'A multicast Neighbor Advertisement cannot set the solicited flag.');
    if(type===136&&(bytes[at+4]!&0x80)!==0&&policy.role!=='router')return result(true,'A host-facing port cannot advertise a router neighbor.');
    if(type===135&&src==='::'){
      if(dst!==solicitedNodeMulticast(target!))return result(true,'DAD must use the target solicited-node multicast group.');
      const existing=lookup(target!);
      if(existing&&!owns(target!)){
        counts.conflicts++;
        return result(false,'DAD conflict probe forwarded; existing address ownership retained.');
      }
      if(!existing){
        if(!policy.learning)return result(true,'No static binding for the DAD target; tracking is disabled.');
        const onPort=[...this.config.bindings.values(),...this.dynamic.values()].filter(row=>row.port===port).length;
        if(this.config.bindings.size+this.dynamic.size>=ND_BINDING_LIMIT||onPort>=policy.addressLimit)return result(true,'Neighbor binding address limit reached.');
        this.dynamic.set(ndBindingKey(vlan,target!),{address:target!,mac,vlan,port,origin:'dad',learnedAt:now,expiresAt:now+ND_BINDING_LIFETIME});counts.learned++;
      }
      return result(false,'DAD probe accepted for its bound port and MAC.');
    }
    const claims=[...new Set([...(src!=='::'?[src]:[]),...(type===136?[target!]:[])])];
    const missing:string[]=[];
    for(const address of claims){
      if(owns(address))continue;
      if(lookup(address)){counts.conflicts++;return result(true,`Address ${address} is bound to another port or MAC in this VLAN.`);}
      if(!policy.learning||(type!==135&&type!==136))return result(true,`Address ${address} has no matching binding on this port and VLAN.`);
      missing.push(address);
    }
    if(missing.length){
      const onPort=[...this.config.bindings.values(),...this.dynamic.values()].filter(row=>row.port===port).length;
      if(this.config.bindings.size+this.dynamic.size+missing.length>ND_BINDING_LIMIT||onPort+missing.length>policy.addressLimit)return result(true,'Neighbor binding address limit reached.');
    }
    if(type===137){
      const destination=bytesToIpv6(bytes,at+24);
      if(!unicast(destination)||!(ipv6Scope(target!)==='link-local'||target===destination))return result(true,'Invalid Redirect target or destination.');
      // A router can describe another next hop, but cannot replace its recorded link-layer ownership.
      for(let offset=at+40;offset<upper.end;offset+=bytes[offset+1]!*8)if(bytes[offset]===2){
        const binding=lookup(target!);if(binding&&binding.mac!==bytesToMac(bytes,offset+2))return result(true,'Redirect target conflicts with the neighbor binding.');
      }
    }
    for(const address of missing){this.dynamic.set(ndBindingKey(vlan,address),{address,mac,vlan,port,origin:'nd',learnedAt:now,expiresAt:now+ND_BINDING_LIFETIME});counts.learned++;}
    for(const address of [src,...(type===136?[target!]:[])]){
      const row=this.dynamic.get(ndBindingKey(vlan,address));if(row)row.expiresAt=now+ND_BINDING_LIFETIME;
    }
    return result(false,'Neighbor Discovery matches the validated binding.');
  }
}
