import type { CommandSpec } from '../../contracts/cli.js';
import { choiceArg, intArg, ipv4Arg, NFOS_ONLY, HOST_ONLY, secretArg, wordArg } from './core-exec.js';
import { SWITCHPORT_LINE_PORT } from './switchport.js';
import { VLAN_AWARE_CAPABILITIES } from './vlan.js';

export const AAA_HANDLERS = {
  aaaEnable: 'aaa.new-model',
  aaaRemote: 'aaa.radius-peer',
  aaaTimeout: 'aaa.timeout',
  aaaMethods: 'aaa.methods',
  aaaAccounting: 'aaa.accounting',
  aaaShow: 'aaa.show',
  dotEnable: 'dot1x.system',
  dotMethod: 'dot1x.method',
  dotAuto: 'dot1x.port-control',
  dotGuest: 'dot1x.guest-vlan',
  dotReauth: 'dot1x.reauth',
  dotShow: 'dot1x.show',
  dotUser: 'dot1x.user',
  dotLogin: 'dot1x.login',
  dotPosture: 'dot1x.posture',
  dotLogoff: 'dot1x.logoff',
} as const;

const H = AAA_HANDLERS;
const base = { grammars: NFOS_ONLY, requiresAnyProcess: ['vty'], since: 'P4', objectives: ['P4.ND.aaa.access'] } as const;
const global = { ...base, mode: 'config', privilege: 15, allowNo: true } as const;
const methods = ['aaa', 'authentication', 'login', 'default'];
const objectives = ['P4.ND.nac.access'] as const;
const auth = {...global, objectives, requiresAny: VLAN_AWARE_CAPABILITIES} as const;
const port = {...auth, mode:'config-if',portRequires:SWITCHPORT_LINE_PORT} as const;
const host = {mode:'user-exec', privilege:15, grammars:HOST_ONLY, requiresAnyProcess:['vty-client'], since:'P4', objectives} as const;
const credentials = {user:wordArg('Training identity',{maxLength:48}),key:secretArg('Device training key',128)};
export const AAA_GRAMMAR: readonly CommandSpec[] = Object.freeze<CommandSpec[]>([
  {...auth, path:['dot1x','system-auth-control'], args:{}, handler:H.dotEnable, help:'Enable wired port authentication'},
  {...auth, path:['aaa','authentication','dot1x','default','group','radius'], args:{}, handler:H.dotMethod,
    help:'Check wired devices against the RADIUS group'},
  {...global, objectives, path:['nac','user','<user>','key','<key>'], args:credentials, noPrefixLength:3, handler:H.dotUser,
    help:'Register an endpoint identity for compliant devices on this training directory'},
  {...port, path:['authentication','port-control','auto'], args:{}, handler:H.dotAuto,
    help:'Keep the access port closed until a device is admitted'},
  {...port, path:['dot1x','guest-vlan','<vlan>'], args:{vlan:intArg('Guest VLAN for silent devices',1,4094)},
    noArgsOptional:true,handler:H.dotGuest,help:'Place a silent endpoint on a separate guest VLAN'},
  {...port,path:['dot1x','timeout','reauth-period','<seconds>'],args:{seconds:intArg('Recheck interval in model seconds',30,86400)},
    noArgsOptional:true,handler:H.dotReauth,help:'Set the interval for checking an admitted identity again'},
  {...base,objectives,requiresAny:VLAN_AWARE_CAPABILITIES,mode:'@exec',privilege:1,filterable:true,
    path:['show','authentication','sessions'],args:{},handler:H.dotShow,help:'Inspect controlled ports and their current admission decisions'},
  {...host,path:['dot1x','login','<user>','key','<key>'],args:credentials,handler:H.dotLogin,help:'Start 802.1X on the wired adapter'},
  {...host,path:['dot1x','posture','<state>'],args:{state:choiceArg('Report endpoint posture',['compliant','noncompliant'])},
    handler:H.dotPosture,help:'Change simulated endpoint posture and request a fresh decision'},
  {...host,path:['dot1x','logoff'],args:{},handler:H.dotLogoff,help:'End wired authentication and forget the device key'},
  {...host,path:['dot1x','status'],args:{},handler:H.dotShow,help:'Show wired authentication state'},
  { ...global, path: ['aaa', 'new-model'], handler: H.aaaEnable, args: {},
    help: 'Use the default AAA method list for remote terminal logins' },
  ...(['host', 'client'] as const).map(kind => ({
    ...global, path: ['radius-server', kind, '<address>', 'key', '<key>'],
    args: {address: ipv4Arg('IPv4 address of the peer'), key: secretArg('Shared training key', 128)},
    fixedArgs: {kind}, handler: H.aaaRemote, noPrefixLength: 3,
    help: kind === 'host' ? 'Add a RADIUS server in the order it should be tried' : 'Accept RADIUS from this network access device',
  })),
  { ...global, path: ['radius-server', 'timeout', '<seconds>'], args: {seconds: intArg('Seconds per request', 1, 30)},
    noArgsOptional: true, handler: H.aaaTimeout, help: 'Set the RADIUS reply deadline in model seconds' },
  { ...global, path: [...methods, 'local'], args: {}, fixedArgs: {method: 'local'},
    handler: H.aaaMethods, help: 'Check only the local account database' },
  { ...global, path: [...methods, 'group', 'radius', '<fallback>'],
    args: {fallback: choiceArg('Consult the local database only after all servers time out', ['local'], true)},
    fixedArgs: {method: 'radius'}, handler: H.aaaMethods, help: 'Check central accounts and optionally allow local recovery' },
  { ...global, path: ['aaa', 'accounting', 'exec', 'default', 'start-stop', 'group', 'radius'],
    args: {}, handler: H.aaaAccounting, help: 'Send remote session start and stop records to RADIUS' },
  { ...base, mode: '@exec', privilege: 1, filterable: true, path: ['show', 'aaa', '<view>'],
    args: {view: choiceArg('Inspect remote access', ['servers', 'sessions', 'accounting', 'history'])},
    handler: H.aaaShow, help: 'Inspect authentication decisions, assigned roles and session accounting' },
]);
