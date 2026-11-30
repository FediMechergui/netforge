import type {CommandSpec} from '../../contracts/cli.js';
import {choiceArg,ifaceArg,intArg,ipv6Arg,wordArg,NFOS_ONLY} from './core-exec.js';

export const ND_INSPECTION_HANDLERS={ndPolicy:'nd-inspection.policy',ndSetting:'nd-inspection.setting',ndAttach:'nd-inspection.attach',ndBinding:'nd-inspection.binding',ndShow:'nd-inspection.show'} as const;
const H=ND_INSPECTION_HANDLERS,base={privilege:15,grammars:NFOS_ONLY,requiresAny:['managed-switch'],since:'P4',objectives:['NETSEC.ipv6.guard']} as const;
const head=['ipv6','nd','inspection'],mode='config-nd-inspection';
export const ND_INSPECTION_GRAMMAR:readonly CommandSpec[]=Object.freeze<CommandSpec[]>([
  {...base,path:[...head,'policy','<name>'],mode:'config',args:{name:wordArg('Inspection policy name')},help:'Create a Neighbor Discovery inspection policy',handler:H.ndPolicy,entersMode:mode,allowNo:true},
  {...base,path:['device-role','<role>'],mode,args:{role:choiceArg('Role of the attached endpoint',['host','router'])},fixedArgs:{setting:'device-role'},help:'Allow host or router Neighbor Discovery messages',handler:H.ndSetting,allowNo:true,noArgsOptional:true},
  {...base,path:['trusted-port'],mode,fixedArgs:{setting:'trusted-port'},help:'Bypass inspection on attached trusted interfaces',handler:H.ndSetting,allowNo:true},
  {...base,path:['tracking','<state>'],mode,args:{state:choiceArg('Learn first-claim ND bindings or require static bindings',['enable','disable'])},fixedArgs:{setting:'tracking'},help:'Enable bounded first-claim ND learning; defaults to static bindings only',handler:H.ndSetting,allowNo:true,noArgsOptional:true},
  {...base,path:['limit','address-count','<count>'],mode,args:{count:intArg('Maximum addresses per attached port',1,1024)},fixedArgs:{setting:'limit address-count'},help:'Limit the addresses that ND tracking may learn on one port',handler:H.ndSetting,allowNo:true,noArgsOptional:true},
  {...base,path:head,mode:'config-if',help:'Inspect Neighbor Discovery against static IPv6 bindings',handler:H.ndAttach,allowNo:true,portRequires:{roles:['switched','channel'],mismatch:'% ND inspection requires a switched interface.'}},
  {...base,path:[...head,'attach-policy','<name>'],mode:'config-if',args:{name:wordArg('Existing inspection policy name')},help:'Apply an ND inspection policy',handler:H.ndAttach,allowNo:true,portRequires:{roles:['switched','channel'],mismatch:'% ND inspection requires a switched interface.'}},
  {...base,path:['ipv6','neighbor','binding','vlan','<vlan>','<address>','interface','<iface>','<mac>'],mode:'config',args:{vlan:intArg('VLAN',1,4094),address:ipv6Arg('Unicast neighbor address'),iface:ifaceArg('Switched attachment interface'),mac:{type:'mac',help:'Unicast neighbor MAC address'}},help:'Pin IPv6 address ownership to a MAC, interface and VLAN',handler:H.ndBinding,allowNo:true},
  {...base,path:['show',...head],mode:'@exec',privilege:1,filterable:true,help:'Show ND inspection policies and packet counters',handler:H.ndShow},
  {...base,path:['show','ipv6','neighbor','binding'],mode:'@exec',privilege:1,filterable:true,fixedArgs:{bindings:'true'},help:'Show static and learned IPv6 neighbor bindings',handler:H.ndShow},
]);
