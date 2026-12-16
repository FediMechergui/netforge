import type { CommandCtx, CommandHandler } from '../../contracts/cli.js';
import { readIpfixRuntimeConfig, IPFIX_UDP_PORT } from '../../protocols/ipfix.js';
import { configTextLinesOf } from '../config-text.js';
import { TELEMETRY_HANDLERS as H } from '../grammar/telemetry.js';
import { roleOf, selectedInterface, selectedPort } from './common.js';

const outcome = (error: string | undefined) => error === undefined ? {} : { error };

const exporter: CommandHandler = (ctx, args, negate) => {
  const name = args['name']!, line = ['flow', 'exporter', name, 'destination', args['destination']!, 'port', String(args['port']), 'observation-domain', String(args['domain'])];
  const existing = configTextLinesOf(ctx.running.root).filter((row) => row.context.length === 0 && !row.negate && row.tokens[0] === 'flow' && row.tokens[1] === 'exporter' && row.tokens[2] === name);
  if (!negate && existing.some((row) => row.tokens.join(' ') !== line.join(' '))) return { error: `% Exporter ${name} already exists; remove it before replacing its destination or domain.` };
  return outcome(ctx.config(line, negate, []));
};

const monitor: CommandHandler = (ctx, args, negate) => {
  const name = args['name']!, exporterName = args['exporter']!;
  const config = readIpfixRuntimeConfig(ctx.running.root);
  if (!negate && !config.exporters.has(exporterName)) return { error: `% Configure exporter ${exporterName} before referring to it from a monitor.` };
  const line = ['flow', 'monitor', name, 'exporter', exporterName, 'sample-one-in', String(args['sample']), 'idle-timeout', String(args['seconds'])];
  const existing = configTextLinesOf(ctx.running.root).filter((row) => row.context.length === 0 && !row.negate && row.tokens[0] === 'flow' && row.tokens[1] === 'monitor' && row.tokens[2] === name);
  if (!negate && existing.some((row) => row.tokens.join(' ') !== line.join(' '))) {
    for (const row of existing) {
      const error = ctx.config(row.tokens, true, []);
      if (error !== undefined) return { error };
    }
  }
  return outcome(ctx.config(line, negate, []));
};

const attach: CommandHandler = (ctx, args, negate) => {
  const port = selectedInterface(ctx);
  if (port === undefined) return { error: '% Select a routed interface first.' };
  const view = selectedPort(ctx);
  if (view === undefined || !['routed', 'svi', 'tunnel', 'wan'].includes(roleOf(ctx, view))) return { error: '% IPFIX input monitoring needs a routed interface.' };
  const monitorName = args['name']!;
  const config = readIpfixRuntimeConfig(ctx.running.root);
  if (!negate && !config.monitors.has(monitorName)) return { error: `% Configure monitor ${monitorName} before attaching it to an interface.` };
  const matching = configTextLinesOf(ctx.running.root).filter((row) => JSON.stringify(row.context) === JSON.stringify(ctx.context)
    && !row.negate && row.tokens[0] === 'ip' && row.tokens[1] === 'flow' && row.tokens[2] === 'monitor');
  if (negate) {
    const row = matching.find((current) => current.tokens[3] === monitorName);
    return row === undefined ? {} : outcome(ctx.config(row.tokens, true));
  }
  for (const row of matching) {
    if (row.tokens[3] === monitorName) return {};
    const error = ctx.config(row.tokens, true);
    if (error !== undefined) return { error };
  }
  return outcome(ctx.config(['ip', 'flow', 'monitor', monitorName, 'input'], false));
};

const collector: CommandHandler = (ctx, args, negate) => {
  const existing = configTextLinesOf(ctx.running.root).filter((row) => row.context.length === 0 && !row.negate
    && row.tokens[0] === 'ipfix' && row.tokens[1] === 'collector');
  if (negate) {
    for (const row of existing) {
      const error = ctx.config(row.tokens, true, []);
      if (error !== undefined) return { error };
    }
    return {};
  }
  for (const row of existing) {
    const error = ctx.config(row.tokens, true, []);
    if (error !== undefined) return { error };
  }
  const port = args['port'] === undefined ? IPFIX_UDP_PORT : Number(args['port']);
  return outcome(ctx.config(['ipfix', 'collector', 'port', String(port)], false, []));
};

