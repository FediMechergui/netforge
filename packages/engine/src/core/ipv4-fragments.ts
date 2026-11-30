import type {LayerSpec,LayerView,PduView} from '../contracts/pdu.js';

/** RFC 791 option copy bit. Unknown option bodies remain opaque; malformed lengths are refused. */
export function copiedIpv4Options(options:Uint8Array):Uint8Array{
  if(options.length>40||options.length%4)throw new Error('Invalid IPv4 options length.');
  const copied:number[]=[];
  for(let at=0;at<options.length;){const kind=options[at]!;if(kind===0)break;if(kind===1){at++;continue;}const length=options[at+1];if(length===undefined||length<2||at+length>options.length)throw new Error('Malformed IPv4 option.');if(kind&0x80)copied.push(...options.subarray(at,at+length));at+=length;}
  while(copied.length%4)copied.push(0);return Uint8Array.from(copied);
}
export function ipv4FragmentKey(ip:LayerView):string{return `4:${String(ip.fields.src)}>${String(ip.fields.dst)}:${Number(ip.fields.protocol)}:${Number(ip.fields.id)}`;}
export function ipv4IsFragment(ip:LayerView):boolean{return Number(ip.fields.fragOffset)>0||(Number(ip.fields.flags)&1)!==0;}
/** Header fields that survive fragmentation/reassembly; lengths and checksums are re-derived by the codec. */
export function ipv4HeaderFields(ip:LayerView):LayerSpec['fields']{
  const fields:LayerSpec['fields']={};for(const name of ['dscp','ecn','id','flags','fragOffset','ttl','protocol','src','dst','options'])if(ip.fields[name]!==undefined)fields[name]=ip.fields[name]!;return fields;
}
/** Produces exact byte slices, retaining the transport checksum from the original whole datagram. */
export function splitIpv4(pdu:PduView,mtu:number):readonly (readonly LayerSpec[])[]{
  const ip=pdu.layer('ipv4');if(!ip||ip.error||ip.fields.checksumValid===false||Number(ip.fields.totalLength)!==ip.length)throw new Error('Only a complete valid IPv4 packet can be fragmented.');
  if(!Number.isSafeInteger(mtu)||mtu<68||mtu>65535)throw new Error('IPv4 fragment MTU must be from 68 through 65535.');
  if(Number(ip.fields.flags)&2)throw new Error('The IPv4 packet has Don\'t Fragment set.');
  const start=Number(ip.fields.fragOffset)*8,data=pdu.bytes.subarray(ip.offset+ip.headerLength,ip.offset+ip.length),more=(Number(ip.fields.flags)&1)!==0;
  if(start+data.length>65515||more&&data.length%8||!data.length)throw new Error('Invalid IPv4 fragment payload.');
  const original=pdu.bytes.slice(ip.offset+20,ip.offset+ip.headerLength),copied=copiedIpv4Options(original),out:LayerSpec[][]=[];
  for(let at=0;at<data.length;){
    const options=start+at===0?original:copied,capacity=mtu-20-options.length,remaining=data.length-at;
    const size=remaining>capacity?Math.floor(capacity/8)*8:remaining;if(size<1)throw new Error('The MTU cannot carry this IPv4 fragment header.');
    const fields=ipv4HeaderFields(ip);fields.fragOffset=(start+at)/8;fields.flags=(Number(ip.fields.flags)&4)|((at+size<data.length||more)?1:0);
    if(options.length)fields.options=options;else delete fields.options;
    out.push([{proto:'ipv4',fields},{proto:'payload',fields:{data:data.slice(at,at+size)}}]);at+=size;
  }
  return out;
}
