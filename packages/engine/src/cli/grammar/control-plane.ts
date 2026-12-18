import type { CommandSpec } from '../../contracts/cli.js';
import { choiceArg, intArg, NFOS_ONLY, wordArg } from './core-exec.js';
import { QOS_CAPABILITIES } from './qos.js';

export const CONTROL_HANDLERS = {
  controlPlane: 'config.control-plane',
  controlInput: 'control-plane.input',
  showControl: 'show.policy-map-control-plane',
  loginBlock: 'login.block-for',
  loginException: 'login.quiet-mode',
  showLogin: 'show.login',
} as const;
const H = CONTROL_HANDLERS;
const configure = {mode: 'config', privilege: 15, allowNo: true} as const;
const show = {mode: '@exec', privilege: 1, filterable: true} as const;
const plane = {grammars: NFOS_ONLY, requiresAny: QOS_CAPABILITIES, since: 'P4', objectives: ['P5.ENCOR.security.limit']} as const;
const access = {grammars: NFOS_ONLY, requiresAnyProcess: ['vty'], since: 'P4', objectives: ['P5.ENCOR.security.quiet']} as const;

export const CONTROL_GRAMMAR: readonly CommandSpec[] = Object.freeze<CommandSpec[]>([
  {...configure, ...plane, path: ['control-plane'], args: {}, handler: H.controlPlane, entersMode: 'config-cp',
    sessionEffect: 'enter-mode', help: 'Protect traffic delivered to this router'},
  {...configure, ...plane, mode: 'config-cp', path: ['service-policy', 'input', '<name>'], handler: H.controlInput,
    noArgsOptional: true, args: {name: wordArg('Policy map for packets addressed to the router', {maxLength: 40})},
    help: 'Share one input policy across all receiving interfaces'},
  {...show, ...plane, path: ['show', 'policy-map', 'control-plane', '<direction>'], handler: H.showControl,
    args: {direction: choiceArg('Traffic arriving for local processing', ['input'], true)},
    help: 'Inspect local traffic matches, policing decisions and drops'},
  {...configure, ...access, path: ['login', 'block-for', '<block>', 'attempts', '<tries>', 'within', '<window>'],
    args: {block: intArg('Quiet period in seconds', 1, 65535), tries: intArg('Failed attempts to trigger quiet mode', 1, 256),
      window: intArg('Observation window in seconds', 1, 65535)}, noPrefixLength: 2, handler: H.loginBlock,
    help: 'Pause new remote logins after repeated authentication failures'},
  {...configure, ...access, path: ['login', 'quiet-mode', 'access-class', '<list>'],
    args: {list: wordArg('IPv4 access list of trusted management sources', {maxLength: 64})}, noArgsOptional: true,
    handler: H.loginException, help: 'Allow a trusted source to authenticate during quiet mode'},
  {...show, ...access, path: ['show', 'login'], args: {}, handler: H.showLogin, help: 'Check the login window and time left in quiet mode'},
]);
