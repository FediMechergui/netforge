import type {LayerView,PduView} from '../contracts/pdu.js';
import {ipv6Scope} from './addr6.js';

export interface Ipv6ExtensionFailure{reason:string;code?:0|1|2;pointer?:number}
export const IPV6_EXTENSION_LIMITS=Object.freeze({headers:16,bytes:4096});
/** RFC 8200 option action bits, bounded by the simulator's supported header budget. */
export function inspectIpv6Extensions(pdu:PduView,ip:LayerView,local:boolean):Ipv6ExtensionFailure|undefined{
  const start=pdu.layers.indexOf(ip),multicast=ipv6Scope(String(ip.fields.dst))==='multicast',bytes=pdu.bytes;let count=0,total=0,previous=ip;
  for(let i=start+1;i<pdu.layers.length;i++){
    const layer=pdu.layers[i]!;
    if(!['ipv6-hopopts','ipv6-dstopts','ipv6-route','ipv6-frag'].includes(layer.proto))break;
    if(++count>IPV6_EXTENSION_LIMITS.headers||(total+=layer.headerLength)>IPV6_EXTENSION_LIMITS.bytes)return {reason:'IPv6 extension chain exceeds the supported header budget.'};
    if(layer.error)return {reason:layer.error,code:0,pointer:layer.offset-ip.offset};
    if(layer.proto==='ipv6-hopopts'&&i!==start+1)return {reason:'Hop-by-Hop Options must immediately follow the IPv6 header.',code:1,pointer:previous===ip?6:previous.offset-ip.offset};
    // Fragmentable destination options are inspected only after destination reassembly.
    if(layer.proto==='ipv6-frag')break;
    if(layer.proto==='ipv6-hopopts'||layer.proto==='ipv6-dstopts'&&local){
      const end=layer.offset+layer.headerLength;
      for(let at=layer.offset+2;at<end;){
        const type=bytes[at]!;
        if(type===0){at++;continue;}
        const length=bytes[at+1];
        if(length===undefined||at+2+length>end)return {reason:'IPv6 option extends beyond its header.',code:0,pointer:at+1-ip.offset};
        if(type===1){at+=2+length;continue;}
        if(type===5&&layer.proto==='ipv6-hopopts'){
          if(length!==2)return {reason:'IPv6 Router Alert must contain a two-byte value.',code:0,pointer:at+1-ip.offset};
          at+=4;continue;
        }
        const action=type>>>6;
        if(action===1)return {reason:`IPv6 option ${type} requests silent discard.`};
        if(action===2||action===3)return {reason:`Unrecognized IPv6 option ${type}.`,...(action===2||!multicast?{code:2 as const,pointer:at-ip.offset}:{})};
        at+=2+length;
      }
    }
    previous=layer;
  }
  return undefined;
}
