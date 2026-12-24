import type {CommandSpec} from '../../contracts/cli.js';
import {VALID_NAME,VALID_PATH} from '../../protocols/remote-access/common.js';
import {choiceArg,HOST_ONLY,ipv4Arg,wordArg} from './core-exec.js';

export const VPN_HANDLERS = Object.freeze({
  vpnIdentity:'vpn.identity',vpnTrust:'vpn.trust',vpnUser:'vpn.user',vpnRoute:'vpn.route',
  vpnPublish:'vpn.publish',vpnState:'vpn.state',vpnCommand:'vpn.command',vpnStatus:'vpn.status',
});
const H = VPN_HANDLERS;
const client = {mode:'user-exec',privilege:15,grammars:HOST_ONLY,since:'P4',requiresAnyProcess:['http-client'],
  objectives:['P4.ND.remote.access','P4.ND.remote.split']} as const;
const portal = {...client,requires:['server'],objectives:['P4.ND.remote.trust','P4.ND.remote.revocation','P4.ND.remote.policy']} as const;
const name = wordArg('Simulated portal name',{maxLength:48,pattern:VALID_NAME});
const issuer = wordArg('Training issuer',{maxLength:48,pattern:VALID_NAME});
const user = wordArg('Training identity',{maxLength:48,pattern:VALID_NAME});
const code = wordArg('Disposable lab code visible in saved work',{maxLength:48,pattern:VALID_NAME});
const host = ipv4Arg('Web server IPv4 address');
const path = wordArg('Page path starting with /',{maxLength:96,pattern:VALID_PATH});

export const VPN_GRAMMAR = Object.freeze<CommandSpec[]>([
  {...portal,path:['service','vpn','<state>'],args:{state:choiceArg('Portal state',['on','off'])},
    handler:H.vpnState,help:'Start or stop the simulated TLS portal'},
  {...portal,path:['vpn','identity','<name>','<issuer>','<status>'],
    args:{name,issuer,status:choiceArg('Certificate status',['valid','expired','revoked'])},
    handler:H.vpnIdentity,help:'Set the simulated certificate name, issuer and status'},
  {...portal,path:['vpn','user','<user>','<code>','<status>'],args:{user,code,status:choiceArg('Account state',['active','revoked'])},
    handler:H.vpnUser,help:'Allow a training account or revoke its sessions'},
  {...portal,path:['vpn','publish','<host>','<path>','<action>'],args:{host,path,action:choiceArg('Access',['allow','deny'])},
    handler:H.vpnPublish,help:'Set access for one exact website and path'},
  {...client,path:['vpn','trust','<name>','<issuer>'],args:{name,issuer},handler:H.vpnTrust,help:'Require the named portal and issuer before sign-in'},
  {...client,path:['vpn','route','<host>','<route>'],args:{host,route:choiceArg('Web route',['direct','tunnel'])},
    handler:H.vpnRoute,help:'Select the local or private path for a website'},
  {...client,path:['vpn','connect','<gateway>','<user>','<code>'],args:{gateway:ipv4Arg('Portal address'),user,code},
    handler:H.vpnCommand,fixedArgs:{op:'connect'},help:'Open a simulated TLS session to the portal'},
  {...client,path:['vpn','get','<host>','<path>'],args:{host,path},handler:H.vpnCommand,fixedArgs:{op:'get'},help:'Read a page using the configured split routes'},
  {...client,path:['vpn','disconnect'],handler:H.vpnCommand,fixedArgs:{op:'disconnect'},help:'Close the web VPN session'},
  {...client,path:['vpn','status'],handler:H.vpnStatus,help:'Show the portal, session state and split routes'},
]);
