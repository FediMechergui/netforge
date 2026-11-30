import {assertSimTime,SEC,type SimTime} from '../contracts/time.js';

export type FragmentOverlapPolicy='drop'|'first'|'last';
export interface IpReassemblyLimits{contexts:number;bufferBytes:number;fragments:number;payloadBytes:number;timeout:number}
export const IP_REASSEMBLY_LIMITS:Readonly<IpReassemblyLimits>=Object.freeze({contexts:64,bufferBytes:2*1024*1024,fragments:2048,payloadBytes:65535,timeout:60*SEC});
export interface FragmentInput<T>{
  key:string;signature:string;offset:number;more:boolean;data:Uint8Array;
  /** Maximum fragmentable payload, after accounting for the first header and its options. */
  maxLength:number;
  /** ECN codepoint; reassembly preserves congestion and rejects mixed Not-ECT/ECN fragments. */
  ecn?:number;
  /** Only the zero-offset fragment supplies the metadata used to rebuild the original packet. */
  first?:T;
}
export interface ExpiredFragments<T>{key:string;first?:T;blocked:boolean}
export interface FragmentReceipt<T>{
  status:'pending'|'duplicate'|'complete'|'dropped';reason?:string;data?:Uint8Array;first?:T;ecn?:number;
  expired:readonly ExpiredFragments<T>[];
}
interface Assembly<T>{
  key:string;signature:string;ecnMask:number;createdAt:SimTime;expiresAt:SimTime;maxLength:number;end?:number;first?:T;
  data:Uint8Array;present:Uint8Array;covered:number;fragments:number;ranges:Set<string>;blocked?:string;
}
/**
 * Bounded fragment storage with a fixed first-arrival deadline. It never extends a timer on duplicates.
 * IPv6 callers select drop/drop; IPv4 supports explicit first/last policies for evasion comparisons.
 * A rejected context remains a small tombstone until its original deadline, preventing later pieces reviving it.
 */
