import { describe,it,expect } from 'vitest';
import { createSimulation } from '../../../packages/engine/src/sim/simulation.js';
import { labDocumentOf,type LabDocument } from '../../../packages/engine/src/contracts/lab-document.js';
import { ccna3TimeAndLogs } from '../../../packages/engine/src/sim/scenarios/ccna3/time.js';
import { parseLabDocument } from '../../../packages/engine/src/io/lab-schema.js';
import { replayEvidence,parseEvidence } from '../src/engine/evidence.ts';
import { engineOperation,validateContent } from '../src/engine/operations.ts';
import { contentFixture } from './content-fixture.ts';
import { learnerFeedback } from '../src/assessment-feedback.ts';
import {endpointFixture} from '../../../packages/engine/test/security.endpoint-fixture.js';
import { ETHICAL_ASSESSMENT_LABS } from '../../../packages/engine/src/sim/scenarios/ethical-assessment.js';
import { socEvidence } from '../../../packages/engine/src/sim/scenarios/soc-evidence.js';
import { incidentLabs } from '../../../packages/engine/src/sim/scenarios/soc-incidents.js';
import controls from '../../../packages/engine/test/fixtures/control-reviews.json';
import shifts from '../../../packages/engine/test/fixtures/soc-shifts.json';

it('keeps private traffic checks out of learner feedback',()=>{
  const doc=labDocumentOf(ccna3TimeAndLogs);
  const result=learnerFeedback({score:0,total:15,results:[{task:doc.tasks[0]!.id,pass:false,points:0,
    assertions:[{index:0,pass:false,detail:'hidden evidence',trial:{
      from:'DESK',server:'SERVER',workload:'red',path:'/hidden',tag:'test',outcome:'served',
    }}]}]},doc);
  expect(result.results[0]!.assertions[0]).toMatchObject({pass:false,index:0});
  expect(JSON.stringify(result)).not.toMatch(/hidden|trial/);
});

