import type { CommandSpec } from '../../contracts/cli.js';
import { choiceArg, ifaceArg, intArg, ipv4Arg, NFOS_ONLY, restArg, wordArg } from './core-exec.js';

export const PATH_HANDLERS = {
  slaOperation: 'config.ip-sla', slaSchedule: 'config.ip-sla-schedule', slaEcho: 'ip-sla.echo', slaNumber: 'ip-sla.number',
  slaTrack: 'config.track-sla', trackDelay: 'track.delay', routeMap: 'config.route-map', policyMatch: 'route-map.match',
  policySet: 'route-map.next-hop', ipPolicy: 'if.ip-policy', showSla: 'show.ip-sla', showRouteMap: 'show.route-map',
  showPolicy: 'show.ip-policy', testPolicy: 'show.ip-policy-test',
} as const;
const H = PATH_HANDLERS;
const base = { grammars: NFOS_ONLY, requiresAny: ['routing'], since: 'P4', objectives: ['P5.ENT.path-control'] } as const;
const global = { ...base, mode: 'config', privilege: 15, allowNo: true } as const;
const section = { ...global, sessionEffect: 'enter-mode' } as const;
const sla = { ...global, mode: 'config-ip-sla', noArgsOptional: true } as const;
const map = { ...global, mode: 'config-route-map', noArgsOptional: true } as const;
const show = { ...base, mode: '@exec', privilege: 1, filterable: true } as const;
const id = intArg('Operation number', 1, 2147483647);
const object = intArg('Tracking object', 1, 500);
const name = wordArg('Route map name', { maxLength: 63 });
const values = restArg('One or more names or numbers', 256);
const iface = ifaceArg('Interface name', { completion: 'interfaces' });

export const PATH_GRAMMAR: readonly CommandSpec[] = [
  { ...section, path: ['ip', 'sla', '<id>'], args: { id }, help: 'Configure a scheduled measurement',
    entersMode: 'config-ip-sla', handler: H.slaOperation },
  { ...global, path: ['ip', 'sla', 'schedule', '<id>', '<options>'], noArgsOptional: true, args: { id,
    options: { ...restArg('life seconds or forever, start-time now or after hh:mm:ss', 100), optional: true } },
    help: 'Start or stop an IP SLA operation', handler: H.slaSchedule },
  { ...sla, path: ['icmp-echo', '<target>', '<options>'], args: { target: ipv4Arg('IPv4 echo destination'),
    options: { ...restArg('source-interface name or source-ip address', 90), optional: true } },
    help: 'Measure round-trip time and reachability using echo requests', handler: H.slaEcho },
  ...([['frequency', 1, 604800, 'Seconds between measurements'], ['timeout', 1, 60000, 'Maximum wait for a reply in milliseconds'],
    ['threshold', 1, 60000, 'Round-trip threshold in milliseconds'], ['request-data-size', 0, 1472, 'ICMP data bytes']] as const)
    .map(([kind, lo, hi, help]) => ({ ...sla, path: [kind, '<value>'], args: { value: intArg(help, lo, hi) },
      help, fixedArgs: { kind }, handler: H.slaNumber })),
  { ...section, path: ['track', '<object>', 'ip', 'sla', '<id>', '<aspect>'], args: { object, id,
      aspect: choiceArg('Include slow replies in reachability, or require an on-time reply for state', ['reachability', 'state'], true) },
    help: 'Track the outcome of an IP SLA operation', entersMode: 'config-track', handler: H.slaTrack },
  { ...global, mode: 'config-track', path: ['delay', '<options>'], noArgsOptional: true,
    args: { options: restArg('down seconds and/or up seconds (0-180)', 40) }, help: 'Delay publication of a state change', handler: H.trackDelay },
  { ...section, path: ['route-map', '<name>', '<action>', '<sequence>'], args: { name,
    action: choiceArg('Disposition at this sequence', ['permit', 'deny'], true),
    sequence: { ...intArg('Evaluation order', 1, 65535), optional: true } },
    help: 'Edit one ordered route map clause', entersMode: 'config-route-map', handler: H.routeMap },
  { ...map, path: ['match', 'ip', 'address', '<lists>'], args: { lists: values }, help: 'Select packets permitted by any listed IPv4 access list', handler: H.policyMatch },
  { ...map, path: ['set', 'ip', 'next-hop', '<options>'], args: { options: restArg('Addresses, or verify-availability address order track object', 256) },
    handler: H.policySet, help: 'Choose a directly attached next hop, optionally checked by a tracking object' },
  { ...global, mode: ['config-if', 'config-subif'], path: ['ip', 'policy', 'route-map', '<name>'], args: { name },
    noArgsOptional: true, help: 'Apply a route map to forwarded packets on this input', handler: H.ipPolicy,
    portRequires: { roles: ['routed', 'wan', 'subif', 'svi', 'tunnel'], mismatch: '% Select a routed input interface.' } },
  ...(['configuration', 'statistics'] as const).map(view => ({ ...show, path: ['show', 'ip', 'sla', view, '<id>'],
    args: { id: { ...id, optional: true } }, fixedArgs: { view }, help: 'Inspect IP SLA ' + view, handler: H.showSla })),
  { ...show, path: ['show', 'route-map', '<name>'], args: { name: { ...name, optional: true } }, help: 'List clauses and current next-hop eligibility', handler: H.showRouteMap },
  { ...show, path: ['show', 'ip', 'policy'], help: 'Show ingress policy counters and the last packet decision', handler: H.showPolicy },
  { ...show, path: ['show', 'ip', 'policy', 'test', '<iface>', '<src>', '<dst>', '<options>'], args: { iface, src: ipv4Arg('Source'),
    dst: ipv4Arg('Destination'), options: { ...restArg('icmp, or tcp/udp source-port destination-port', 40), optional: true } },
    help: 'Test the route map without sending packets or changing counters', handler: H.testPolicy },
];
