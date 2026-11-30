import { describe,it,expect } from 'vitest';
import { evaluateExpression,validateExpression,expressionNeedsEvidence,type ExpressionContext } from '../src/core/expression.js';
import { createSimulation } from '../src/sim/simulation.js';
import { parseLabDocument } from '../src/io/lab-schema.js';
import { evaluateLab } from '../src/sim/lab-checks.js';
import { scenarioOf } from '../src/contracts/lab-document.js';
import { gradeTopology } from '../src/sim/grade.js';

const devices=[{name:'R1',power:true,ports:[{id:'Gi0/1',up:true},{id:'Gi0/2',up:false}]},{name:'R2',power:false,ports:[]}];
const context:ExpressionContext={devices,links:[],now:90e9,device:name=>devices.find(d=>d.name===name),config:()=>['Campus'],table:()=>[{vlan:10,role:'root'},{vlan:20,role:'designated'}]};
describe('bounded read-only JavaScript predicates',()=>{
  it.each([
    'config("R1", "hostname").includes("Campus")',
    'devices.filter(d => d.power).length === 1',
    'device("R1").ports.some((port, index) => port.up && index === 0)',
    'table("R1", "stp").every(row => [10, 20].includes(row.vlan))',
    'devices.map(d => d.name).at(-1) === "R2"',
    'now / 1e9 === 90 && Math.max(3, 2) === 3',
    '!(2 + 3 * 4 === 13) && Math.abs(-4) === 4',
    '(device("missing") ?? device("R1")).power === true',
    'true ? " campus ".trim().toUpperCase() === "CAMPUS" : false',
    'Number("42") === 42 && String(7) === "7" && Boolean(1)',
    'false && device("missing").power || true',
  ])('evaluates deterministic expression %s',source=>{expect(evaluateExpression(source,context)).toBe(true);});
  it.each([
    'process.exit()', 'globalThis.fetch("https://example.com")', 'new Function("return true")()',
    'devices.constructor.constructor("return process")()', '(() => true)()', 'import("node:fs")',
    'device("R1").power = false', 'while (true) {}', 'Math.random() > 0', 'device("R1").__proto__',
    'unknownValue === true', 'true; false', '1 == "1"', '(() => { return true })()',
  ])('rejects executable or unsupported syntax %s',source=>{expect(()=>validateExpression(source)).toThrow(/Expression/);});
  it('refuses computed prototype access, mutation methods, accessors and non-boolean results',()=>{
    for(const source of ['devices["con" + "structor"] === null','devices.push(3)','devices.splice(0,1)','device("R1").power','2 / 0 > 1']){
      if(source==='device("R1").power')expect(evaluateExpression(source,context)).toBe(true);else expect(()=>evaluateExpression(source,context)).toThrow(/Expression/);
    }
    expect(()=>evaluateExpression('devices.length',context)).toThrow(/true or false/);
    let calls=0;const hostile={get value(){calls++;return true;}};expect(()=>evaluateExpression('device("R1").value',{...context,device:()=>hostile})).toThrow(/accessors/);expect(calls).toBe(0);expect(devices).toHaveLength(2);
  });
  it('bounds source, nesting, collection scans and arithmetic',()=>{
    expect(()=>validateExpression(' '.repeat(8193)+'true')).toThrow(/8,192/);expect(()=>validateExpression('('.repeat(40)+'true'+')'.repeat(40))).toThrow(/nesting/);
    const many=new Array(1000).fill(1);expect(()=>evaluateExpression('devices.every(a => devices.every(b => a === b))',{...context,devices:many})).toThrow(/budget/);
    expect(()=>evaluateExpression('devices.every(d => true)',{...context,devices:new Array(10001).fill(1)})).toThrow(/10,000/);
    expect(()=>evaluateExpression('1 / 0 === 3',context)).toThrow(/finite/);
  });
  it('distinguishes configuration predicates from recorded runtime observations',()=>{
    expect(expressionNeedsEvidence('config("R1", "hostname").includes("Campus")')).toBe(false);
    for(const source of ['now > 1','devices.every(d => d.power)','table("R1", "syslog-messages").length > 0','device("R1").power','links.length > 0'])expect(expressionNeedsEvidence(source)).toBe(true);
  });
  it('grades structured AST and table state without changing simulation or existing lab formats',()=>{
    const doc=parseLabDocument({format:'netforge.lab/1',meta:{name:'custom-expression',version:1,title:'Custom expression',seed:7},topology:{schema:'netforge.topology/1.1',seed:7,devices:[{id:'d_1',type:'router.nf2911',name:'R1',position:{logical:[0,0]},config:'hostname R1\n'}],links:[]},tasks:[{id:'identity',title:'Router identity',description:'Set the hostname.',points:10,assertions:[{kind:'expression',source:'config("R1", "hostname").includes("Campus") && device("R1").power',feedback:'Check the configured hostname.',misconception:'device.identity'}]}]});
    const sim=createSimulation({seed:7});sim.loadTopology(doc.topology);sim.runUntil(90e9);expect(evaluateLab(sim,scenarioOf(doc)).score).toBe(0);
    sim.configure(sim.devices()[0]!.spec.id,['hostname Campus']);const before=JSON.stringify(sim.exportTopology()),trace=sim.trace(0).events.length,now=sim.now;
    expect(evaluateLab(sim,scenarioOf(doc)).score).toBe(10);expect(JSON.stringify(sim.exportTopology())).toBe(before);expect(sim.trace(0).events.length).toBe(trace);expect(sim.now).toBe(now);
    expect(()=>parseLabDocument({...doc,tasks:[{...doc.tasks[0],assertions:[{kind:'expression',source:'process.exit()'}]}]})).toThrow(/unavailable/);
    const fromFile=gradeTopology(doc,sim.exportTopology());expect(fromFile.results[0]?.status).toBe('not-gradable-headless');expect(fromFile.results[0]?.assertions[0]?.detail).toContain('recorded simulation evidence');
    const configOnly=parseLabDocument({...doc,tasks:[{...doc.tasks[0],assertions:[{kind:'expression',source:'config("R1", "hostname").includes("Campus")'}]}]});expect(gradeTopology(configOnly,sim.exportTopology()).score).toBe(10);
    const limit=parseLabDocument({...doc,tasks:[{...doc.tasks[0],assertions:[{kind:'expression',source:'['+new Array(150).fill('1').join(',')+'].every(n => config("R1", "hostname").length > 0)',feedback:'Review the custom predicate.',misconception:'must-not-tag-a-limit'}]}]});
    const limited=evaluateLab(sim,scenarioOf(limit));expect(limited.results[0]?.status).toBe('needs-review');expect(limited.results[0]?.assertions[0]?.status).toBe('needs-review');expect(limited.results[0]?.misconception).toBeUndefined();expect(limited.results[0]?.assertions[0]?.detail).toContain('128 state reads');
  });
});