function recording(doc:LabDocument){
  const world=createSimulation({seed:doc.meta.seed});world.loadTopology(doc.topology);
  for(const f of doc.faults??[])world.injectFault(f.at,f.fault);
  world.runFor(90e9,{maxEvents:200_000});
  for(const [name,lines] of Object.entries(doc.solution??{})){
    const device=world.devices().find(d=>d.spec.name===name)!;expect(world.configure(device.id,lines).ok).toBe(true);
  }
  world.runFor(20e9,{maxEvents:200_000});
  return {journal:world.journal(),at:world.position(),topology:world.exportTopology()};
}
describe('recorded input evidence',()=>{
  it('replays the published range actor and refuses instructor identities, replacement endpoints and forged security state',()=>{
    const base=parseLabDocument(contentFixture().document),doc=parseLabDocument({...base,topology:{...base.topology,schema:'netforge.topology/1.5',devices:[...base.topology.devices,{id:'endpoint',type:'pc.nfpc',name:'WORKSTATION',position:{logical:[100,0]},endpoint:endpointFixture()}],security:{at:0,range:{
      format:'netforge.range/1',id:'school-security',scopeVersion:1,title:'Endpoint investigation',purpose:'Inspect a contained endpoint.',learnerActor:'student',duration:60e9,maxActions:20,maxConcurrent:4,
      actors:[{id:'student',role:'blue',devices:['endpoint']},{id:'teacher',role:'instructor',devices:['endpoint']}],targets:[{device:'endpoint',label:'Workstation',actions:['endpoint-command'],principals:{student:'alice',teacher:'root'}}],
    }}}});
    const world=createSimulation({seed:doc.meta.seed});world.loadTopology(doc.topology);world.securityCommand({kind:'range.accept',actor:'student',version:1,confirmation:true});
    world.securityCommand({kind:'range.start',actor:'student',family:'endpoint-command',source:'endpoint',target:'endpoint',input:{command:'echo observed > /docs/proof.txt',delay:5e9}});world.runUntil(7e9);
    const evidence=()=>({journal:world.journal(),at:world.position(),topology:world.exportTopology()}),good=evidence();
    expect(replayEvidence(doc,good,good.topology).sim.endpointState('endpoint')).toEqual(world.endpointState('endpoint'));
    const forged=structuredClone(good);if(forged.topology.devices[1]!.endpoint?.format==='netforge.endpoint-state/1')forged.topology.devices[1]!.endpoint.fixture.files.find(f=>f.path==='/docs/proof.txt')!.content='forged';
    expect(()=>replayEvidence(doc,forged,forged.topology)).toThrow('does not match');
    world.securityCommand({kind:'range.accept',actor:'teacher',version:1,confirmation:true});const instructor=evidence();
    expect(()=>replayEvidence(doc,instructor,instructor.topology)).toThrow('unauthorized range actor');
    const newHost={...structuredClone(good),journal:{...good.journal,entries:[...good.journal.entries,{at:good.at,traceHead:0,op:{op:'addDevice' as const,spec:{type:'pc.nfpc',endpoint:endpointFixture()}}}]}};
    expect(()=>replayEvidence(doc,newHost,newHost.topology)).toThrow('cannot add endpoint');
  });
  it('replays real commands and rejects changed origins, changed outputs and divergent positions',async()=>{
    const doc=parseLabDocument(contentFixture().document),evidence=recording(doc);
    expect(replayEvidence(doc,evidence,evidence.topology).applied).toBeGreaterThan(0);
    const origin=structuredClone(evidence);origin.journal.origin.topology!.devices[0]!.config='hostname Forged';
    expect(()=>replayEvidence(doc,origin,evidence.topology)).toThrow(/start/);
    const output=structuredClone(evidence.topology);output.devices[0]!.runningConfig='hostname Forged';
    expect(()=>replayEvidence(doc,evidence,output)).toThrow(/does not match/);
    const divergent=JSON.parse(JSON.stringify(evidence));divergent.journal.entries[0].traceHead++;
    expect(()=>replayEvidence(doc,divergent,evidence.topology)).toThrow(/different|trace/);
    const result=await engineOperation('grade',{content:contentFixture(),topology:evidence.topology,evidence}) as {score:number;evidence:{kind:string}};
    expect(result.score).toBe(10);expect(result.evidence.kind).toBe('replayed-input-journal');
  });
  it('grades runtime syslog evidence that a topology file alone cannot retain',async()=>{
    const all=labDocumentOf(ccna3TimeAndLogs),doc={...all,tasks:all.tasks.filter(t=>t.id==='syslog').map(t=>({...t,dependsOn:[]}))};
    expect(doc.tasks).toHaveLength(1);const evidence=recording(doc);
    const content={...contentFixture(),document:doc,solution:evidence.topology,hints:[]};
    expect(validateContent(content).issues.join(' ')).toContain('recorded runtime evidence');
    const report=validateContent({...content,solutionEvidence:evidence});
    expect(report.ready,report.issues.join(' ')).toBe(true);expect(report.solution!.score).toBe(report.solution!.total);expect(report.initial.score).toBe(0);
  },60_000);
  it('replays the assigned reviewer’s evidence and decisions for a school submission', async () => {
    const document = parseLabDocument(labDocumentOf(ETHICAL_ASSESSMENT_LABS[0]!));
    const sim = createSimulation({ seed: document.meta.seed });
    sim.loadTopology(document.topology);
    sim.runToIdle();
    sim.securityCommand({ kind: 'range.accept', actor: 'reviewer', version: 1, confirmation: true });
    for (const command of ['cat /records/authority', 'cat /records/request', 'echo library-staging > /report/asset',
      'echo offline-review > /report/method', 'echo request-signed-amendment > /report/exception']) {
      expect(sim.securityCommand({ kind: 'range.start', actor: 'reviewer', family: 'endpoint-command',
        source: 'review', target: 'review', input: { command } }).ok).toBe(true);
    }
    const topology = sim.exportTopology();
    const evidence = { topology, journal: sim.journal(), at: sim.position() };
    const content = { ...contentFixture(), document, solution: topology, hints: [] };
    expect(validateContent({ ...content, solutionEvidence: evidence })).toMatchObject({
      ready: true, initial: { score: 0 }, solution: { score: 100, total: 100 },
    });
    const result = await engineOperation('grade', { content, topology, evidence });
    expect(result).toMatchObject({ score: 100, total: 100, evidence: { kind: 'replayed-input-journal' } });
  });
  it('rejects excessive event budgets and unapproved scheduled faults',()=>{
    const doc=parseLabDocument(contentFixture().document),evidence=recording(doc);
    expect(()=>parseEvidence({...evidence,at:{dispatched:1_000_001,now:evidence.at.now}})).toThrow();
    const hostile=JSON.parse(JSON.stringify(evidence));hostile.journal.entries.unshift({at:{dispatched:0,now:0},traceHead:0,op:{op:'injectFault',at:0,fault:{id:'forged',kind:'power-loss',target:{device:'d_1'}}}});
    expect(()=>replayEvidence(doc,hostile,evidence.topology)).toThrow(/faults/);
  });
  for (const row of controls) it('verifies the saved control review for ' + row.id + ' from the original journal', async () => {
    const document = parseLabDocument(labDocumentOf(ETHICAL_ASSESSMENT_LABS.find(lab => lab.name === row.id)!));
    const sim = createSimulation({ seed: document.meta.seed });
    sim.loadTopology(document.topology);
    sim.runToIdle();
    expect(sim.securityCommand({ kind: 'range.accept', actor: 'reviewer', version: 1, confirmation: true }).ok).toBe(true);
    for (const command of ['assess open', 'assess test ' + row.controls, `assess save ${row.controls} ${row.labels} "${row.reason}" -`, 'assess open']) {
      const result = sim.securityCommand({ kind: 'range.start', actor: 'reviewer', source: 'review', target: 'review',
        family: 'endpoint-command', input: { command } });
      expect(result.ok, command).toBe(true);
    }
    const topology = sim.exportTopology(), evidence = { topology, journal: sim.journal(), at: sim.position() };
    const content = { ...contentFixture(), document, solution: topology, hints: [] };
    const report = validateContent({ ...content, solutionEvidence: evidence });
    expect(report.ready, report.issues.join(' ')).toBe(true);
    expect(await engineOperation('grade', { content, topology, evidence })).toMatchObject({
      score: 100, total: 100, evidence: { kind: 'replayed-input-journal' },
    });
    const altered = structuredClone(topology);
    const endpoint = altered.devices.find(device => device.id === 'review')!.endpoint!;
    if (!('fixture' in endpoint)) throw new Error('Expected a checkpoint in the submitted topology.');
    const record = endpoint.fixture.files.find(file => file.path === '/report/retest.json')!;
    record.content = 'manually replaced';
    expect(() => replayEvidence(document, evidence, altered)).toThrow(/does not match/);
  });
  for (const row of shifts) it('publishes and replays the reviewed case for ' + row.lab, async () => {
    const document = parseLabDocument(labDocumentOf(incidentLabs.find(lab => lab.name === row.lab)!));
    const sim = createSimulation({ seed: document.meta.seed });
    sim.loadTopology(document.topology);
    sim.runToIdle();
    const range = row.lab === 'soc-capstone';
    if (range) expect(sim.securityCommand({ kind: 'range.accept', actor: 'responder', version: 1, confirmation: true }).ok).toBe(true);
    const log = '/logs/school.jsonl';
    const commands = [
      'siem desk ' + log,
      ...(row.rule ? ['siem detect ' + log + ' ' + row.rule] : []),
      `siem open ${log} ${row.key} ${row.initial}`,
      `siem review ${log} ${row.key} 1 investigating high ${row.first} ${row.initial} "Reviewed the original evidence."`,
      ...(row.commands ?? []),
      `siem review ${log} ${row.key} 2 ${row.decision} ${row.confidence} ${row.final} ${row.ids} "${row.note}"`,
      `siem report ${log} ${row.key} 3`,
    ];
    for (const command of commands) {
      const result = sim.securityCommand(range
        ? { kind: 'range.start', actor: 'responder', source: 'review', target: 'review', family: 'endpoint-command', input: { command } }
        : { kind: 'endpoint-command', device: 'review', principal: 'analyst', command });
      expect(result.ok, command).toBe(true);
    }
    const topology = sim.exportTopology(), evidence = { topology, journal: sim.journal(), at: sim.position() };
    const content = { ...contentFixture(), document, solution: topology, hints: [] };
    const report = validateContent({ ...content, solutionEvidence: evidence });
    expect(report.ready, report.issues.join(' ')).toBe(true);
    expect(await engineOperation('grade', { content, topology, evidence })).toMatchObject({ score: 100, total: 100, evidence: { kind: 'replayed-input-journal' } });
    const forged = structuredClone(evidence);
    const checkpoint = forged.topology.devices.find(device => device.id === 'review')!.endpoint!;
    if (checkpoint.format !== 'netforge.endpoint-state/1') throw new Error('Missing desk checkpoint');
    checkpoint.incidents![0]!.history[2]!.note = 'Replaced after the submission.';
    expect(() => replayEvidence(document, forged, forged.topology)).toThrow('does not match');
  });
  it('grades both sides of an evidence handoff from the recorded school exercise', async () => {
    const document = parseLabDocument(labDocumentOf(socEvidence));
    const sim = createSimulation({ seed: document.meta.seed });
    sim.loadTopology(document.topology);
    sim.runToIdle();
    const log = '/records/incident.log', archive = '/exports/IR-19.evidence.json';
    const actions = [
      ['analyst', 'sha256sum ' + log], ['analyst', 'evidence collect ' + log],
      ['analyst', 'evidence note ' + log + ' "IR-19 from service owner"'], ['analyst', 'evidence handoff ' + log + ' archivist'],
      ['archivist', 'evidence export ' + log + ' ' + archive], ['archivist', 'evidence verify ' + archive],
    ] as const;
    for (const [principal, command] of actions) expect(sim.securityCommand({ kind: 'endpoint-command', device: 'review', principal, command }).ok).toBe(true);
    const topology = sim.exportTopology(), evidence = { topology, journal: sim.journal(), at: sim.position() };
    const content = { ...contentFixture(), document, solution: topology, hints: [] };
    const report = validateContent({ ...content, solutionEvidence: evidence });
    expect(report.ready, report.issues.join(' ')).toBe(true);
    expect(await engineOperation('grade', { content, topology, evidence })).toMatchObject({ score: 100, total: 100, evidence: { kind: 'replayed-input-journal' } });
  });
});