function processState(ctx: CommandCtx): Record<string, unknown> {
  return ctx.processState('ipfix')?.state ?? {};
}

const showExporter: CommandHandler = (ctx) => {
  const config = readIpfixRuntimeConfig(ctx.running.root);
  const state = processState(ctx);
  const lines = ['IPFIX exporters and flow monitors'];
  for (const entry of config.exporters.values()) lines.push(`Exporter ${entry.name}: ${entry.destination}:${entry.port}, observation domain ${entry.observationDomainId}`);
  if (config.exporters.size === 0) lines.push('No exporters configured.');
  for (const entry of config.monitors.values()) lines.push(`Monitor ${entry.name}: exporter ${entry.exporter}, deterministic 1-in-${entry.sampleOneIn}, idle timeout ${entry.idleTimeoutSeconds}s`);
  for (const [port, name] of config.interfaceMonitors) lines.push(`Input ${port}: monitor ${name}`);
  lines.push(`Observed ${Number(state['observedPackets'] ?? 0)} packets; sampled ${Number(state['sampledPackets'] ?? 0)}; sampled out ${Number(state['sampledOutPackets'] ?? 0)}; active flows ${Number(state['activeFlows'] ?? 0)}; cache drops ${Number(state['cacheDrops'] ?? 0)}.`);
  lines.push(`Exported ${Number(state['exportedRecords'] ?? 0)} records in ${Number(state['messagesSent'] ?? 0)} UDP messages; send errors ${Number(state['sendErrors'] ?? 0)}.`);
  if (typeof state['lastError'] === 'string') lines.push(`Last telemetry error: ${state['lastError']}`);
  return { output: lines.join('\n') };
};

const showCollector: CommandHandler = (ctx) => {
  const state = processState(ctx);
  const port = state['collectorPort'];
  const templates = Array.isArray(state['templates']) ? state['templates'] as readonly Record<string, unknown>[] : [];
  const records = Array.isArray(state['records']) ? state['records'] as readonly Record<string, unknown>[] : [];
  const lines = [`IPFIX collector: ${port === undefined ? 'disabled' : `UDP port ${port}`} on IPv4 and IPv6`,
    `Received ${Number(state['collectedMessages'] ?? 0)} messages; decoded ${Number(state['collectedRecords'] ?? 0)} records; sequence gaps ${Number(state['sequenceGaps'] ?? 0)}; malformed ${Number(state['malformedMessages'] ?? 0)}; retained ${Number(state['retainedRecords'] ?? 0)}; retention drops ${Number(state['retentionDrops'] ?? 0)}.`];
  for (const template of templates) lines.push(`Domain ${String(template['observationDomainId'])}, template ${String(template['templateId'])}, expires at ${String(template['expiresAt'])}s`);
  for (const record of records) {
    const sourcePort = record['sourcePort'] === undefined ? '' : `:${String(record['sourcePort'])}`;
    const destinationPort = record['destinationPort'] === undefined ? '' : `:${String(record['destinationPort'])}`;
    const sampling = record['samplingInterval'] === undefined ? '' : `, sample 1-in-${String(record['samplingInterval'])}`;
    lines.push(`Domain ${String(record['observationDomainId'])}, ${String(record['source'])}${sourcePort} -> ${String(record['destination'])}${destinationPort}, protocol ${String(record['protocol'])}, ${String(record['packets'])} packets, ${String(record['ipOctets'])} IP octets${sampling}`);
    if (record['flowStartMilliseconds'] !== undefined) lines.push('  First packet ' + record['startStamp'] + ' UTC, milliseconds ' + record['flowStartMilliseconds'] + ' to ' +
      record['flowEndMilliseconds'] + ', exporter ' + record['exporterAddress'] + ', exported at ' + record['exportTimeSeconds'] + ' s');
  }
  if (typeof state['lastError'] === 'string') lines.push(`Last telemetry error: ${state['lastError']}`);
  return { output: lines.join('\n') };
};

export const telemetryHandlers: Readonly<Record<string, CommandHandler>> = {
  [H.exporter]: exporter,
  [H.monitor]: monitor,
  [H.attach]: attach,
  [H.collector]: collector,
  [H.showExporter]: showExporter,
  [H.showCollector]: showCollector,
};

