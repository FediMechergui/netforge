import { parseYaml } from '../../../../packages/engine/src/automation/data/yaml.js';
import { parseLabDocument,MAX_LAB_TASKS } from '../../../../packages/engine/src/io/lab-schema.js';
import type { LabTask } from '../../../../packages/engine/src/contracts/scenario.js';
import { inputBudget } from '../input-budget.ts';

function object(value:unknown):Record<string,unknown>{if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('Task YAML requires a mapping here.');return value as Record<string,unknown>;}
function alias(value:Record<string,unknown>,from:string,to:string):void{
  if(value[from]===undefined)return;if(value[to]!==undefined)throw new Error('Use either '+from+' or '+to+', not both.');value[to]=value[from];delete value[from];
}
function assertion(input:unknown):Record<string,unknown>{
  const value={...object(input)};alias(value,'feedback_on_fail','feedback');
  let kind=value.kind,body:Record<string,unknown>;
  if(typeof kind==='string')body=value;
  else{
    const keys=Object.keys(value).filter(key=>key!=='feedback'&&key!=='misconception');
    if(keys.length!==1)throw new Error('An assertion must contain one kind or an explicit kind field.');kind=keys[0]!;
    const payload=value[kind as string];body={...object(typeof payload==='string'&&kind==='expression'?{source:payload}:payload),kind};
    for(const note of ['feedback','misconception'])if(value[note]!==undefined){if(body[note]!==undefined)throw new Error('The assertion repeats '+note+'.');body[note]=value[note];}
  }
  alias(body,'feedback_on_fail','feedback');
  if(kind==='negative'){
    const {kind:_,description:__,feedback,misconception,...nested}=body,result=assertion(nested);
    if(result.kind!=='connectivity')throw new Error('A negative wrapper needs a connectivity assertion; other checks use explicit false/absence expectations.');
    return {...result,expect:'fail',...(feedback===undefined?{}:{feedback}),...(misconception===undefined?{}:{misconception})};
  }
  if(kind==='state'){
    body.kind='table';const where={...object(body.where??{})};
    if(body.field!==undefined){if(typeof body.field!=='string'||body.equals===undefined)throw new Error('A state field needs an expected value.');if(Object.hasOwn(where,body.field))throw new Error('The state field is already constrained in where.');where[body.field]=body.equals;delete body.field;delete body.equals;}
    body.where=where;body.exists??=true;
  }
  if(kind==='connectivity'){alias(body,'protocol','proto');if(body.then!==undefined){if(!Array.isArray(body.then))throw new Error('Follow-up assertions must be a list.');body.then=body.then.map(assertion);}}
  if(kind==='path'){alias(body,'must_traverse','via');alias(body,'must_not_traverse','notVia');}
  if(kind==='counters'){
    body.kind='counter';alias(body,'interface','port');alias(body,'field','counter');if(body.counter==='acl_denies')body.counter='aclDenies';
    for(const [name,op] of [['greater_than','gt'],['less_than','lt'],['equals','eq']] as const)if(body[name]!==undefined){if(body.op!==undefined||body.value!==undefined)throw new Error('A counter needs one comparison.');body.op=op;body.value=body[name];delete body[name];}
  }
  if(kind==='timing'){body.kind='convergence';alias(body,'within_seconds','withinMs');if(body.withinMs!==undefined&&input&&typeof input==='object'){
    const raw=object(input),payload=typeof raw.kind==='string'?raw:object(raw.timing);if(payload.within_seconds!==undefined){if(typeof body.withinMs!=='number')throw new Error('Timing bounds must be numeric.');body.withinMs*=1000;}
  }}
  return body;
}
export function parseTaskYaml(text:string,document:unknown):LabTask[]{
  if(typeof text!=='string'||text.length>256*1024)throw new Error('Task YAML must fit within 256 KiB.');
  const parsed=parseYaml(text);if(!parsed.ok)throw new Error(`Task YAML line ${parsed.error.line}, column ${parsed.error.column}: ${parsed.error.message}`);
  inputBudget(parsed.value);const value=object(parsed.value);
  if(Object.keys(value).some(key=>key!=='tasks')||!Array.isArray(value.tasks)||value.tasks.length>MAX_LAB_TASKS)throw new Error('Use a tasks mapping containing at most '+MAX_LAB_TASKS+' tasks.');
  const tasks=value.tasks.map(input=>{const task={...object(input)};task.title??=task.description??task.id;task.description??='';alias(task,'feedback_on_fail','feedbackOnFail');alias(task,'depends_on','dependsOn');if(!Array.isArray(task.assertions))throw new Error('Every automatic task needs an assertions list.');task.assertions=task.assertions.map(assertion);return task;});
  return parseLabDocument({...object(document),tasks}).tasks as LabTask[];
}
