/** Versioned security payload validation, shared by file import and the world constructor. */
import {z} from 'zod';
import type {PersistedEndpoint,TopologySecurity} from '../contracts/security.js';
import type {TopologyDevice} from '../contracts/topology.js';
import {parseEndpointCheckpoint,parseEndpointFixture} from './endpoint-schema.js';
import {parseRangeDefinition,rangeInputBudget} from './range-schema.js';
import {SecurityRange} from './range.js';
import {endpointCommandDriver} from './range-endpoints.js';

export const MAX_SECURITY_ENDPOINTS=16;
export const MAX_SECURITY_FIXTURE_CHARS=8_388_608;
export const SECURITY_ACTION_FAMILIES=Object.freeze(['endpoint-command']);
/** Bound aggregate work before a schema clones any endpoint array. Shared references count for every occurrence. */
export function securityTopologyBudget(value:unknown):void{
  if(!value||typeof value!=='object')return;
  const raw=Object.getOwnPropertyDescriptors(value),deviceField=raw['devices'],securityField=raw['security'];
  if(deviceField?.get||deviceField?.set||securityField?.get||securityField?.set)throw new Error('Security topology cannot contain accessors.');
  const devices=deviceField?.value;if(!Array.isArray(devices))return;
  const inputs:unknown[]=[];
  for(const device of devices){
    if(!device||typeof device!=='object')continue;const field=Object.getOwnPropertyDescriptor(device,'endpoint');
    if(field?.get||field?.set)throw new Error('Security topology cannot contain accessors.');
    if(field?.value!==undefined)inputs.push(field.value);
  }
  if(inputs.length>MAX_SECURITY_ENDPOINTS)throw new Error(`A security world supports at most ${MAX_SECURITY_ENDPOINTS} endpoints.`);
  if(securityField?.value!==undefined)inputs.push(securityField.value);
  let entries=0,characters=0;const seen=new Set<object>();
  function visit(item:unknown,depth:number):void{
    if(++entries>1_000_000||depth>20)throw new Error('Security topology exceeds its structure budget.');
    if(typeof item==='string')characters+=item.length;
    if(item&&typeof item==='object'){
      if(seen.has(item))throw new Error('Security topology cannot contain cycles.');seen.add(item);
      const fields=Object.getOwnPropertyDescriptors(item),keys=Object.keys(fields);if(keys.length>8193)throw new Error('Security topology collection is too large.');
      for(const key of keys){characters+=key.length;const field=fields[key]!;if(field.get||field.set)throw new Error('Security topology cannot contain accessors.');visit(field.value,depth+1);}seen.delete(item);
    }else if(typeof item==='function'||typeof item==='symbol'||typeof item==='bigint')throw new Error('Security topology must contain JSON data.');
    if(characters>16_777_216)throw new Error('Security topology exceeds its text budget.');
  }
  for(const input of inputs)visit(input,0);
}

/** Canonical object key order without changing ordered arrays, rule priority or the original value. */
export function canonicalSecurity<T>(value:T):T{
  return JSON.parse(JSON.stringify(value,(_key,item:unknown)=>item&&typeof item==='object'&&!Array.isArray(item)?Object.fromEntries(Object.entries(item).sort(([a],[b])=>a<b?-1:a>b?1:0)):item)) as T;
}
export function parsePersistedEndpoint(value:unknown):PersistedEndpoint{
  if(value&&typeof value==='object'&&Object.getOwnPropertyDescriptor(value,'format')?.value==='netforge.endpoint-state/1')return parseEndpointCheckpoint(value);
  return parseEndpointFixture(value);
}
const header=z.object({at:z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),range:z.unknown().optional()}).strict();
export function parseTopologySecurity(value:unknown,devices:readonly TopologyDevice[]):TopologySecurity{
  const endpoints=devices.filter(d=>d.endpoint!==undefined);
  if(endpoints.length>MAX_SECURITY_ENDPOINTS)throw new Error(`A security world supports at most ${MAX_SECURITY_ENDPOINTS} endpoints.`);
  const raw=header.parse(value),ids=devices.map(d=>d.id);
  const fixtureSize=endpoints.reduce((sum,d)=>sum+JSON.stringify(d.endpoint!.format==='netforge.endpoint-state/1'?d.endpoint!.fixture:d.endpoint).length+1024,0);
  if(fixtureSize>MAX_SECURITY_FIXTURE_CHARS)throw new Error('The shared endpoint storage budget is full.');
  if(!endpoints.length&&raw.range===undefined&&raw.at!==0)throw new Error('A saved security clock requires an endpoint or range.');
  for(const device of endpoints){
    const state=device.endpoint!;
    if(state.format==='netforge.endpoint-state/1'){
      if(state.at!==raw.at||state.powered!==(device.power??true))throw new Error('Endpoint checkpoint clock and power must match the saved world.');
    }
  }
  const result:TopologySecurity={at:raw.at};
  if(raw.range!==undefined){
    rangeInputBudget(raw.range,true);
    const checkpoint=raw.range&&typeof raw.range==='object'&&'format' in raw.range&&raw.range.format==='netforge.range-state/1';
    const range=checkpoint?SecurityRange.fromCheckpoint(raw.range,ids,[endpointCommandDriver(new Map())]).checkpoint():parseRangeDefinition(raw.range,ids,SECURITY_ACTION_FAMILIES);
    if(range.format==='netforge.range-state/1'&&range.at!==raw.at)throw new Error('The range checkpoint clock must match the saved world.');
    const definition=range.format==='netforge.range-state/1'?range.definition:range;
    for(const target of definition.targets){
      if(!target.actions.includes('endpoint-command'))continue;
      const endpoint=devices.find(d=>d.id===target.device)?.endpoint;
      if(!endpoint)throw new Error('An endpoint command target must contain an endpoint fixture.');
      const fixture=endpoint.format==='netforge.endpoint-state/1'?endpoint.fixture:endpoint;
      if(Object.values(target.principals).some(id=>!fixture.users.some(u=>u.id===id)))throw new Error('Unknown assigned endpoint principal.');
    }
    result.range=range;
  }
  return result;
}
