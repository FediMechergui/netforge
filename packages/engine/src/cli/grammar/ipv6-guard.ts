import type {CommandSpec} from '../../contracts/cli.js';
import {choiceArg,wordArg,NFOS_ONLY} from './core-exec.js';

export const IPV6_GUARD_HANDLERS={guard6Policy:'guard6.policy',guard6Setting:'guard6.setting',guard6Attach:'guard6.attach',guard6Show:'guard6.show'} as const;
const H=IPV6_GUARD_HANDLERS,base={privilege:15,grammars:NFOS_ONLY,requiresAny:['managed-switch'],since:'P4',objectives:['NETSEC.ipv6.guard']} as const;
export const IPV6_GUARD_GRAMMAR:readonly CommandSpec[]=Object.freeze((['ra','dhcp'] as const).flatMap((kind):CommandSpec[]=>{
  const head=kind==='ra'?['ipv6','nd','raguard']:['ipv6','dhcp','guard'],mode=kind==='ra'?'config-ra-guard':'config-dhcp-guard',label=kind==='ra'?'Router Advertisement':'DHCPv6',fixedArgs={kind};
  return [
    {...base,path:[...head,'policy','<name>'],mode:'config',args:{name:wordArg('Policy name')},fixedArgs,help:`Create or edit a ${label} guard policy`,handler:H.guard6Policy,entersMode:mode,allowNo:true},
    {...base,path:['device-role','<role>'],mode,args:{role:choiceArg('Role allowed on attached ports',kind==='ra'?['host','router']:['client','server'])},fixedArgs:{...fixedArgs,setting:'device-role'},help:'Set the expected role of the attached device',handler:H.guard6Setting,allowNo:true,noArgsOptional:true},
    {...base,path:['trusted-port'],mode,fixedArgs:{...fixedArgs,setting:'trusted-port'},help:'Trust messages on ports using this policy',handler:H.guard6Setting,allowNo:true},
    {...base,path:['unknown-next-header','<action>'],mode,args:{action:choiceArg('Action for an unrecognized IPv6 upper protocol',['deny','permit'])},fixedArgs:{...fixedArgs,setting:'unknown-next-header'},help:'Choose whether unrecognized next headers may pass this guard',handler:H.guard6Setting,allowNo:true,noArgsOptional:true},
    {...base,path:[...head],mode:'config-if',fixedArgs,help:`Enable default ${label} guard on this switched interface`,handler:H.guard6Attach,allowNo:true,portRequires:{roles:['switched','channel'],mismatch:'% First-hop guards require a switched interface.'}},
    {...base,path:[...head,'attach-policy','<name>'],mode:'config-if',args:{name:wordArg('Existing guard policy name')},fixedArgs,help:`Apply a named ${label} guard policy`,handler:H.guard6Attach,allowNo:true,portRequires:{roles:['switched','channel'],mismatch:'% First-hop guards require a switched interface.'}},
    {...base,path:['show',...head],mode:'@exec',privilege:1,fixedArgs,filterable:true,help:`Show ${label} policies, attached ports and packet counters`,handler:H.guard6Show},
  ];
}));
