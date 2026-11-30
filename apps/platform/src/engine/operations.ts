import { parseLabDocument,parseSavedLabState } from '../../../../packages/engine/src/io/lab-schema.js';
import { parseTopology } from '../../../../packages/engine/src/io/schema.js';
import { gradeTopology,lastScheduledFaultAt } from '../../../../packages/engine/src/sim/grade.js';
import { createSimulation } from '../../../../packages/engine/src/sim/simulation.js';
import { parseConfigText } from '../../../../packages/engine/src/cli/config-ast.js';
import type { ConfigNode } from '../../../../packages/engine/src/contracts/config.js';
import type { LabDocument } from '../../../../packages/engine/src/contracts/lab-document.js';
import type { LabAssertion,LabTask } from '../../../../packages/engine/src/contracts/scenario.js';
import type { Topology } from '../../../../packages/engine/src/contracts/topology.js';
import { contentSchema,type LabContent,type ValidationReport } from '../content-schema.ts';
import { importArchive } from './archive.ts';
import { parseEvidence,replayEvidence,withoutLab } from './evidence.ts';
import { evaluateLab } from '../../../../packages/engine/src/sim/lab-checks.js';
import { scenarioOf } from '../../../../packages/engine/src/contracts/lab-document.js';
import { parseTaskYaml } from './task-yaml.ts';

