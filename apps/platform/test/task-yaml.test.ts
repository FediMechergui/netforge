import { describe,it,expect } from 'vitest';
import { parseTaskYaml } from '../src/engine/task-yaml.ts';
import { stringifyYaml } from '../../../packages/engine/src/automation/data/yaml.js';
import { contentFixture } from './content-fixture.ts';
import { runEngine } from '../src/engine-service.ts';

describe('YAML task authoring',()=>{
  const fixture=()=>contentFixture().document;
  it('round-trips canonical tasks and validates abbreviated structured checks',()=>{
    const document=fixture();expect(parseTaskYaml(stringifyYaml(JSON.parse(JSON.stringify({tasks:document.tasks}))),document)).toEqual(document.tasks);
    const tasks=parseTaskYaml(`tasks:
  - id: checks
    description: Configure and inspect the router
    points: 10
    feedback_on_fail: Inspect the configured values.
    assertions:
      - config: {device: R1, path: hostname, equals: Campus}
        misconception: identity
      - state: {device: R1, table: stp, where: {vlan: 10}, field: role, equals: designated}
      - counters: {device: R1, interface: Gi0/0, field: acl_denies, greater_than: 0}
      - negative:
          description: A blocked route
          connectivity: {from: R1, to: R1, protocol: icmp}
      - path: {from: R1, to: R1, must_traverse: [R1], must_not_traverse: []}
      - expression: 'config("R1", "hostname").includes("Campus")'
`,document);
    expect(tasks[0]).toMatchObject({title:'Configure and inspect the router',feedbackOnFail:'Inspect the configured values.',assertions:[
      {kind:'config',device:'R1',path:'hostname',equals:'Campus',misconception:'identity'},
      {kind:'table',device:'R1',table:'stp',where:{vlan:10,role:'designated'},exists:true},
      {kind:'counter',device:'R1',port:'Gi0/0',counter:'aclDenies',op:'gt',value:0},
      {kind:'connectivity',from:'R1',to:'R1',proto:'icmp',expect:'fail'},
      {kind:'path',from:'R1',to:'R1',via:['R1'],notVia:[]},
      {kind:'expression',source:'config("R1", "hostname").includes("Campus")'},
    ]});
  });
  it('preserves both intervals in recovery path checks and rejects an ambiguous restore', () => {
    const source = `tasks:
  - id: restore
    points: 10
    assertions:
      - path:
          from: R1
          to: R1
          after:
            - shutdown: {device: R1, port: GigabitEthernet0/1}
          settleMs: 14000
          afterRestoreMs: 4200`;
    expect(parseTaskYaml(source, fixture())[0]!.assertions[0]).toEqual({
      kind: 'path', from: 'R1', to: 'R1', after: [{ shutdown: { device: 'R1', port: 'GigabitEthernet0/1' } }],
      settleMs: 14000, afterRestoreMs: 4200,
    });
    expect(() => parseTaskYaml(source.replace('shutdown: {device: R1, port: GigabitEthernet0/1}', 'powerOff: R1'), fixture())).toThrow(/afterRestoreMs/);
    expect(() => parseTaskYaml(source.replace('4200', '4200.5'), fixture())).toThrow(/afterRestoreMs/);
  });

  it('parses timing bounds without silently discarding unsupported conditions',()=>{
    const task={id:'recover',points:10,assertions:[{timing:{fault:{powerOff:'R1'},protocol:'routing',only:'ospf',within_seconds:60}}]};
    expect(parseTaskYaml(JSON.stringify({tasks:[task]}),fixture())[0]!.assertions[0]).toMatchObject({kind:'convergence',withinMs:60000});
    expect(()=>parseTaskYaml(JSON.stringify({tasks:[{...task,assertions:[{connectivity:{from:'R1',to:'R1',expect:'success',max_latency_ms:20}}]}]}),fixture())).toThrow(/max_latency_ms/);
  });
  it.each([
    'tasks: []\nsolution: secret',
    'tasks: &list []',
    'tasks: !!js/function true',
    'tasks: []\ntasks: []',
    '{"tasks":[{"id":"bad","points":10,"assertions":[{"expression":"process.exit()"}]}]}',
    '{"tasks":[{"id":"bad","points":10,"assertions":[{"config":{"device":"unknown","path":"hostname"}}]}]}',
    '{"tasks":[{"id":"bad","points":10,"depends_on":["missing"],"assertions":[{"expression":"true"}]}]}',
    '{"tasks":[{"id":"bad","points":10,"assertions":[{"config":{"device":"R1","path":"hostname"},"port":{}}]}]}',
  ])('refuses malformed or unauthorized definitions %s',text=>expect(()=>parseTaskYaml(text,fixture())).toThrow());
  it('publishes gradeable custom tasks using the same isolated engine operation',async()=>{
    const content=contentFixture(),parsed=await runEngine<{tasks:unknown[]}>('taskYaml',{text:`tasks:
  - id: hostname
    title: Router identity
    description: Name the router Campus.
    points: 10
    assertions:
      - expression: 'config("R1", "hostname").includes("Campus")'
        feedback_on_fail: Check the hostname.
`,document:content.document});
    const report=await runEngine<any>('validate',{...content,document:{...content.document,tasks:parsed.tasks}});expect(report.ready,JSON.stringify(report.issues)).toBe(true);expect(report.initial.score).toBe(0);expect(report.solution.score).toBe(10);
  });
});
