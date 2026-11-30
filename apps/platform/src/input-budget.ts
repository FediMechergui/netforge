import { ApiError } from './errors.ts';

/** Bound work before a schema can accumulate one validation issue per input member. */
export function inputBudget(value:unknown):void {
  let remaining=200_000;
  const reject=()=>{throw new ApiError(413,'input_complexity','This request exceeds the supported collection, nesting or value limit.');};
  function visit(item:unknown,depth:number):void {
    if(--remaining<0||depth>24)reject();
    if(item instanceof Uint8Array){if(item.byteLength>6*1024*1024)reject();return;}
    if(!item||typeof item!=='object')return;
    if(Array.isArray(item)){
      if(item.length>10_000)reject();
      for(const entry of item)visit(entry,depth+1);
      return;
    }
    let keys=0;
    // Enumerate incrementally; Object.entries would allocate the entire hostile collection first.
    for(const key in item)if(Object.hasOwn(item,key)){
      if(++keys>4096)reject();
      if(key==='__proto__'||key==='constructor'||key==='prototype')throw new ApiError(400,'input_key','This request contains an unsupported object field.');
      visit((item as Record<string,unknown>)[key],depth+1);
    }
  }
  visit(value,0);
}