export class IpReassembler<T>{
  private readonly entries=new Map<string,Assembly<T>>();
  private now:SimTime=0;
  private allocated=0;
  private counters={completed:0,expired:0,dropped:0,duplicates:0,overlaps:0};
  private readonly limits:Readonly<IpReassemblyLimits>;
  constructor(readonly overlap:FragmentOverlapPolicy='drop',readonly duplicate:'ignore'|'drop'='ignore',limits=IP_REASSEMBLY_LIMITS){
    if(!['drop','first','last'].includes(overlap)||!['ignore','drop'].includes(duplicate)||Object.keys(IP_REASSEMBLY_LIMITS).some(name=>{const key=name as keyof IpReassemblyLimits,value=limits[key];return !Number.isSafeInteger(value)||value<=0||value>IP_REASSEMBLY_LIMITS[key];}))throw new Error('Invalid reassembly policy or limits.');
    this.limits=Object.freeze({...limits});
  }
  private release(entry:Assembly<T>):void{this.allocated-=entry.data.length+entry.present.length;entry.data=new Uint8Array(0);entry.present=new Uint8Array(0);entry.covered=0;entry.ranges.clear();delete entry.first;}
  private clock(at:SimTime):void{assertSimTime(at);if(at<this.now)throw new Error('Reassembly time cannot move backwards.');this.now=at;}
  expire(at:SimTime):ExpiredFragments<T>[] {
    this.clock(at);const expired:ExpiredFragments<T>[]=[];
    for(const [key,entry] of this.entries)if(entry.expiresAt<=at){expired.push({key,...(entry.first===undefined?{}:{first:entry.first}),blocked:entry.blocked!==undefined});this.release(entry);this.entries.delete(key);this.counters.expired++;}
    return expired;
  }
  nextExpiry():SimTime|undefined{let result:SimTime|undefined;for(const entry of this.entries.values())result=result===undefined?entry.expiresAt:Math.min(result,entry.expiresAt);return result;}
  clear():void{this.entries.clear();this.allocated=0;}
  forget(key:string):void{const entry=this.entries.get(key);if(entry){this.release(entry);this.entries.delete(key);}}
  accept(input:FragmentInput<T>,at:SimTime):FragmentReceipt<T>{
    const expired=this.expire(at);let entry=this.entries.get(input.key);
    const fail=(reason:string):FragmentReceipt<T>=>{this.counters.dropped++;if(entry){this.release(entry);entry.blocked=reason;}return {status:'dropped',reason,expired};};
    if(typeof input.key!=='string'||input.key.length===0||input.key.length>256||typeof input.signature!=='string'||input.signature.length>8192)return fail('Invalid fragment identity.');
    if(entry?.blocked)return fail(entry.blocked);
    if(!(input.data instanceof Uint8Array)||!Number.isSafeInteger(input.offset)||input.offset<0||input.offset%8||typeof input.more!=='boolean'||!input.data.length||input.more&&input.data.length%8||!Number.isSafeInteger(input.maxLength)||input.maxLength<1||input.maxLength>this.limits.payloadBytes||input.offset+input.data.length>input.maxLength||input.offset===0&&input.first===undefined)return fail('Invalid fragment offset, length or first header.');
    if(input.ecn!==undefined&&(!Number.isInteger(input.ecn)||input.ecn<0||input.ecn>3))return fail('Invalid ECN codepoint.');
    const end=input.offset+input.data.length;
    if(!entry){
      if(this.entries.size>=this.limits.contexts)return fail('The reassembly context limit was reached.');
      if(!Number.isSafeInteger(at+this.limits.timeout))return fail('The reassembly deadline is outside simulated time.');
      entry={key:input.key,signature:input.signature,ecnMask:0,createdAt:at,expiresAt:at+this.limits.timeout,maxLength:input.maxLength,data:new Uint8Array(0),present:new Uint8Array(0),covered:0,fragments:0,ranges:new Set()};this.entries.set(input.key,entry);
    }
    if(entry.signature!==input.signature)return fail('The fragment headers disagree.');
    if(input.ecn!==undefined){entry.ecnMask|=1<<input.ecn;if((entry.ecnMask&1)&&(entry.ecnMask&14))return fail('Not-ECT and ECN-capable fragments cannot be combined.');}
    entry.maxLength=Math.min(entry.maxLength,input.maxLength);
    if(end>entry.maxLength||entry.data.length>entry.maxLength||entry.end!==undefined&&(end>entry.end||input.more&&end>=entry.end)||!input.more&&entry.end!==undefined&&entry.end!==end||!input.more&&entry.data.length>end)return fail('The fragments disagree about the datagram length.');
    const range=`${input.offset}:${input.data.length}:${input.more?1:0}`;
    let overlaps=false,equal=true;
    for(let i=0;i<input.data.length;i++){const at=input.offset+i;if(entry.present[at]){overlaps=true;if(entry.data[at]!==input.data[i])equal=false;}else equal=false;}
    if(overlaps){
      if(this.duplicate==='ignore'&&entry.ranges.has(range)&&equal){this.counters.duplicates++;return {status:'duplicate',expired};}
      this.counters.overlaps++;if(this.overlap==='drop')return fail('Overlapping fragments were discarded.');
    }
    if(++entry.fragments>this.limits.fragments)return fail('The per-datagram fragment limit was reached.');
    if(end>entry.data.length){
      const growth=2*(end-entry.data.length);if(this.allocated+growth>this.limits.bufferBytes)return fail('The reassembly byte budget was reached.');
      const data=new Uint8Array(end),present=new Uint8Array(end);data.set(entry.data);present.set(entry.present);entry.data=data;entry.present=present;this.allocated+=growth;
    }
    for(let i=0;i<input.data.length;i++){const offset=input.offset+i;if(!entry.present[offset]){entry.present[offset]=1;entry.covered++;entry.data[offset]=input.data[i]!;}else if(this.overlap==='last')entry.data[offset]=input.data[i]!;}
    entry.ranges.add(range);if(input.offset===0&&(entry.first===undefined||this.overlap==='last'))entry.first=input.first;
    if(!input.more)entry.end=end;
    if(entry.first!==undefined&&entry.end!==undefined&&entry.covered===entry.end){
      const result:FragmentReceipt<T>={status:'complete',data:entry.data.slice(0,entry.end),first:entry.first,...(entry.ecnMask?{ecn:entry.ecnMask&8?3:entry.ecnMask&4?2:entry.ecnMask&2?1:0}:{}),expired};this.release(entry);this.entries.delete(input.key);this.counters.completed++;return result;
    }
    return {status:'pending',expired};
  }
  snapshot(){return {at:this.now,bufferBytes:this.allocated,...this.counters,contexts:[...this.entries.values()].map(entry=>({key:entry.key,createdAt:entry.createdAt,expiresAt:entry.expiresAt,bytes:entry.covered,fragments:entry.fragments,first:entry.first!==undefined,...(entry.end===undefined?{}:{length:entry.end}),...(entry.blocked?{blocked:entry.blocked}:{})}))};}
}
