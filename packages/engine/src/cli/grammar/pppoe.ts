import type { CommandSpec } from '../../contracts/cli.js';
import { NFOS_ONLY, ifaceArg, intArg, ipv4Arg, wordArg } from './core-exec.js';

export const PPPOE_HANDLERS = Object.freeze({
  accessPool: 'pppoe.pool', accessPeer: 'pppoe.peer', accessService: 'pppoe.service',
  accessBind: 'pppoe.bind', accessClient: 'pppoe.client', accessNumber: 'pppoe.dialer',
  accessAddress: 'pppoe.address', accessShow: 'pppoe.show', accessReset: 'pppoe.reset',
});
const H = PPPOE_HANDLERS;
const base = {privilege:15, grammars:NFOS_ONLY, requiresAnyProcess:['ppp'], excludesAny:['nat-gateway'], since:'P4',objectives:['P4.ND.transfer.session']} as const;
const config = {...base,mode:'config-if',allowNo:true,noArgsOptional:true} as const;
const physical = {...config,portRequires:{kinds:['ethernet'],roles:['routed'],mismatch:'Select a routed Ethernet interface.'}} as const;
const circuit = {...config,portRequires:{roles:['pppoe'],mismatch:'Select a Dialer or Virtual-Access interface.'}} as const;
const name = wordArg('Pool or service name',{maxLength:48,pattern:'[A-Za-z0-9_.-]{1,48}'});
const number = intArg('Dialer pool number',1,255);
const iface = ifaceArg('Broadband interface',{completion:'interfaces',portFilter:{roles:['pppoe']}});

export const PPPOE_GRAMMAR: readonly CommandSpec[] = Object.freeze<CommandSpec[]>([
  {...base, mode:'config', path:['ip','local','pool','<name>','<first>','<last>'], allowNo:true, noArgsOptional:true,
    args:{name,first:ipv4Arg('First subscriber address'),last:ipv4Arg('Last subscriber address')},
    handler:H.accessPool,help:'Reserve up to 256 IPv4 addresses for subscribers'},
  {...physical, path:['pppoe','service-name','<name>'], args:{name}, handler:H.accessService, help:'Select the broadband service'},
  {...physical, path:['pppoe-client','dial-pool-number','<number>'], args:{number},
    handler:H.accessClient, help:'Start PPPoE discovery for the matching dialer'},
  {...physical, path:['pppoe-server','bind','<iface>'], args:{iface}, noArgsOptional:false,
    handler:H.accessBind, help:'Bind an existing Virtual-Access circuit to this port'},
  {...circuit, path:['dialer','pool','<number>'], args:{number}, handler:H.accessNumber,help:'Match this dialer to its Ethernet port'},
  {...circuit, path:['ip','address','negotiated'], handler:H.accessAddress, help:'Request an address using IPCP'},
  {...circuit, path:['peer','default','ip','address','pool','<name>'], args:{name}, handler:H.accessPeer,
    help:'Offer an IPv4 address from the named pool'},
  {...base, mode:'@exec', privilege:1, path:['show','pppoe','session'], handler:H.accessShow, filterable:true,
    help:'Show subscriber circuits, negotiated addresses and discovery state'},
  {...base, mode:'priv-exec',path:['clear','pppoe','session','<iface>'],args:{iface},handler:H.accessReset,
    help:'End a session and restart discovery on a dialer'},
]);
