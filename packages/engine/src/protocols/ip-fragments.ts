import type {ConfigAst} from '../contracts/config.js';
import type {PortId} from '../contracts/ids.js';
import type {LayerView,Pdu,PduMeta} from '../contracts/pdu.js';
import type {Action,ProcessCtx} from '../contracts/process.js';
import {IpReassembler,type ExpiredFragments,type FragmentOverlapPolicy} from '../core/ip-reassembly.js';
import {copiedIpv4Options,ipv4FragmentKey,ipv4HeaderFields,ipv4IsFragment,splitIpv4} from '../core/ipv4-fragments.js';
import {ipv6Scope} from '../core/addr6.js';
import {configTextLinesOf} from '../cli/config-text.js';

export const IP_REASSEMBLY_TIMER='ip-reassembly';
/** Explicit simulator settings preserve the byte-for-byte behavior of historical lesson defaults. */
export function fragmentSettings(config:ConfigAst,family:4|6):{enabled:boolean;overlap:FragmentOverlapPolicy}{
  let enabled=false,overlap:FragmentOverlapPolicy='drop';
  for(const node of configTextLinesOf(config.root)){if(node.context.length)continue;const negated=node.negate,line=node.tokens;
    if(line.length===2&&line[0]===(family===4?'ip':'ipv6')&&line[1]===(family===4?'fragmentation':'reassembly'))enabled=!negated;
    if(family===4&&line[0]==='ip'&&line[1]==='fragmentation'&&line[2]==='overlap'&&line.length===4&&['drop','first','last'].includes(line[3]!))overlap=negated?'drop':line[3] as FragmentOverlapPolicy;
  }return {enabled,overlap};
}
function derivedMeta(pdu:Pdu,tag:string):Partial<PduMeta>{return {parent:pdu.id,triggeredBy:pdu.id,tag,...(pdu.meta.flow?{flow:pdu.meta.flow}:{}),...(pdu.meta.background?{background:true}:{}),...(pdu.meta.protected?{protected:true}:{}),...(pdu.meta.protectedBy?{protectedBy:pdu.meta.protectedBy}:{}),...(pdu.meta.innerProtectedBy?{innerProtectedBy:pdu.meta.innerProtectedBy}:{}),...(pdu.meta.mirror?{mirror:true}:{})};}
/** Splits at the real egress MTU; every fragment has its own PDU identity and links back to the source packet. */
export function emitIpv4Fragments(ctx:ProcessCtx,pdu:Pdu,mtu:number):readonly Pdu[]{
  const pieces=splitIpv4(pdu,mtu),fragments=pieces.map(layers=>ctx.newPdu(layers,derivedMeta(pdu,pdu.meta.tag??'ipv4-fragment')));
  ctx.debug('ip packet',`fragmented IPv4 packet ${pdu.id} into ${fragments.length} packets at MTU ${mtu}`,{original:pdu.id,fragments:fragments.map(p=>p.id),mtu});return fragments;
}
interface FirstFragment{pdu:Pdu;port:PortId;ip:LayerView;prefix?:Uint8Array;nextHeader?:number}
export interface FragmentDelivery{actions:Action[];packet?:Pdu}
interface Fragment6{header:LayerView;prefix:Uint8Array;nextHeader:number;firstComplete:boolean}
function fragment6(pdu:Pdu,ip:LayerView):Fragment6|undefined{
  const base=pdu.layers.indexOf(ip);let previous=ip;
  for(let i=base+1;i<pdu.layers.length;i++){
    const header=pdu.layers[i]!;
    if(header.proto==='ipv6-frag'){
      const prefix=pdu.bytes.slice(ip.offset+40,header.offset),nextHeader=Number(header.fields.nextHeader);
      if(prefix.length)prefix[previous.offset-ip.offset-40]=nextHeader;
      const tail=pdu.layers.slice(i+1),firstComplete=(tail.length>0||nextHeader===59)&&!tail.some(layer=>layer.error!==undefined)&&!tail.some(layer=>layer.proto==='ipv6-hopopts'||layer.proto==='ipv6-frag');
      return {header,prefix,nextHeader,firstComplete};
    }
    if(!['ipv6-hopopts','ipv6-dstopts','ipv6-route'].includes(header.proto))return undefined;previous=header;
  }return undefined;
}

