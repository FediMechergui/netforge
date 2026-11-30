import type {CommandHandler} from '../../contracts/cli.js';
import {ipv6Scope} from '../../core/addr6.js';
import {ND_BINDING_LIMIT,ndBindingKey,readNdInspection,type NdBinding,type NdInspectionCounter} from '../../protocols/l2/nd-inspection.js';
import {ND_INSPECTION_HANDLERS as H} from '../grammar/nd-inspection.js';
import {enterMode,interfaceSection,outcomeOf,selectedInterface} from './common.js';

const policy:CommandHandler=(ctx,args,no)=>{
  if(!/^[A-Za-z0-9_.-]{1,64}$/.test(args.name!))return {error:'% Inspection policy names must contain 1–64 letters, digits, dots, underscores or hyphens.'};
  const line=['ipv6','nd','inspection','policy',args.name!],error=ctx.config(line,no,[]);if(error)return {error};
  if(!no)enterMode(ctx,'config-nd-inspection',[line]);return {};
};
const setting:CommandHandler=(ctx,args,no)=>outcomeOf(ctx.config([...args.setting!.split(' '),...(no?[]:args.role?[args.role]:args.state?[args.state]:args.count?[args.count]:[])],no));
const attach:CommandHandler=(ctx,args,no)=>{
  const port=selectedInterface(ctx);if(!port)return {error:'% Select a switched interface first.'};
  if(!no&&interfaceSection(ctx.running.root,port)?.children.some(row=>row.key==='channel-group'))return {error:'% Apply ND inspection to the Port-channel interface, not a member port.'};
  const config=readNdInspection(ctx.running);
  if(!no&&args.name&&!config.policies.has(args.name))return {error:`% Inspection policy ${args.name} does not exist.`};
  if(no&&args.name&&config.ports.get(port)?.policy!==args.name)return {};
  return outcomeOf(ctx.config(['ipv6','nd','inspection',...(!no&&args.name?['attach-policy',args.name]:[])],no));
};
const binding:CommandHandler=(ctx,args,no)=>{
  const port=ctx.ports.get(args.iface!);
  if(!port||!['switched','channel'].includes(port.role??port.spec.role??''))return {error:'% A neighbor binding requires a switched interface.'};
  if(!no&&interfaceSection(ctx.running.root,args.iface!)?.children.some(row=>row.key==='channel-group'))return {error:'% Pin the neighbor binding to its logical Port-channel interface.'};
  if(['unspecified','multicast','loopback','ipv4-mapped'].includes(ipv6Scope(args.address!))||(parseInt(args.mac!.slice(0,2),16)&1)!==0||args.mac==='00:00:00:00:00:00')return {error:'% A neighbor binding requires unicast IPv6 and MAC addresses.'};
  const config=readNdInspection(ctx.running),existing=config.bindings.get(ndBindingKey(Number(args.vlan),args.address!));
  if(no&&existing&&(existing.mac!==args.mac||existing.port!==args.iface))return {};
  if(!no&&!existing&&config.bindings.size>=ND_BINDING_LIMIT)return {error:`% The ${ND_BINDING_LIMIT}-entry IPv6 binding limit is reached.`};
  return outcomeOf(ctx.config(['ipv6','neighbor','binding','vlan',args.vlan!,args.address!,'interface',args.iface!,args.mac!],no,[]));
};
const show:CommandHandler=(ctx,args)=>{
  const config=readNdInspection(ctx.running),state=ctx.processState('eth-switch')?.state.ndInspection as {bindings?:NdBinding[];counters?:NdInspectionCounter[]}|undefined;
  if(args.bindings){
    const rows=state?.bindings??[...config.bindings.values()];
    return {output:['IPv6 neighbor bindings',...rows.map(row=>`${row.address}  ${row.mac}  VLAN ${row.vlan}  ${row.port}  ${row.origin}${row.expiresAt===undefined?'':`  expires at ${row.expiresAt/1e9}s`}`),...(rows.length?[]:['No bindings.'])].join('\n')};
  }
  const lines=['Neighbor Discovery inspection'];
  for(const policy of config.policies.values())lines.push(`Policy ${policy.name}: role ${policy.role}, ${policy.trusted?'trusted':'inspect'}, ${policy.learning?'first-claim ND tracking':'static bindings only'}, address limit ${policy.addressLimit}`);
  for(const [port,attachment] of config.ports){const counter=state?.counters?.find(row=>row.port===port);lines.push(`${port}: ${attachment.policy??'default'}; inspected ${counter?.inspected??0}, dropped ${counter?.dropped??0}, learned ${counter?.learned??0}, conflicts ${counter?.conflicts??0}${counter?.lastReason?`; last: ${counter.lastReason}`:''}`);}
  if(!config.ports.size)lines.push('No attached interfaces.');return {output:lines.join('\n')};
};
export const ndInspectionHandlers:Record<string,CommandHandler>={[H.ndPolicy]:policy,[H.ndSetting]:setting,[H.ndAttach]:attach,[H.ndBinding]:binding,[H.ndShow]:show};
