import { inflateRawSync } from 'node:zlib';
import { readNetforge } from '../../../../packages/engine/src/io/netforge-file.js';

const MAX_COMPRESSED=6*1024*1024,MAX_ENTRY=8*1024*1024,MAX_EXPANDED=32*1024*1024;
function crc32(bytes:Uint8Array):number {
  let value=0xffffffff;
  for(const byte of bytes){value^=byte;for(let bit=0;bit<8;bit++)value=(value>>>1)^((value&1)?0xedb88320:0);}
  return (value^0xffffffff)>>>0;
}
/** Validate every ZIP entry, including entries the simulator does not consume. Nothing is extracted to disk. */
export function checkArchive(bytes:Uint8Array):void {
  if(bytes.length<22||bytes.length>MAX_COMPRESSED)throw new Error('The archive must be at most 6 MiB.');
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  let end=-1;
  for(let p=bytes.length-22;p>=Math.max(0,bytes.length-65557);p--)if(view.getUint32(p,true)===0x06054b50&&p+22+view.getUint16(p+20,true)===bytes.length){end=p;break;}
  if(end<0)throw new Error('The ZIP directory is missing or truncated.');
  const count=view.getUint16(end+10,true),length=view.getUint32(end+12,true),offset=view.getUint32(end+16,true);
  if(view.getUint16(end+4,true)||view.getUint16(end+6,true)||view.getUint16(end+8,true)!==count||count>256||count===0||offset+length!==end)throw new Error('Use a single-volume ZIP with at most 256 entries. ZIP64 is not supported.');
  const names=new Set<string>(),ranges:{start:number;end:number}[]=[];let cursor=offset,total=0;
  const decoder=new TextDecoder('utf-8',{fatal:true});
  for(let i=0;i<count;i++){
    if(cursor+46>end||view.getUint32(cursor,true)!==0x02014b50)throw new Error('The ZIP directory is invalid.');
    const flags=view.getUint16(cursor+8,true),method=view.getUint16(cursor+10,true),crc=view.getUint32(cursor+16,true),compressed=view.getUint32(cursor+20,true),expanded=view.getUint32(cursor+24,true);
    const n=view.getUint16(cursor+28,true),extra=view.getUint16(cursor+30,true),comment=view.getUint16(cursor+32,true),disk=view.getUint16(cursor+34,true),attributes=view.getUint32(cursor+38,true),start=view.getUint32(cursor+42,true);
    if(cursor+46+n+extra+comment>end||n===0||n>512||flags&1||disk||![0,8].includes(method)||expanded>MAX_ENTRY||(total+=expanded)>MAX_EXPANDED||(attributes>>>16&0xf000)===0xa000)throw new Error('The ZIP entry exceeds the format or resource limits.');
    const name=decoder.decode(bytes.subarray(cursor+46,cursor+46+n));
    if(name.includes('\\')||name.includes('\0')||name.includes(':')||name.startsWith('/')||name.split('/').some(part=>part==='..'||part==='.')||name.includes('//')||names.has(name.toLowerCase()))throw new Error('Unsafe or duplicate archive path.');
    names.add(name.toLowerCase());
    if(start+30>offset||view.getUint32(start,true)!==0x04034b50||view.getUint16(start+6,true)!==flags||view.getUint16(start+8,true)!==method)throw new Error('The ZIP local header does not match its directory.');
    const localName=view.getUint16(start+26,true),localExtra=view.getUint16(start+28,true),data=start+30+localName+localExtra;
    if(data+compressed>offset||decoder.decode(bytes.subarray(start+30,start+30+localName))!==name)throw new Error('The ZIP entry is truncated or its name differs.');
    ranges.push({start,end:data+compressed});
    const raw=bytes.subarray(data,data+compressed),output=method===0?raw:inflateRawSync(raw,{maxOutputLength:Math.max(1,Math.min(MAX_ENTRY,expanded+1))});
    if(output.length!==expanded||crc32(output)!==crc)throw new Error('An archive entry failed its size or checksum check.');
    cursor+=46+n+extra+comment;
  }
  if(cursor!==end)throw new Error('Unexpected data in the ZIP directory.');
  ranges.sort((a,b)=>a.start-b.start);
  for(let i=1;i<ranges.length;i++)if(ranges[i]!.start<ranges[i-1]!.end)throw new Error('ZIP entries overlap.');
}
export function importArchive(base64:unknown){
  if(typeof base64!=='string'||base64.length>8*1024*1024||!base64.length||base64.length%4!==0||!/^[A-Za-z0-9+/]*={0,2}$/.test(base64))throw new Error('Send a base64-encoded .netforge archive.');
  const bytes=Buffer.from(base64,'base64');checkArchive(bytes);return readNetforge(bytes).topology;
}
