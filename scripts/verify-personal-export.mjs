import {createReadStream} from 'node:fs';
import {createHash} from 'node:crypto';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

/** Verify completeness without printing the private records or loading the whole export into memory. */
export async function verifyPersonalExport(path){
  const digest=createHash('sha256'),counts=Object.create(null);let segments=[],pendingBytes=0,records=0,complete;
  function line(bytes){
    if(complete)throw new Error('Unexpected data after the completion record.');
    const value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
    if(!value||typeof value!=='object'||typeof value.type!=='string')throw new Error('Invalid export record.');
    if(records===0&&(value.type!=='manifest'||value.format!=='netforge.personal-data/1'))throw new Error('Unsupported export format.');
    if(value.type==='complete'){
      if(value.records!==records||!Number.isSafeInteger(value.records)||value.sha256!==digest.digest('hex'))throw new Error('The export checksum or record count does not match.');
      complete=value;return;
    }
    digest.update(bytes);digest.update('\n');records++;counts[value.type]=(counts[value.type]??0)+1;
  }
  for await(const chunk of createReadStream(path)){
    let start=0,at;
    while((at=chunk.indexOf(10,start))>=0){
      const part=chunk.subarray(start,at);pendingBytes+=part.length;if(pendingBytes>64*1024*1024)throw new Error('An export record exceeds 64 MiB.');
      line(segments.length?Buffer.concat([...segments,part],pendingBytes):part);segments=[];pendingBytes=0;start=at+1;
    }
    if(start<chunk.length){segments.push(chunk.subarray(start));pendingBytes+=chunk.length-start;}
    if(pendingBytes>64*1024*1024)throw new Error('An export record exceeds 64 MiB.');
  }
  if(pendingBytes||!complete)throw new Error('The export is incomplete. Download it again.');
  return {verified:true,records,counts,finishedAt:complete.finishedAt};
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{if(process.argv.length!==3)throw new Error('Usage: node scripts/verify-personal-export.mjs <export.jsonl>');console.log(JSON.stringify(await verifyPersonalExport(process.argv[2]),null,2));}
  catch(error){process.stderr.write((error instanceof Error?error.message:'The export could not be verified.')+'\n');process.exitCode=1;}
}