/** Destination-only assembly, fixed expiration timers, ICMP timeout evidence and deterministic memory bounds. */
export class IpFragmentReceiver{
  private enabled=false;
  private overlap:FragmentOverlapPolicy='drop';
  private queue:IpReassembler<FirstFragment>;
  private scheduled:number|undefined;
  constructor(readonly family:4|6){this.queue=new IpReassembler('drop',family===6?'drop':'ignore');}
  get active():boolean{return this.enabled;}
  configure(ctx:ProcessCtx):Action[]{
    const settings=fragmentSettings(ctx.config,this.family);if(settings.enabled===this.enabled&&settings.overlap===this.overlap)return [];
    this.enabled=settings.enabled;this.overlap=settings.overlap;this.queue=new IpReassembler(this.overlap,this.family===6?'drop':'ignore');
    const actions:Action[]=this.scheduled===undefined?[]:[{type:'cancelTimer',key:IP_REASSEMBLY_TIMER}];this.scheduled=undefined;return actions;
  }
  private arm(ctx:ProcessCtx):Action[]{
    const due=this.queue.nextExpiry();if(due===this.scheduled)return [];
    this.scheduled=due;return due===undefined?[{type:'cancelTimer',key:IP_REASSEMBLY_TIMER}]:[{type:'timer',key:IP_REASSEMBLY_TIMER,delay:Math.max(0,due-ctx.now)}];
  }
  private expired(ctx:ProcessCtx,entries:readonly ExpiredFragments<FirstFragment>[]):Action[]{
    const actions:Action[]=[];for(const entry of entries){ctx.debug(this.family===4?'ip packet':'ipv6 packet',`fragment reassembly expired: ${entry.key}`,{key:entry.key,first:entry.first?.pdu.id,blocked:entry.blocked});
      if(entry.first&&!entry.blocked)actions.push(this.family===4?{type:'request',to:'icmpv4',req:{kind:'icmp.error',original:entry.first.pdu,type:11,code:1,inPort:entry.first.port}}:{type:'request',to:'icmpv6',req:{kind:'icmp6.error',original:entry.first.pdu,type:3,code:1,inPort:entry.first.port}});
    }return actions;
  }
  timer(ctx:ProcessCtx,key:string):Action[]{if(key!==IP_REASSEMBLY_TIMER||!this.enabled)return [];this.scheduled=undefined;return [...this.expired(ctx,this.queue.expire(ctx.now)),...this.arm(ctx)];}
  receive(ctx:ProcessCtx,pdu:Pdu,ip:LayerView,port:PortId):FragmentDelivery|undefined{
    if(!this.enabled)return undefined;
    const v6=this.family===6?fragment6(pdu,ip):undefined;
    if(this.family===4&&!ipv4IsFragment(ip)){this.queue.forget(ipv4FragmentKey(ip));return undefined;}
    if(this.family===6&&!v6)return undefined;
    const actions=this.expired(ctx,this.queue.expire(ctx.now));
    const reject=(reason:string):FragmentDelivery=>({actions:[...actions,{type:'drop',pdu,port,reason:'other',detail:`IP reassembly: ${reason}`},...this.arm(ctx)]});
    const offset=this.family===4?Number(ip.fields.fragOffset)*8:Number(v6!.header.fields.offset)*8,more=this.family===4?(Number(ip.fields.flags)&1)!==0:v6!.header.fields.more===true;
    const dataStart=this.family===4?ip.offset+ip.headerLength:v6!.header.offset+8,data=pdu.bytes.slice(dataStart,ip.offset+ip.length);
    const declared=this.family===4?Number(ip.fields.totalLength):40+Number(ip.fields.payloadLength);
    if(ip.error||declared!==ip.length||dataStart>ip.offset+ip.length)return reject('The fragment is truncated or has an invalid IP header.');
    if(v6&&(v6.header.error||v6.prefix.length>4096))return reject('The IPv6 fragment header is invalid or exceeds its header budget.');
    if(v6&&offset===0&&!v6.firstComplete)return reject('The first IPv6 fragment must contain the complete supported header chain.');
    const ndType=Number(pdu.layer('icmpv6')?.fields.type);
    if(v6&&offset===0&&ndType>=133&&ndType<=137)return reject('IPv6 Neighbor Discovery must not contain a Fragment header (RFC 6980).');
    const first:FirstFragment={pdu,port,ip,...(v6?{prefix:v6.prefix,nextHeader:v6.nextHeader}:{})};
    // RFC 6946: an atomic fragment is independent of an assembly with the same identification.
    if(v6&&offset===0&&!more)return {actions:[...actions,{type:'consume',pdu},...this.arm(ctx)],packet:this.build(ctx,first,data)};
    let signature:string;
    try{signature=v6?`${v6.nextHeader}:${String.fromCharCode(...v6.prefix)}`:Array.from(copiedIpv4Options(pdu.bytes.slice(ip.offset+20,ip.offset+ip.headerLength))).join('.');}
    catch{return reject('Malformed IPv4 options.');}
    const key=this.family===4?ipv4FragmentKey(ip):`6:${String(ip.fields.src)}>${String(ip.fields.dst)}:${Number(v6!.header.fields.id)}${ipv6Scope(String(ip.fields.src))==='link-local'?':'+port:''}`;
    const result=this.queue.accept({key,signature,offset,more,data,ecn:this.family===4?Number(ip.fields.ecn):Number(ip.fields.trafficClass)&3,maxLength:this.family===4?(offset===0?65535-ip.headerLength:65515):65535-v6!.prefix.length,...(offset===0?{first}:{})},ctx.now);
    actions.push(...this.expired(ctx,result.expired));
    if(result.status==='dropped')return reject(result.reason!);
    actions.push({type:'consume',pdu},...this.arm(ctx));ctx.debug(this.family===4?'ip packet':'ipv6 packet',`fragment ${result.status}: ${key}`,{pdu:pdu.id,key,offset,bytes:data.length,more});
    return result.status==='complete'?{actions,packet:this.build(ctx,result.first!,result.data!,result.ecn)}:{actions};
  }
  private build(ctx:ProcessCtx,first:FirstFragment,data:Uint8Array,ecn?:number):Pdu{
    if(this.family===4)return ctx.newPdu([{proto:'ipv4',fields:{...ipv4HeaderFields(first.ip),...(ecn===undefined?{}:{ecn}),fragOffset:0,flags:Number(first.ip.fields.flags)&~1}},{proto:'payload',fields:{data}}],derivedMeta(first.pdu,'ipv4-reassembled'));
    const prefix=first.prefix!,body=new Uint8Array(prefix.length+data.length);body.set(prefix);body.set(data,prefix.length);
    return ctx.newPdu([{proto:'ipv6',fields:{...first.ip.fields,...(ecn===undefined?{}:{trafficClass:(Number(first.ip.fields.trafficClass)&~3)|ecn}),nextHeader:prefix.length?first.ip.fields.nextHeader!:first.nextHeader!}},{proto:'payload',fields:{data:body}}],derivedMeta(first.pdu,'ipv6-reassembled'));
  }
  snapshot(){return this.enabled?{enabled:true,overlap:this.overlap,...this.queue.snapshot()}:undefined;}
}