export type CheckedContent=LabContent & {document:LabDocument;solution?:Topology};
function topology(value:unknown):Topology {
  const result=parseTopology(value);
  if(result.devices.length>200||result.links.length>1000)throw new Error('School labs support at most 200 devices and 1,000 links.');
  const world=createSimulation({seed:result.seed,journal:false});world.loadTopology(result);
  return result;
}
export function normalizeContent(value:unknown):CheckedContent {
  const content=contentSchema.parse(value),document=parseLabDocument(content.document);
  topology(document.topology);
  const solution=content.solution===undefined?undefined:topology(content.solution);
  if(content.solutionEvidence!==undefined)parseEvidence(content.solutionEvidence);
  if(solution&&solution.seed!==document.meta.seed)throw new Error('Initial state and solution must use the lab seed.');
  if(document.topology.seed!==document.meta.seed)throw new Error('The document and initial topology must use the same seed.');
  const ids=new Set(document.tasks.map(t=>t.id));
  for(const task of content.manualRubric){if(ids.has(task.id))throw new Error('Task and rubric identifiers must be unique.');ids.add(task.id);}
  const objectiveIds=new Set(content.objectives.map(o=>o.id));
  if(objectiveIds.size!==content.objectives.length)throw new Error('Objective identifiers must be unique.');
  for(const [task,objectives] of Object.entries(content.taskObjectives))if(!ids.has(task)||objectives.some(id=>!objectiveIds.has(id)))throw new Error('Objective links must name existing tasks and objectives.');
  for(const criterion of content.manualRubric)if(criterion.objective&&!objectiveIds.has(criterion.objective))throw new Error('A rubric objective does not exist.');
  const hints=new Set<string>();
  for(const hint of content.hints){if(!ids.has(hint.task)||hints.has(hint.id))throw new Error('Hints need unique identifiers and an existing task.');hints.add(hint.id);}
  return {...content,document,solution};
}
export function validateContent(value:unknown):ValidationReport {
  const content=normalizeContent(value),doc=content.document;
  const issues:string[]=[];
  const mapped=new Set([...Object.values(content.taskObjectives).flat(),...content.manualRubric.flatMap(r=>r.objective?[r.objective]:[])]);
  const warnings=content.objectives.filter(o=>!mapped.has(o.id)).map(o=>`Objective ${o.id} has no linked automatic task or rubric criterion.`);
  if(!doc.meta.instructions?.trim())issues.push('Add instructions for learners.');
  if(!content.objectives.length)issues.push('Add at least one learning objective.');
  if(!doc.tasks.length&&!content.manualRubric.length)issues.push('Add an automatic task or a manual rubric criterion.');
  if(!content.solution)issues.push('Capture a reference solution.');
  const initialWorld=createSimulation({seed:doc.meta.seed,journal:false});initialWorld.loadTopology(doc.topology);
  for(const f of doc.faults??[])initialWorld.injectFault(f.at,f.fault);
  initialWorld.runUntil(Math.max(90e9,lastScheduledFaultAt(doc)),{maxEvents:200_000});
  const initial=evaluateLab(initialWorld,scenarioOf(doc)),solution=content.solution
    ?content.solutionEvidence?evaluateLab(replayEvidence(doc,content.solutionEvidence,content.solution).sim,scenarioOf(doc)):gradeTopology(doc,content.solution)
    :null;
  if(solution){
    for(const result of solution.results){
      if('status' in result&&result.status==='not-gradable-headless')issues.push(`Task ${result.task} requires recorded runtime evidence; a topology capture cannot prove it.`);
      else if(!result.pass)issues.push(`The reference solution does not pass task ${result.task}.`);
    }
    for(const result of initial.results)if(result.pass)issues.push(`Initial state already passes task ${result.task}; remove it or make the initial task unfinished.`);
  }
  return {ready:issues.length===0,issues,warnings,initial,solution,manualPoints:content.manualRubric.reduce((sum,t)=>sum+t.points,0)};
}
/** Derive exact config assertions from AST nodes; commands and terminal output are never scraped. */
function paths(root:ConfigNode):Map<string,string[][]>{
  const found=new Map<string,string[][]>();
  function visit(node:ConfigNode,parent:string){
    const path=parent?parent+'.'+node.key:node.key;
    if(node.children.length){const prefix=path+(node.args.length?'.'+node.args.join('.'):'');for(const child of node.children)visit(child,prefix);}
    else{const values=found.get(path)??[];values.push(node.args);found.set(path,values);}
  }
  for(const node of root.children)visit(node,'');return found;
}
export function proposeAssertions(value:unknown):{tasks:LabTask[];warnings:string[]}{
  const content=normalizeContent(value);
  if(!content.solution)throw new Error('Capture an initial state and a solution before comparing them.');
  const tasks:LabTask[]=[],warnings:string[]=[];
  // Boot both captures so implicit model defaults do not turn into spurious proposed tasks.
  const settled=(input:Topology)=>{const world=createSimulation({seed:input.seed,journal:false});world.loadTopology(input);world.runFor(90e9,{maxEvents:100_000});return world.exportTopology();};
  const initialState=settled(content.document.topology),solutionState=settled(content.solution);
  for(const device of solutionState.devices){
    const before=initialState.devices.find(d=>d.id===device.id);
    if(!before){warnings.push(`Device ${device.name} is new. Add connectivity or device-state checks for this build task.`);continue;}
    const initial=paths(parseConfigText(before.runningConfig??before.config??'').root),solved=paths(parseConfigText(device.runningConfig??device.config??'').root);
    for(const path of new Set([...initial.keys(),...solved.keys()])){
      if(JSON.stringify(initial.get(path))===JSON.stringify(solved.get(path)))continue;
      // Secrets are valid configuration but should not become visible answer strings in a proposed rubric.
      if(/password|secret|community|key-string|authentication-key/i.test(path)){warnings.push(`Review the secret configuration on ${device.name}; use a behavioral security check.`);continue;}
      const values=solved.get(path),assertions:LabAssertion[]=values?.length
        ?values.map(equals=>({kind:'config',device:device.name,path,equals,count:values.length}))
        :[{kind:'config',device:device.name,path,exists:false}];
      if(tasks.length===100){warnings.push('The comparison reached 100 proposals. Review and group tasks before another comparison.');return {tasks,warnings};}
      tasks.push({id:`proposed-${tasks.length+1}`,title:`${device.name}: ${path}`,description:`Configure ${path} on ${device.name}.`,points:10,assertions});
    }
  }
  return {tasks,warnings};
}
/** The student package is constructed by allowlist, never by deleting a few known secret fields. */
export function studentContent(value:unknown){
  const c=normalizeContent(value),d=c.document;
  const initial=structuredClone(d.topology);delete initial.lab;
  return {format:'netforge.student-lab/1',title:d.meta.title,instructions:d.meta.instructions??'',labType:c.labType,sharedRequired:!!d.faults?.length,
    objectives:c.objectives,taskObjectives:c.taskObjectives,attachments:c.attachments,difficulty:c.difficulty,estimatedMinutes:c.estimatedMinutes,
    initial,tasks:d.tasks.map(t=>({id:t.id,title:t.title,description:t.description,points:t.points,dependsOn:t.dependsOn??[]})),
    manualRubric:c.manualRubric.map(t=>({id:t.id,title:t.title,description:t.description,points:t.points,objective:t.objective})),
    hints:c.hints.map(h=>({id:h.id,task:h.task,penalty:h.penalty}))};
}
export async function engineOperation(operation:string,input:unknown):Promise<unknown>{
  switch(operation){
    case 'normalize':return normalizeContent(input);
    case 'validate':return validateContent(input);
    case 'propose':return proposeAssertions(input);
    case 'student':return studentContent(input);
    case 'topology':return topology(input);
    case 'fault':return parseSavedLabState({lab:{pendingFaults:[{at:0,fault:input}]}}).pendingFaults[0]!.fault;
    case 'taskYaml':{const data=input as {text:string;document:unknown};return {tasks:parseTaskYaml(data.text,data.document)};}
    case 'archive':return topology(importArchive(input));
    case 'workspace':{
      const data=input as {topology:unknown;evidence?:unknown};
      return {topology:topology(data.topology),...(data.evidence===undefined?{}:{evidence:parseEvidence(data.evidence)})};
    }
    case 'grade':{
      const data=input as {content:unknown;topology:unknown;evidence?:unknown;instructorFaults?:unknown;authorizedOrigin?:unknown};const c=normalizeContent(data.content);
      const submission=topology(data.topology);submission.seed=c.document.meta.seed;
      if(data.evidence){
        const replay=replayEvidence(c.document,data.evidence,submission,data.instructorFaults,data.authorizedOrigin),grade=evaluateLab(replay.sim,scenarioOf(c.document));
        const trace=replay.sim.trace(0).events.map(event=>Object.fromEntries(Object.entries(event).filter(([key,value])=>['at','kind','device','port','link','reason','pdu','proto'].includes(key)&&['string','number','boolean'].includes(typeof value))));
        return {...grade,evidence:{kind:'replayed-input-journal',position:replay.position(),entries:replay.applied,trace}};
      }
      if(c.document.faults?.length)throw new Error('Recorded work is required for this fault scenario.');
      return gradeTopology(c.document,withoutLab(submission));
    }
    case 'staticGrade':{
      const data=input as {content:unknown;topology:unknown};const c=normalizeContent(data.content),submission=withoutLab(topology(data.topology));submission.seed=c.document.meta.seed;
      const staticKinds=new Set(['config','port','link']);
      const tasks=c.document.tasks.map(task=>({...task,assertions:task.assertions.filter(a=>staticKinds.has(a.kind))})).filter(t=>t.assertions.length);
      const result=gradeTopology({...c.document,tasks},submission);
      let score=0;
      const results=c.document.tasks.map(task=>{
        const checked=result.results.find(r=>r.task===task.id);let current=0;
        const assertions=task.assertions.map((a,index)=>staticKinds.has(a.kind)?{...checked!.assertions[current++]!,index}:{index,pass:false,status:'needs-review',detail:'This behavioral check needs a completed grading run.'});
        const complete=assertions.every(a=>!('status' in a)&&a.pass);if(complete)score+=task.points;
        return {task:task.id,pass:complete,points:complete?task.points:0,assertions,...(assertions.some(a=>'status' in a)?{status:'needs-review'}:{})};
      });
      return {lab:c.document.meta.name,score,total:c.document.tasks.reduce((n,t)=>n+t.points,0),results,review:true};
    }
    default:throw new Error('Unknown engine operation.');
  }
}
