import type {CommandSpec} from '../../contracts/cli.js';
import {choiceArg,intArg,NFOS_ONLY} from './core-exec.js';
export const PRIVATE_VLAN_HANDLERS={pvlanRole:'pvlan.role',pvlanAssociation:'pvlan.association',pvlanPort:'pvlan.port',pvlanMap:'pvlan.map',pvlanTrunk:'pvlan.trunk',pvlanShow:'pvlan.show'} as const;
const H=PRIVATE_VLAN_HANDLERS;
const base={privilege:15,grammars:NFOS_ONLY,requiresAny:['managed-switch'],since:'P4',objectives:['NETSEC.segmentation.pvlan'],allowNo:true} as const;
const port={...base,mode:'config-if',portRequires:{roles:['switched','channel'],mismatch:'% Private VLANs require a switched interface.'}} as const;
const vlans={type:'vlan-list',help:'Secondary VLAN numbers or ranges'} as const;
const primary=intArg('Primary VLAN',2,4094),secondary=intArg('Secondary VLAN',2,4094);
const mappingFamilies=[
  {path:['private-vlan','association'],mode:'config-vlan',handler:H.pvlanAssociation,kind:'association',args:{}},
  {path:['switchport','private-vlan','mapping','<primary>'],mode:'config-if',handler:H.pvlanMap,kind:'promiscuous',args:{primary}},
  {path:['switchport','private-vlan','mapping','trunk','<primary>'],mode:'config-if',handler:H.pvlanMap,kind:'promiscuous-trunk',args:{primary}},
  {path:['private-vlan','mapping'],mode:'config-if',handler:H.pvlanMap,kind:'svi',args:{}},
] as const;
export const PRIVATE_VLAN_GRAMMAR:readonly CommandSpec[]=Object.freeze<CommandSpec[]>([
  {...base,path:['private-vlan','<role>'],mode:'config-vlan',args:{role:choiceArg('Private VLAN role',['primary','isolated','community'])},help:'Set the primary, isolated or community VLAN role',handler:H.pvlanRole},
  ...mappingFamilies.flatMap(f=>['replace','add','remove'].map(form=>({...base,path:[...f.path,...(form==='replace'?[]:[form]),'<vlans>'],mode:f.mode,args:{...f.args,vlans},fixedArgs:{kind:f.kind,form},help:`${form==='replace'?'Set':form==='add'?'Add':'Remove'} secondary VLAN associations or gateway mappings`,handler:f.handler,allowNo:form==='replace',noArgsOptional:form==='replace',...(f.mode==='config-if'?{portRequires:{roles:f.kind==='svi'?['svi'] as const:['switched','channel'] as const,mismatch:f.kind==='svi'?'% Select a primary VLAN SVI.':'% Select a switched interface.'}}:{})}))),
  ...['host','promiscuous','trunk','trunk secondary','trunk promiscuous'].map(kind=>({...port,path:['switchport','mode','private-vlan',...kind.split(' ')],fixedArgs:{kind},help:`Use a private-VLAN ${kind} attachment`,handler:H.pvlanPort})),
  {...port,path:['switchport','private-vlan','host-association','<primary>','<secondary>'],args:{primary,secondary},fixedArgs:{kind:'host'},help:'Attach a host to a primary and secondary VLAN pair',handler:H.pvlanMap,noArgsOptional:true},
  {...port,path:['switchport','private-vlan','association','trunk','<primary>','<secondary>'],args:{primary,secondary},fixedArgs:{kind:'isolated-trunk'},help:'Translate an isolated secondary on a private trunk',handler:H.pvlanMap,noArgsOptional:true},
  {...port,path:['switchport','private-vlan','trunk','native','vlan','<vlan>'],args:{vlan:intArg('Untagged trunk VLAN',1,4094)},fixedArgs:{kind:'native'},help:'Set the native VLAN of a private trunk',handler:H.pvlanTrunk,noArgsOptional:true},
  ...['replace','add','remove','except','all','none'].map(form=>({...port,path:['switchport','private-vlan','trunk','allowed','vlan',...(form==='replace'?[]:[form]),...(['all','none'].includes(form)?[]:['<vlans>'])],args:['all','none'].includes(form)?undefined:{vlans},fixedArgs:{kind:'allowed',form},help:'Choose VLANs carried by this private trunk',handler:H.pvlanTrunk,allowNo:form==='replace',noArgsOptional:form==='replace'})),
  {...base,path:['show','vlan','private-vlan'],mode:'@exec',privilege:1,allowNo:false,filterable:true,help:'Show primary and secondary VLAN roles, associations and errors',handler:H.pvlanShow},
  {...base,path:['show','interfaces','private-vlan','mapping'],mode:'@exec',privilege:1,allowNo:false,filterable:true,fixedArgs:{ports:'true'},help:'Show private-VLAN attachment roles and gateway mappings',handler:H.pvlanShow},
]);
