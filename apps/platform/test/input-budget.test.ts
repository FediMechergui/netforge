import { describe,it,expect,vi } from 'vitest';
import { z } from 'zod';
import { parse } from '../src/http.ts';
import { inputBudget } from '../src/input-budget.ts';

describe('request validation work budget',()=>{
  it('rejects hostile collections before running schema validation',()=>{
    const schema=z.array(z.object({required:z.string()})).max(2),parseCall=vi.spyOn(schema,'safeParse');
    expect(()=>parse(schema,new Array(100_000).fill(null))).toThrow(/collection/);expect(parseCall).not.toHaveBeenCalled();
    const record=Object.fromEntries(Array.from({length:4097},(_,i)=>[i,{}]));expect(()=>inputBudget(record)).toThrow(/collection/);
  });
  it('caps depth and total work even when individual collections fit',()=>{
    let nested:unknown={};for(let i=0;i<25;i++)nested={value:nested};expect(()=>inputBudget(nested)).toThrow(/nesting/);
    const wide=Array.from({length:100},()=>new Array(2100).fill(null));expect(()=>inputBudget(wide)).toThrow(/value limit/);
    const cycle:any={};cycle.self=cycle;expect(()=>inputBudget(cycle)).toThrow(/nesting/);
    expect(()=>inputBudget(JSON.parse('{"__proto__":{"polluted":true}}'))).toThrow(/unsupported/);
  });
  it('preserves bounded evidence, binary captures and ordinary validation errors',()=>{
    const entries=Array.from({length:10_000},()=>({at:{now:0,dispatched:0},op:{op:'configure',device:'d_1',commands:['hostname R1']},traceHead:0}));
    expect(()=>inputBudget({journal:{entries}})).not.toThrow();expect(()=>inputBudget(new Uint8Array(6*1024*1024))).not.toThrow();
    expect(()=>parse(z.object({name:z.string().min(1)}),{name:''})).toThrow(/name/);
  });
});
