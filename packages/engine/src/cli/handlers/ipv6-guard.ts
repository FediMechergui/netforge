import type {CommandHandler} from '../../contracts/cli.js';
import {guardHead,guardPolicyKey,readIpv6Guards,type Ipv6GuardKind} from '../../protocols/l2/ipv6-guard.js';
import {IPV6_GUARD_HANDLERS as H} from '../grammar/ipv6-guard.js';
import {enterMode,interfaceSection,outcomeOf,selectedInterface} from './common.js';

const policy:CommandHandler=(ctx,args,no)=>{
  if(!/^[A-Za-z0-9_.-]{1,64}$/.test(args.name!))return {error:'% Guard policy names must contain 1–64 letters, digits, dots, underscores or hyphens.'};
  const kind=args.kind as Ipv6GuardKind,line=[...guardHead(kind),'policy',args.name!],error=ctx.config(line,no,[]);if(error)return {error};
  if(!no)enterMode(ctx,kind==='ra'?'config-ra-guard':'config-dhcp-guard',[line]);return {};
};
const setting:CommandHandler=(ctx,args,no)=>outcomeOf(ctx.config([args.setting!,...(no?[]:args.role?[args.role]:args.action?[args.action]:[])],no));
const attach:CommandHandler=(ctx,args,no)=>{
  const port=selectedInterface(ctx);if(!port)return {error:'% Select a switched interface first.'};
  if(!no&&interfaceSection(ctx.running.root,port)?.children.some(row=>row.key==='channel-group'))return {error:'% Apply first-hop security to the Port-channel interface, not a member port.'};
  const kind=args.kind as Ipv6GuardKind,config=readIpv6Guards(ctx.running);
  if(no&&args.name&&config.ports.get(port)?.find(binding=>binding.kind===kind)?.policy!==args.name)return {};
  if(!no&&args.name&&!config.policies.has(guardPolicyKey(kind,args.name)))return {error:`% Guard policy ${args.name} does not exist.`};
  return outcomeOf(ctx.config([...guardHead(kind),...(!no&&args.name?['attach-policy',args.name]:[])],no));
};
const show:CommandHandler=(ctx,args)=>{
  const kind=args.kind as Ipv6GuardKind,config=readIpv6Guards(ctx.running),lines=[`${kind==='ra'?'Router Advertisement':'DHCPv6'} Guard`];
  const policies=[...config.policies.values()].filter(policy=>policy.kind===kind);
  for(const policy of policies)lines.push(`Policy ${policy.name}: role ${policy.role}, ${policy.trusted?'trusted':'inspect'}, unknown next header ${policy.allowUnknown?'permit':'deny'}`);
  if(!policies.length)lines.push('No named policies. Bare interface guards use the host/client restrictions.');
  const counters=(ctx.processState('eth-switch')?.state.ipv6Guards??[]) as readonly {kind:string;port:string;inspected:number;dropped:number;lastReason?:string}[];
  let attached=0;for(const [port,bindings] of config.ports)for(const binding of bindings)if(binding.kind===kind){
    attached++;const counts=counters.find(row=>row.port===port&&row.kind===kind),missing=binding.policy&&!config.policies.has(guardPolicyKey(kind,binding.policy));
    lines.push(`${port}: ${binding.policy??'default'}${missing?' (missing; default restrictions)':''}; inspected ${counts?.inspected??0}, dropped ${counts?.dropped??0}${counts?.lastReason?`; last: ${counts.lastReason}`:''}`);
  }
  if(!attached)lines.push('No attached interfaces.');return {output:lines.join('\n')};
};
export const ipv6GuardHandlers:Record<string,CommandHandler>={[H.guard6Policy]:policy,[H.guard6Setting]:setting,[H.guard6Attach]:attach,[H.guard6Show]:show};
