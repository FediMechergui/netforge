import type { CommandSpec } from '../../contracts/cli.js';
import { choiceArg, intArg, ipv4Arg, NFOS_ONLY, secretArg } from './core-exec.js';

export const AAA_HANDLERS = {
  aaaEnable: 'aaa.new-model',
  aaaRemote: 'aaa.radius-peer',
  aaaTimeout: 'aaa.timeout',
  aaaMethods: 'aaa.methods',
  aaaAccounting: 'aaa.accounting',
  aaaShow: 'aaa.show',
} as const;

const H = AAA_HANDLERS;
const base = { grammars: NFOS_ONLY, requiresAnyProcess: ['vty'], since: 'P4', objectives: ['P4.ND.aaa.access'] } as const;
const global = { ...base, mode: 'config', privilege: 15, allowNo: true } as const;
const methods = ['aaa', 'authentication', 'login', 'default'];
export const AAA_GRAMMAR: readonly CommandSpec[] = Object.freeze<CommandSpec[]>([
  { ...global, path: ['aaa', 'new-model'], handler: H.aaaEnable, args: {},
    help: 'Use the default AAA method list for remote terminal logins' },
  ...(['host', 'client'] as const).map(kind => ({
    ...global, path: ['radius-server', kind, '<address>', 'key', '<key>'],
    args: {address: ipv4Arg('IPv4 address of the peer'), key: secretArg('Shared training key', 128)},
    fixedArgs: {kind}, handler: H.aaaRemote, noArgsOptional: true,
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
