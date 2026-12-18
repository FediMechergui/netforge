import type { CommandSpec } from '../../contracts/cli.js';
import { WEB_APPS, ZONE_PROTOCOLS } from '../../contracts/zones.js';
import { choiceArg, intArg, NFOS_ONLY, restArg, wordArg } from './core-exec.js';

export const ZONE_HANDLERS = {
  zoneDefine: 'zone.define', zoneDescribe: 'zone.describe', zoneMember: 'zone.member', zonePair: 'zone.pair',
  zoneClass: 'zone.class', zoneMatch: 'zone.match', zonePolicy: 'zone.policy', zoneRule: 'zone.rule',
  sensor: 'zone.sensor', appProfile: 'zone.app-profile', appRule: 'zone.app-rule', appApply: 'zone.app-apply', appShow: 'zone.app-show',
  zoneAction: 'zone.action', zoneApply: 'zone.apply', zoneShow: 'zone.show',
} as const;
const H = ZONE_HANDLERS;
const base = {privilege: 15, grammars: NFOS_ONLY, requiresAny: ['routing'], since: 'P4', objectives: ['P4.ND.zones.inspect']} as const;
const config = {...base, mode: 'config', allowNo: true} as const;
const show = {...base, mode: '@exec', privilege: 1, handler: H.zoneShow, filterable: true} as const;
const name = wordArg('Name using letters, digits, dots, underscores or hyphens', {maxLength: 64});
const classes = ['class-map', 'type', 'inspect'];
const policy = ['policy-map', 'type', 'inspect'];
const app = {...config, objectives: ['P4.ND.application.profile']} as const;
const appReport = {...show, handler: H.appShow, objectives: ['P4.ND.application.profile']} as const;
const signatureId = intArg('Numeric priority, lowest first', 1, 65535);
const sensor = {...config, mode: 'config-sec-zone-pair', handler: H.sensor, objectives: ['P4.ND.ips.mode']} as const;
const signaturePath = ['sensor', 'signature', '<seq>', '<action>', 'method', '<method>', 'path', '<path>', 'tag', '<tag>'];
const signatureArgs = {
  seq: signatureId, action: choiceArg('Action in inline mode', ['alert', 'block']),
  method: choiceArg('Request method', ['GET', 'POST', 'any']),
  path: wordArg('Exact path or any', {maxLength: 128}), tag: wordArg('Exact X-Lab-Tag value or any', {maxLength: 32}),
};
const reports = ['show', ...policy, 'zone-pair'];
export const ZONE_GRAMMAR = Object.freeze<CommandSpec[]>([
  {...config, path: ['zone', 'security', '<name>'], args: {name}, handler: H.zoneDefine,
    entersMode: 'config-sec-zone', help: 'Define an IPv4 transit security zone'},
  {...config, mode: 'config-sec-zone', path: ['description', '<text>'], args: {text: restArg('Zone description', 128)},
    handler: H.zoneDescribe, noArgsOptional: true, help: 'Describe the role of this zone'},
  {...config, mode: ['config-if', 'config-subif'], path: ['zone-member', 'security', '<name>'], args: {name},
    portRequires: {roles: ['routed', 'subif', 'svi', 'wan'], mismatch: '% Security zones require a routed interface.'},
    handler: H.zoneMember, noArgsOptional: true, help: 'Assign this interface to a security zone'},
  {...config, path: ['zone-pair', 'security', '<name>', 'source', '<source>', 'destination', '<destination>'],
    args: {name, source: name, destination: name}, handler: H.zonePair, entersMode: 'config-sec-zone-pair',
    help: 'Define a direction between two security zones'},
  {...config, path: ['zone-pair', 'security', '<name>'], args: {name}, handler: H.zonePair,
    entersMode: 'config-sec-zone-pair', help: 'Edit an existing zone pair'},
  {...config, mode: 'config-sec-zone-pair', path: ['service-policy', 'type', 'inspect', '<name>'], args: {name},
    handler: H.zoneApply, noArgsOptional: true, help: 'Apply an inspection policy to this direction'},
  {...config, path: [...classes, '<name>'], args: {name}, handler: H.zoneClass, entersMode: 'config-cmap-inspect',
    help: 'Define a class that requires all its conditions'},
  {...config, path: [...classes, '<combine>', '<name>'], args: {combine: choiceArg('How to combine conditions', ['match-any', 'match-all']), name},
    handler: H.zoneClass, entersMode: 'config-cmap-inspect', help: 'Group protocol and access-list matches'},
  {...config, mode: 'config-cmap-inspect', path: ['match', 'protocol', '<protocol>'],
    args: {protocol: choiceArg('Protocol or well-known server port', ZONE_PROTOCOLS)}, handler: H.zoneMatch,
    help: 'Classify a protocol or service by its destination port'},
  {...config, mode: 'config-cmap-inspect', path: ['match', 'access-group', 'name', '<name>'], args: {name},
    handler: H.zoneMatch, help: 'Match packets permitted by this IPv4 access list'},
  {...config, path: [...policy, '<name>'], args: {name}, handler: H.zonePolicy,
    entersMode: 'config-pmap-inspect', help: 'Create an ordered inspection policy'},
  {...config, mode: 'config-pmap-inspect', path: ['class', 'type', 'inspect', '<name>'], args: {name},
    handler: H.zoneRule, entersMode: 'config-pmap-inspect-c', help: 'Select an inspection class'},
  {...config, mode: 'config-pmap-inspect', path: ['class', 'class-default'], fixedArgs: {name: 'class-default'},
    handler: H.zoneRule, entersMode: 'config-pmap-inspect-c', help: 'Set the action for unmatched packets'},
  ...['inspect', 'pass', 'drop', 'drop log'].map(action => ({
    ...config, mode: 'config-pmap-inspect-c', path: action.split(' '), fixedArgs: {action}, handler: H.zoneAction,
    help: action === 'inspect' ? 'Track matching connections and permit their replies'
      : action === 'pass' ? 'Forward in this direction without creating state'
      : action === 'drop' ? 'Deny matching packets' : 'Deny matching packets and record a log message',
  })),
  {...sensor, path: ['sensor', 'mode', '<mode>'], args: {mode: choiceArg('Observe or prevent matches', ['monitor', 'inline'])},
    noArgsOptional: true, fixedArgs: {part: 'mode'}, help: 'Monitor or prevent simulated HTTP requests on this zone pair'},
  {...sensor, path: ['sensor', 'signature', '<seq>'], args: {seq: signatureId},
    help: 'Review a signature or remove it with no sensor signature'},
  {...sensor, path: signaturePath, args: signatureArgs, help: 'Match method, exact path and an inert training label'},
  {...sensor, path: [...signaturePath, 'threshold', '<count>', 'seconds', '<seconds>'],
    args: {...signatureArgs, count: intArg('Unique requests per client and server', 2, 32), seconds: intArg('Rolling interval', 1, 300)},
    help: 'Require repeated matching requests in a time window'},
  {...show, path: ['show', 'zone-pair', 'security', 'alerts'], fixedArgs: {view: 'alerts'},
    objectives: ['P4.ND.ips.mode'], help: 'List configured sensor signatures and recent alerts'},
  {...app, path: ['application-policy', '<name>'], args: {name}, handler: H.appProfile, entersMode: 'config-app-policy',
    help: 'Define an ordered policy for simulated HTTP requests'},
  {...app, mode: 'config-app-policy', path: ['rule', '<seq>', '<action>', 'application', '<app>', 'host', '<host>', 'path', '<path>'],
    args: {seq: intArg('Rule number evaluated in ascending order', 1, 65535), action: choiceArg('Action on match', ['permit', 'deny']),
      app: choiceArg('Recognized application or any supported request', [...WEB_APPS, 'any']),
      host: wordArg('Exact host name, IP address or any', {maxLength: 253}), path: wordArg('Path subtree beginning with / or any', {maxLength: 256})},
    handler: H.appRule, help: 'Match a request by application, host and path'},
  {...app, mode: 'config-app-policy', path: ['rule', '<seq>'], args: {seq: intArg('Existing rule number', 1, 65535)},
    handler: H.appRule, help: 'Display a rule or remove it with no rule'},
  {...app, mode: 'config-sec-zone-pair', path: ['service-policy', 'type', 'application', '<name>'], args: {name},
    handler: H.appApply, noArgsOptional: true, help: 'Filter client requests on inspected TCP sessions'},
  {...appReport, path: ['show', 'application-policy'], help: 'Show application rules and zone pair attachments'},
  {...appReport, path: ['show', 'application-policy', 'decisions'], fixedArgs: {view: 'decisions'},
    help: 'Review recent application decisions without query strings or bodies'},
  {...show, path: ['show', 'zone', 'security'], fixedArgs: {view: 'zones'}, help: 'List zones and member interfaces'},
  {...show, path: ['show', 'zone-pair', 'security'], fixedArgs: {view: 'pairs'}, help: 'List directed pairs and inspection policies'},
  {...show, path: reports, fixedArgs: {view: 'rules'}, help: 'Show ordered rules, actions and firewall counters'},
  {...show, path: [...reports, 'sessions'], fixedArgs: {view: 'sessions'}, help: 'Show tracked flows and their remaining lifetimes'},
]);
