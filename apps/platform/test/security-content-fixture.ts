import {endpointFixture} from '../../../packages/engine/test/security.endpoint-fixture.js';
import {topologyFromJson,type RangeDefinition,type Topology} from '../../../packages/engine/src/index.js';
import {contentFixture} from './content-fixture.ts';

/** A published identity boundary alongside the existing router assessment. */
export function securityContentFixture(){
  const content=contentFixture(),endpoint=endpointFixture();endpoint.jobs=[];
  const range:RangeDefinition={format:'netforge.range/1',id:'school-endpoint',scopeVersion:1,title:'School endpoint',purpose:'Inspect the assigned simulated workstation.',learnerActor:'blue',duration:3600e9,maxActions:30,maxConcurrent:4,
    actors:[{id:'blue',role:'blue',devices:['endpoint']},{id:'teacher',role:'instructor',devices:['endpoint']}],targets:[{device:'endpoint',label:'Workstation',actions:['endpoint-command'],principals:{blue:'alice',teacher:'root'}}]};
  const extend=(topology:Topology):Topology=>({...topology,schema:'netforge.topology/1.5',devices:[...topology.devices,{id:'endpoint',type:'pc.nfpc',name:'Workstation',position:{logical:[200,0]},endpoint}],security:{at:0,range}});
  return {...content,document:{...content.document,topology:extend(topologyFromJson(JSON.stringify(content.document.topology)))},solution:extend(topologyFromJson(JSON.stringify(content.solution)))};
}
