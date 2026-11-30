import type {CommandCtx,CommandHandler} from '../../contracts/cli.js';
import { vlanKey, type VlanRow } from '../../contracts/tables.js';
import {formatVlanList,parseVlanList} from '../../core/vlan-list.js';
import {privateVlanId,privatePortValid,readPrivateVlans,validPrivatePair} from '../../protocols/l2/private-vlan.js';
import {readSwitchport} from '../../protocols/l2/switchport-config.js';
import {PRIVATE_VLAN_HANDLERS as H} from '../grammar/private-vlan.js';
import {interfaceSection,outcomeOf,roleOf,selectedPort} from './common.js';
import {membersOfBundle,resolveAllowedVlans} from './switchport.js';

function vlansSelected(ctx:CommandCtx):number[]{const context=ctx.context.at(-1);return context?.[0]==='vlan'?[...(parseVlanList(context[1]??'')??[])]:[];}
function write(ctx:CommandCtx,line:string[],no:boolean):string|undefined {
  const port=selectedPort(ctx),err=ctx.config(line,no);if(err||!port||roleOf(ctx,port)!=='channel')return err;
  for(const member of membersOfBundle(ctx,port.id)){const e=ctx.config(line,no,[['interface',member]]);if(e)return e;}return undefined;
}
function guardMember(ctx:CommandCtx):string|undefined {
  const port=selectedPort(ctx);if(!port)return '% Select an interface first.';
  if(interfaceSection(ctx.running.root,port.id)?.children.some(c=>c.key==='channel-group'))return '% Configure private VLANs on the logical Port-channel interface.';
  return undefined;
}
function combine(current:readonly number[],next:readonly number[],form:string|undefined):number[]{
  return [...new Set(form==='add'?[...current,...next]:form==='remove'?current.filter(v=>!next.includes(v)):next)].sort((a,b)=>a-b);
}
const role:CommandHandler=(ctx,args,no)=>{
  const selected=vlansSelected(ctx),plan=readPrivateVlans(ctx.running);
  if(!selected.length)return {error:'% Select a VLAN first.'};
  if (!no && selected.some(v => ctx.tables.get?.<VlanRow>('vlans')?.get(vlanKey(v))?.remoteSpan)) {
    return {error:'% Remove remote-span before assigning a private VLAN role.'};
  }
  if(selected.some(v=>!privateVlanId(v)))return {error:'% Reserved VLANs cannot be private VLANs.'};
  if(no){for(const v of selected)if(plan.roles.get(v)===args.role){const err=ctx.config(['private-vlan',args.role!],true,[['vlan',String(v)]]);if(err)return {error:err};}return {};}
  if(args.role!=='primary'&&selected.some(v=>ctx.ports.get(`Vlan${v}`)?.adminUp))return {error:'% Shut down the secondary VLAN SVI before assigning this role.'};
  const candidate=ctx.running.clone();candidate.set(ctx.context,['private-vlan',args.role!]);const proposed=readPrivateVlans(candidate);
  for(const [v,error] of proposed.invalid)if(error!=='Secondary VLAN has no primary association.'&&error!==plan.invalid.get(v))return {error:`% ${error}`};
  return outcomeOf(ctx.config(['private-vlan',args.role!],false));
};
const association:CommandHandler=(ctx,args,no)=>{
  const selected=vlansSelected(ctx),plan=readPrivateVlans(ctx.running),next=parseVlanList(args.vlans??'')??[];
  if(selected.length!==1)return {error:'% Select exactly one primary VLAN.'};const p=selected[0]!;
  if(no&&!args.vlans)return outcomeOf(ctx.config(['private-vlan','association'],true));
  if(plan.roles.get(p)!=='primary')return {error:'% Associations require a primary VLAN.'};
  const list=combine(plan.associations.get(p)??[],next,no?'remove':args.form);
  if(list.some(s=>!privateVlanId(s)||!['isolated','community'].includes(plan.roles.get(s)??'')))return {error:'% Create each secondary as isolated or community before associating it.'};
  if(list.some(s=>plan.parents.has(s)&&plan.parents.get(s)!==p))return {error:'% A secondary VLAN can belong to only one primary.'};
  if(list.filter(s=>plan.roles.get(s)==='isolated').length>1)return {error:'% A primary VLAN can have only one isolated secondary.'};
  return outcomeOf(ctx.config(['private-vlan','association',formatVlanList(list)||'none'],false));
};
const mode:CommandHandler=(ctx,args,no)=>{
  const err=guardMember(ctx);if(err)return {error:err};const port=selectedPort(ctx)!;
  if(!no&&roleOf(ctx,port)==='channel'&&!args.kind!.startsWith('trunk'))return {error:'% A private-VLAN Port-channel must use a private trunk mode.'};
  if(!no&&readSwitchport(ctx.running,port.id).voiceVlan!==undefined)return {error:'% Remove the voice VLAN before enabling private-VLAN mode.'};
  if(no&&readSwitchport(ctx.running,port.id).privateVlan===undefined)return {};
  return outcomeOf(write(ctx,['switchport','mode',...(!no?['private-vlan',...args.kind!.split(' ')]:[])],no));
};
const mapping:CommandHandler=(ctx,args,no)=>{
  const port=selectedPort(ctx);if(!port)return {error:'% Select an interface first.'};
  const kind=args.kind!,svi=kind==='svi',plan=readPrivateVlans(ctx.running);
  if(svi?roleOf(ctx,port)!=='svi':!['switched','channel'].includes(roleOf(ctx,port)))return {error:svi?'% Select a primary VLAN SVI.':'% Select a switched interface.'};
  const err=guardMember(ctx);if(err)return {error:err};
  const p=svi?Number(port.id.slice(4)):Number(args.primary);
  const prefix=svi?['private-vlan','mapping']:kind==='host'?['switchport','private-vlan','host-association']
    :kind==='isolated-trunk'?['switchport','private-vlan','association','trunk',String(p)]
    :kind==='promiscuous-trunk'?['switchport','private-vlan','mapping','trunk',String(p)]:['switchport','private-vlan','mapping'];
  if(!svi&&kind.endsWith('-trunk')&&!Number.isInteger(p))return {error:'% Specify the primary VLAN of the trunk mapping.'};
  const pv=readSwitchport(ctx.running,port.id).privateVlan;
  // Read inactive attachment lines too, so maps can be authored before selecting the mode.
  const node=interfaceSection(ctx.running.root,port.id),currentLine=node?.children.find(c=>[c.key,...c.args].slice(0,prefix.length).join(' ')===prefix.join(' '));
  const raw=currentLine?[currentLine.key,...currentLine.args]:[];
  const current=svi?plan.sviMappings.get(p)??[]:pv?.mappings.find(m=>m.primary===p)?.secondaries??parseVlanList(raw.at(-1)??'')??[];
  if(no&&!args.vlans){
    if(args.primary&&kind==='promiscuous'&&raw[3]!==args.primary)return {};
    if(args.secondary&&kind==='host'&&(raw[3]!==args.primary||raw[4]!==args.secondary))return {};
    if(args.secondary&&kind==='isolated-trunk'&&raw[5]!==args.secondary)return {};
    return outcomeOf(write(ctx,prefix,true));
  }
  const list=combine(current,args.secondary?[Number(args.secondary)]:parseVlanList(args.vlans??'')??[],no?'remove':args.form);
  if(plan.roles.get(p)!=='primary'||list.some(s=>!validPrivatePair(plan,p,s)))return {error:'% Every mapping must name a valid associated primary/secondary pair.'};
  if(kind==='isolated-trunk'&&plan.roles.get(list[0]!)!=='isolated')return {error:'% An isolated trunk requires an isolated secondary VLAN.'};
  const tokens=[...prefix,...(kind==='host'||kind==='promiscuous'?[String(p)]:[]),formatVlanList(list)||'none'];
  return outcomeOf(write(ctx,tokens,false));
};
const trunk:CommandHandler=(ctx,args,no)=>{
  const err=guardMember(ctx);if(err)return {error:err};const port=selectedPort(ctx)!,prefix=['switchport','private-vlan','trunk',args.kind!,'vlan'];
  if(no)return outcomeOf(write(ctx,prefix,true));
  const value=args.kind==='native'?args.vlan:resolveAllowedVlans(readSwitchport(ctx.running,port.id).allowed,args.form,args.vlans);
  if(value===undefined)return {error:'% Invalid VLAN list.'};return outcomeOf(write(ctx,[...prefix,value||'none'],false));
};
const show:CommandHandler=(ctx,args)=>{
  const plan=readPrivateVlans(ctx.running),out:string[]=[];
  if(args.ports){
    out.push('Private VLAN interface mappings');
    for(const p of ctx.ports.values()){
      const pv=readSwitchport(ctx.running,p.id).privateVlan;
      if(pv){out.push(`${p.id}: ${pv.mode}`);for(const m of pv.mappings)out.push(`  primary ${m.primary}; secondary ${formatVlanList(m.secondaries)||'none'}; ${privatePortValid(plan,pv,m.primary)?'active mapping':'inactive mapping'}`);if(!pv.mappings.length)out.push('  inactive: no mapping');}
    }
    for(const [v,list] of plan.sviMappings)out.push(`Vlan${v}: routed mapping ${formatVlanList(list)||'none'}`);
  }else{
    out.push('VLAN  Role         Primary  Secondary VLANs / Status');
    for(const [v,role] of [...plan.roles].sort((a,b)=>a[0]-b[0]))out.push(`${v}  ${role}  ${role==='primary'?v:plan.parents.get(v)??'-'}  ${role==='primary'?formatVlanList(plan.associations.get(v)??[]):''}${plan.invalid.has(v)?`  inactive: ${plan.invalid.get(v)}`:''}`);
  }
  if(out.length===1)out.push('No private VLAN configuration.');return {output:out.join('\n')};
};
export const privateVlanHandlers:Record<string,CommandHandler>={[H.pvlanRole]:role,[H.pvlanAssociation]:association,[H.pvlanPort]:mode,[H.pvlanMap]:mapping,[H.pvlanTrunk]:trunk,[H.pvlanShow]:show};
