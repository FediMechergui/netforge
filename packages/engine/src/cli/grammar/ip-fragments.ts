import type {CommandSpec} from '../../contracts/cli.js';
import {capabilitiesRunning,choiceArg,NFOS_ONLY,HOST_ONLY} from './core-exec.js';

export const FRAGMENT_HANDLERS={configFragment4:'config.ip-fragmentation',configFragmentOverlap:'config.ip-fragment-overlap',configReassembly6:'config.ipv6-reassembly',showReassembly4:'show.ip-reassembly',showReassembly6:'show.ipv6-reassembly'} as const;
const H=FRAGMENT_HANDLERS;
/** These are explicitly simulator teaching controls, not claims of vendor command compatibility. */
const networkCommands:readonly CommandSpec[]=[
  {path:['ip','fragmentation'],mode:'config',privilege:15,help:'Simulator: enable IPv4 egress fragmentation and destination reassembly',handler:H.configFragment4,allowNo:true,grammars:NFOS_ONLY,requiresAny:capabilitiesRunning('ipv4'),since:'P4'},
  {path:['ip','fragmentation','overlap','<policy>'],mode:'config',privilege:15,help:'Simulator: choose how IPv4 reassembly handles overlaps',args:{policy:choiceArg('Discard the datagram, keep the first bytes, or keep the last bytes',['drop','first','last'])},handler:H.configFragmentOverlap,allowNo:true,noArgsOptional:true,grammars:NFOS_ONLY,requiresAny:capabilitiesRunning('ipv4'),since:'P4'},
  {path:['ipv6','reassembly'],mode:'config',privilege:15,help:'Simulator: enable bounded destination reassembly; overlaps are discarded',handler:H.configReassembly6,allowNo:true,grammars:NFOS_ONLY,requiresAny:capabilitiesRunning('ipv6'),since:'P4'},
  {path:['show','ip','reassembly'],mode:'@exec',privilege:1,help:'Show live IPv4 fragment contexts, memory use and outcomes',handler:H.showReassembly4,grammars:NFOS_ONLY,requiresAny:capabilitiesRunning('ipv4'),since:'P4'},
  {path:['show','ipv6','reassembly'],mode:'@exec',privilege:1,help:'Show live IPv6 fragment contexts, memory use and outcomes',handler:H.showReassembly6,grammars:NFOS_ONLY,requiresAny:capabilitiesRunning('ipv6'),since:'P4'},
];

const commands=networkCommands.map((spec):CommandSpec=>({...spec,objectives:[spec.path.includes('ipv6')?'CYBEROPS.capture.ipv6':'CYBEROPS.capture.fragments'],...(spec.path[0]==='show'?{filterable:true}:{})}));
export const FRAGMENT_GRAMMAR:readonly CommandSpec[]=Object.freeze([...commands,...commands.map((spec):CommandSpec=>({...spec,mode:'user-exec',privilege:15,grammars:HOST_ONLY}))]);
