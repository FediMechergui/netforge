/** Simulated IPFIX exporter/collector commands (P4 SEC-07). */
import type { CommandSpec } from '../../contracts/cli.js';
import { intArg, ipArg, NFOS_ONLY, wordArg } from './core-exec.js';

export const TELEMETRY_HANDLERS = Object.freeze({
  exporter: 'ipfix.exporter',
  monitor: 'ipfix.monitor',
  attach: 'ipfix.attach',
  collector: 'ipfix.collector',
  showExporter: 'ipfix.show-exporter',
  showCollector: 'ipfix.show-collector',
});
const H = TELEMETRY_HANDLERS;
const BASE = { grammars: NFOS_ONLY, since: 'P4', requiresAnyProcess: ['ipfix'], objectives: ['CYBEROPS.flow.export'] } as const;

export const TELEMETRY_GRAMMAR: readonly CommandSpec[] = Object.freeze<CommandSpec[]>([
  {
    ...BASE, mode: 'config', privilege: 15, allowNo: true,
    path: ['flow', 'exporter', '<name>', 'destination', '<destination>', 'port', '<port>', 'observation-domain', '<domain>'],
    args: {
      name: wordArg('Stable exporter name', { maxLength: 64, pattern: '^[A-Za-z][A-Za-z0-9_.-]*$' }),
      destination: ipArg('IPv4 or IPv6 collector address'),
      port: intArg('Simulated UDP collector port', 1, 65_535),
      domain: intArg('32-bit IPFIX observation-domain ID', 0, 0xffff_ffff),
    },
    help: 'Set a bounded IPv4/IPv6 IPFIX exporter destination and observation domain', handler: H.exporter,
  },
  {
    ...BASE, mode: 'config', privilege: 15, allowNo: true,
    path: ['flow', 'monitor', '<name>', 'exporter', '<exporter>', 'sample-one-in', '<sample>', 'idle-timeout', '<seconds>'],
    args: {
      name: wordArg('Stable monitor name', { maxLength: 64, pattern: '^[A-Za-z][A-Za-z0-9_.-]*$' }),
      exporter: wordArg('Configured exporter name', { maxLength: 64, pattern: '^[A-Za-z][A-Za-z0-9_.-]*$' }),
      sample: intArg('Deterministic seeded packet sample interval (1 means every packet)', 1, 65_535),
      seconds: intArg('Bounded idle-flow cache timeout in seconds', 1, 3_600),
    },
    help: 'Set exporter, deterministic packet sampling and flow idle timeout', handler: H.monitor,
  },
  {
    ...BASE, mode: 'config-if', privilege: 15, allowNo: true,
    path: ['ip', 'flow', 'monitor', '<name>', 'input'],
    args: { name: wordArg('Configured flow monitor name', { maxLength: 64, pattern: '^[A-Za-z][A-Za-z0-9_.-]*$' }) },
    help: 'Observe valid ingress IP packets on this routed interface', handler: H.attach,
  },
  {
    ...BASE, mode: 'config', privilege: 15, allowNo: true,
    path: ['ipfix', 'collector'], args: {},
    help: 'Enable a simulated dual-stack UDP IPFIX collector on port 4739', handler: H.collector,
  },
  {
    ...BASE, mode: 'config', privilege: 15, allowNo: true,
    path: ['ipfix', 'collector', 'port', '<port>'], args: { port: intArg('Local simulated UDP collector port', 1, 65_535) },
    help: 'Set the simulated UDP IPFIX collector port', handler: H.collector,
  },
  { ...BASE, mode: '@exec', privilege: 1, path: ['show', 'ipfix', 'exporter'], args: {}, help: 'Show configured exporters, monitors and live cache/export counters', handler: H.showExporter, filterable: true },
  { ...BASE, mode: '@exec', privilege: 1, path: ['show', 'ipfix', 'collector'], args: {}, help: 'Show listener, learned templates, collected records and sequence gaps', handler: H.showCollector, filterable: true },
]);

