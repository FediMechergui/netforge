import type { CommandSpec } from '../../contracts/cli.js';
import { ifaceArg, intArg, ipv4Arg, NFOS_ONLY } from './core-exec.js';

export const DIAGNOSTIC_HANDLERS = { packetTrace: 'diagnostics.packet-trace' } as const;
const spec = {
  mode: 'priv-exec', privilege: 15, handler: DIAGNOSTIC_HANDLERS.packetTrace,
  grammars: NFOS_ONLY, requiresAny: ['routing'], excludesAny: ['firewall', 'nat-gateway'], since: 'P4',
  objectives: ['P5.ENARSI.evidence.capture', 'P5.ENARSI.evidence.baseline', 'P5.ENARSI.evidence.verify'],
} as const;
const condition = ['debug', 'platform', 'condition'];
const trace = ['show', 'platform', 'packet-trace'];
const show = { ...spec, filterable: true } as const;
const destination = ipv4Arg('IPv4 destination address');

export const DIAGNOSTIC_GRAMMAR: readonly CommandSpec[] = [
  { ...spec, path: [...condition, 'ipv4', '<source>', '<destination>'], args: { source: ipv4Arg('IPv4 source address'), destination },
    fixedArgs: { op: 'pair' }, help: 'Match a directional IPv4 source and destination pair' },
  { ...spec, path: [...condition, 'interface', '<iface>', 'ingress'], args: { iface: ifaceArg('Ingress interface') },
    fixedArgs: { op: 'port' }, help: 'Restrict packet tracing to one ingress interface' },
  { ...spec, path: [...condition, 'start'], fixedArgs: { op: 'start' }, help: 'Start conditional IPv4 tracing' },
  { ...spec, path: [...condition, 'stop'], fixedArgs: { op: 'stop' }, help: 'Stop tracing and retain the packet paths' },
  { ...spec, path: ['debug', 'platform', 'packet-trace', 'packet', '<count>', 'circular'], args: { count: intArg('Retained packet paths', 1, 64) },
    fixedArgs: { op: 'size' }, help: 'Retain the newest matching packets' },
  { ...spec, path: ['clear', 'platform', 'condition', 'all'], fixedArgs: { op: 'reset' }, help: 'Remove all packet tracing conditions' },
  { ...spec, path: ['clear', 'platform', 'packet-trace', 'statistics'], fixedArgs: { op: 'clear' }, help: 'Discard collected paths and counters' },
  { ...show, path: ['show', 'platform', 'conditions'], fixedArgs: { op: 'conditions' }, help: 'Show tracing conditions and status' },
  { ...show, path: [...trace, 'summary'], fixedArgs: { op: 'summary' }, help: 'List retained packet paths and outcomes' },
  { ...show, path: [...trace, 'packet', '<number>'], args: { number: intArg('Trace number', 1, 2147483647) },
    fixedArgs: { op: 'packet' }, help: 'Explain one packet path, in order' },
  ...['baseline', 'compare'].flatMap((op): CommandSpec[] => [
    { ...spec, path: ['diagnostic', op, 'show', 'ip', 'route', '<destination>'], args: { destination },
      fixedArgs: { op, target: 'route' }, help: 'Record or compare a longest-prefix lookup' },
    { ...spec, path: ['diagnostic', op, 'show', 'ip', 'interface', 'brief'],
      fixedArgs: { op, target: 'interfaces' }, help: 'Record or compare interface addressing and status' },
  ]),
];
