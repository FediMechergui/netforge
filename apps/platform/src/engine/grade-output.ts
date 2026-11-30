import type { AutomaticGrade } from '../assessment-schema.ts';

// Leave space for PostgreSQL jsonb's canonical spacing inside its 2 MiB record bound.
const MAX_BYTES=1536*1024;
/** Retain scores and assertion decisions; bounded diagnostic text must not sink a completed grade. */
export function gradeOutput(phase:'static'|'final',value:unknown):string {
  const result=structuredClone(value) as AutomaticGrade;
  for(const task of result.results)for(const assertion of task.assertions){
    if(assertion.detail&&assertion.detail.length>4096)assertion.detail=assertion.detail.slice(0,4093)+'...';
  }
  const serialize=()=>JSON.stringify({phase,result});
  let output=serialize();
  if(Buffer.byteLength(output)>MAX_BYTES){
    result.evidence={truncated:true};output=serialize();
  }
  if(Buffer.byteLength(output)>MAX_BYTES){
    for(const task of result.results)for(const assertion of task.assertions)delete assertion.detail;
    output=serialize();
  }
  if(Buffer.byteLength(output)>MAX_BYTES)throw new Error('output_limit');
  return output+'\n';
}
