/**
 * Router IPFIX exporter and collector (P4 SEC-07).
 *
 * This daemon is silent until an exporter, an input monitor, or a collector is configured. IPv4/IPv6
 * hand it validated ingress tuple observations; it samples, maintains a bounded active-flow cache and
 * exports expired records as the actual IPFIX v10 bytes carried by simulated UDP. No host sockets are used.
 */
import { configTextLinesOf } from '../cli/config-text.js';
import type { CaptureFlowRecord } from '../contracts/capture.js';
import type { ConfigDelta, ConfigNode } from '../contracts/config.js';
import type { IpAddress, IpFamily } from '../contracts/addr.js';
import type { Action, DebugEvent, Process, ProcessCtx, StateView } from '../contracts/process.js';
import type { ProcessEvent } from '../contracts/transport.js';
import type { PortId } from '../contracts/ids.js';
import { parseIpv4 } from '../contracts/addr.js';
import { normalizeIpv6 } from '../core/addr6.js';
import { formatClock } from '../contracts/clock.js';
import { SEC, MS } from '../contracts/time.js';
import type { ClockRow } from '../contracts/tables.js';
import { buildIpfixExport, IpfixCollector, IPFIX_MAX_COLLECTOR_RECORDS } from '../telemetry/ipfix.js';

export const IPFIX_PROCESS: Process['name'] = 'ipfix';
export const IPFIX_UDP_PORT = 4739;
export const IPFIX_MAX_ACTIVE_FLOWS = 1_024;
export const IPFIX_MAX_EXPORTED_MESSAGES_PER_FLOW = 2;
const DEBUG_RING = 128;
const EXPORT4 = 'ipfix-export-v4';
const EXPORT6 = 'ipfix-export-v6';
const COLLECT4 = 'ipfix-collect-v4';
const COLLECT6 = 'ipfix-collect-v6';

export interface IpfixExporterConfig {
  name: string;
  destination: IpAddress;
  port: number;
  observationDomainId: number;
}

export interface IpfixMonitorConfig {
  name: string;
  exporter: string;
  sampleOneIn: number;
  idleTimeoutSeconds: number;
}

export interface IpfixRuntimeConfig {
  exporters: Map<string, IpfixExporterConfig>;
  monitors: Map<string, IpfixMonitorConfig>;
  interfaceMonitors: Map<PortId, string>;
  collectorPort?: number;
}

interface ActiveFlow {
  id: number;
  key: string;
  monitor: string;
  exporter: IpfixExporterConfig;
  sampleOneIn: number;
  flow: CaptureFlowRecord;
}

type IngressPacket = {
  kind: 'ext.ipfix.packet';
  family: 4 | 6;
  inputInterface: PortId;
  source: string;
  destination: string;
  protocol: number;
  sourcePort?: number;
  destinationPort?: number;
  ipOctets: number;
};

function validPort(value: string | undefined): number | undefined {
  const number = Number(value);
  return Number.isInteger(number) && number >= 1 && number <= 65_535 ? number : undefined;
}

function validU32(value: string | undefined): number | undefined {
  const number = Number(value);
  return Number.isInteger(number) && number >= 0 && number <= 0xffff_ffff ? number : undefined;
}

function validWord(value: string | undefined): value is string {
  return value !== undefined && /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(value);
}

function ipAddress(value: string | undefined): IpAddress | undefined {
  if (value === undefined) return undefined;
  if (parseIpv4(value) !== null) return value;
  return normalizeIpv6(value) ?? undefined;
}

/** Parse only canonical IPFIX commands. Invalid or incomplete rows never activate an exporter or listener. */
export function readIpfixRuntimeConfig(root: ConfigNode): IpfixRuntimeConfig {
  const config: IpfixRuntimeConfig = { exporters: new Map(), monitors: new Map(), interfaceMonitors: new Map() };
  for (const line of configTextLinesOf(root)) {
    if (line.negate) continue;
    const t = line.tokens;
    if (line.context.length === 0 && t[0] === 'flow' && t[1] === 'exporter' && validWord(t[2])
      && t[3] === 'destination' && t[4] !== undefined && t[5] === 'port' && t[6] !== undefined
      && t[7] === 'observation-domain' && t[8] !== undefined && t.length === 9) {
      const destination = ipAddress(t[4]);
      const port = validPort(t[6]);
      const observationDomainId = validU32(t[8]);
      if (destination !== undefined && port !== undefined && observationDomainId !== undefined) {
        config.exporters.set(t[2], { name: t[2], destination, port, observationDomainId });
      }
      continue;
    }
    if (line.context.length === 0 && t[0] === 'flow' && t[1] === 'monitor' && validWord(t[2])
      && t[3] === 'exporter' && validWord(t[4]) && t[5] === 'sample-one-in' && t[6] !== undefined
      && t[7] === 'idle-timeout' && t[8] !== undefined && t.length === 9) {
      const sampleOneIn = validU32(t[6]);
      const idleTimeoutSeconds = validU32(t[8]);
      if (sampleOneIn !== undefined && sampleOneIn >= 1 && sampleOneIn <= 65_535
        && idleTimeoutSeconds !== undefined && idleTimeoutSeconds >= 1 && idleTimeoutSeconds <= 3_600) {
        config.monitors.set(t[2], { name: t[2], exporter: t[4], sampleOneIn, idleTimeoutSeconds });
      }
      continue;
    }
    if (line.context.length === 1 && line.context[0]?.[0] === 'interface'
      && t[0] === 'ip' && t[1] === 'flow' && t[2] === 'monitor' && validWord(t[3]) && t[4] === 'input' && t.length === 5) {
      config.interfaceMonitors.set(line.context[0][1] ?? '', t[3]);
      continue;
    }
    if (line.context.length === 0 && t[0] === 'ipfix' && t[1] === 'collector') {
      const port = t.length === 2 ? IPFIX_UDP_PORT : t.length === 4 && t[2] === 'port' ? validPort(t[3]) : undefined;
      if (port !== undefined) config.collectorPort = port;
    }
  }
  return config;
}

export function ipfixAttachmentChanged(delta: ConfigDelta): boolean {
  const [first, second, third] = delta.line;
  return (delta.context.length === 0 && first === 'interface' && delta.op === 'unset')
    || (delta.context.length === 1 && delta.context[0]?.[0] === 'interface'
      && first === 'ip' && second === 'flow' && third === 'monitor');
}

/** Each IP stack keeps only its attached ports on the ingress hot path. */
export function monitoredIpfixPorts(ctx: ProcessCtx): ReadonlyMap<PortId, string> {
  return ctx.model.processes.includes(IPFIX_PROCESS) ? readIpfixRuntimeConfig(ctx.config.root).interfaceMonitors : new Map();
}

function familyOf(address: IpAddress): IpFamily { return parseIpv4(address) !== null ? 4 : 6; }

function socketFor(family: IpFamily, collector: boolean): string {
  if (collector) return family === 4 ? COLLECT4 : COLLECT6;
  return family === 4 ? EXPORT4 : EXPORT6;
}

function sameConfig(a: IpfixRuntimeConfig, b: IpfixRuntimeConfig): boolean {
  const stable = (c: IpfixRuntimeConfig) => JSON.stringify({
    exporters: [...c.exporters.entries()].sort(([x], [y]) => x.localeCompare(y)),
    monitors: [...c.monitors.entries()].sort(([x], [y]) => x.localeCompare(y)),
    interfaceMonitors: [...c.interfaceMonitors.entries()].sort(([x], [y]) => x.localeCompare(y)),
    collectorPort: c.collectorPort,
  });
  return stable(a) === stable(b);
}

export function createIpfix(): Process {
  let config: IpfixRuntimeConfig = { exporters: new Map(), monitors: new Map(), interfaceMonitors: new Map() };
  const active = new Map<string, ActiveFlow>();
  const opened = new Set<string>();
  const sequenceByDomain = new Map<number, number>();
  const collector = new IpfixCollector({ maxRecords: IPFIX_MAX_COLLECTOR_RECORDS });
  const debug: DebugEvent[] = [];
  let nextFlowId = 1;
  let observedPackets = 0;
  let sampledPackets = 0;
  let sampledOutPackets = 0;
  let unsupportedPackets = 0;
  let cacheDrops = 0;
  let exportedRecords = 0;
  let messagesSent = 0;
  let sendErrors = 0;
  let collectedMessages = 0;
  let collectedRecords = 0;
  let sequenceGaps = 0;
  let malformedMessages = 0;
  let lastError: string | undefined;

  function note(ctx: ProcessCtx, message: string, data?: Record<string, unknown>): void {
    const event: DebugEvent = { at: ctx.now, device: ctx.deviceId, process: IPFIX_PROCESS, category: 'ipfix', message, ...(data === undefined ? {} : { data }) };
    debug.push(event);
    if (debug.length > DEBUG_RING) debug.shift();
    ctx.debug('ipfix', message, data);
  }

  function socketActions(): Action[] {
    const out: Action[] = [];
    const wanted = new Set<string>();
    const exportFamilies = new Set([...config.exporters.values()].map((entry) => familyOf(entry.destination)));
    for (const family of exportFamilies) {
      const socket = socketFor(family, false);
      wanted.add(socket);
      if (!opened.has(socket)) {
        opened.add(socket);
        out.push({ type: 'request', to: 'udp', req: { kind: 'udp.open', owner: IPFIX_PROCESS, socket, family } });
      }
    }
    if (config.collectorPort !== undefined) {
      for (const family of [4, 6] as const) {
        const socket = socketFor(family, true);
        wanted.add(socket);
        if (!opened.has(socket)) {
          opened.add(socket);
          out.push({ type: 'request', to: 'udp', req: { kind: 'udp.open', owner: IPFIX_PROCESS, socket, family, localPort: config.collectorPort } });
        }
      }
    }
    for (const socket of [...opened]) if (!wanted.has(socket)) {
      opened.delete(socket);
      out.push({ type: 'request', to: 'udp', req: { kind: 'udp.close', socket } });
    }
    return out;
  }

  function flush(ctx: ProcessCtx, entry: ActiveFlow): Action[] {
    const current = active.get(entry.key);
    if (current?.id !== entry.id) return [];
    active.delete(entry.key);
    const actions: Action[] = [{ type: 'cancelTimer', key: `flow:${entry.id}` }];
    const sequenceNumber = sequenceByDomain.get(entry.exporter.observationDomainId) ?? 0;
    try {
      // Never backfill a flow observed before the current authenticated clock was selected.
      const selected = ctx.tables.get<ClockRow>('clock')?.get('clock');
      const verified = selected?.source === 'ntp' && selected.authenticationKeyId !== undefined && selected.since <= entry.flow.firstNs;
      const clock = verified ? ctx.clock() : undefined;
      if (clock) {
        const at = (time: number) => clock.unixMs + Math.floor((clock.subMsNs - (ctx.now - time)) / MS);
        entry.flow.flowStartMilliseconds = at(entry.flow.firstNs);
        entry.flow.flowEndMilliseconds = at(entry.flow.lastNs);
      }
      const encoded = buildIpfixExport([entry.flow], {
        exportTimeSeconds: clock ? Math.floor(clock.unixMs / 1000) : Math.floor(ctx.now / SEC),
        observationDomainId: entry.exporter.observationDomainId,
        sequenceNumber,
        maxRecords: 1,
      });
      if (encoded.omittedFlows > 0 || encoded.messages.length > IPFIX_MAX_EXPORTED_MESSAGES_PER_FLOW) {
        unsupportedPackets++;
        return actions;
      }
      sequenceByDomain.set(entry.exporter.observationDomainId, encoded.nextSequenceNumber);
      exportedRecords += encoded.exportedRecords;
      const family = familyOf(entry.exporter.destination);
      const socket = socketFor(family, false);
      if (!opened.has(socket)) {
        sendErrors++;
        lastError = `No IPv${family} exporter socket is open.`;
        return actions;
      }
      for (const message of encoded.messages) {
        actions.push({
          type: 'request',
          to: 'udp',
          req: { kind: 'udp.send', socket, dst: entry.exporter.destination, dstPort: entry.exporter.port, data: message.bytes, tag: `ipfix-${message.kind}` },
        });
        messagesSent++;
      }
    } catch (error) {
      sendErrors++;
      lastError = error instanceof Error ? error.message : 'IPFIX export failed.';
      note(ctx, `flow ${entry.id} could not be encoded: ${lastError}`, { flow: entry.key });
    }
    return actions;
  }

  function flowKey(monitor: string, packet: IngressPacket): string {
    return [monitor, packet.family, packet.inputInterface, packet.source, packet.destination, packet.protocol,
      packet.sourcePort ?? '-', packet.destinationPort ?? '-'].join('|');
  }

  function observe(ctx: ProcessCtx, value: unknown): Action[] {
    if (typeof value !== 'object' || value === null) return [];
    const packet = value as Partial<IngressPacket>;
    if (packet.kind !== 'ext.ipfix.packet' || (packet.family !== 4 && packet.family !== 6)
      || typeof packet.inputInterface !== 'string' || typeof packet.source !== 'string' || typeof packet.destination !== 'string'
      || !Number.isInteger(packet.protocol) || packet.protocol! < 0 || packet.protocol! > 255
      || !Number.isSafeInteger(packet.ipOctets) || packet.ipOctets! < 1) return [];
    observedPackets++;
    const monitorName = config.interfaceMonitors.get(packet.inputInterface);
    const monitor = monitorName === undefined ? undefined : config.monitors.get(monitorName);
    const exporter = monitor === undefined ? undefined : config.exporters.get(monitor.exporter);
    if (monitor === undefined || exporter === undefined) return [];
    if ((packet.protocol === 6 || packet.protocol === 17)
      && (!Number.isInteger(packet.sourcePort) || !Number.isInteger(packet.destinationPort))) {
      unsupportedPackets++;
      return [];
    }
    if (monitor.sampleOneIn > 1 && ctx.stream('sample').nextInt(1, monitor.sampleOneIn) !== 1) {
      sampledOutPackets++;
      return [];
    }
    sampledPackets++;
    const key = flowKey(monitor.name, packet as IngressPacket);
    let entry = active.get(key);
    if (entry === undefined) {
      if (active.size >= IPFIX_MAX_ACTIVE_FLOWS) {
        cacheDrops++;
        return [];
      }
      const flow: CaptureFlowRecord = {
        interface: (() => {
          const order = ctx.ifIndexSource?.();
          const all = [...(order?.physical ?? []), ...(order?.virtual ?? [])];
          const index = all.indexOf(packet.inputInterface as PortId);
          return index < 0 ? 0 : index + 1;
        })(),
        proto: packet.protocol === 6 ? 'tcp' : packet.protocol === 17 ? 'udp' : 'ip',
        ipProtocol: packet.protocol,
        src: packet.source,
        dst: packet.destination,
        packets: 0,
        bytes: 0,
        ipBytes: 0,
        firstNs: ctx.now,
        lastNs: ctx.now,
        ...(packet.sourcePort === undefined ? {} : { srcPort: packet.sourcePort }),
        ...(packet.destinationPort === undefined ? {} : { dstPort: packet.destinationPort }),
        ...(monitor.sampleOneIn > 1 ? { samplingInterval: monitor.sampleOneIn } : {}),
      };
      entry = { id: nextFlowId++, key, monitor: monitor.name, exporter: { ...exporter }, sampleOneIn: monitor.sampleOneIn, flow };
      active.set(key, entry);
    }
    entry.flow.packets++;
    entry.flow.ipBytes = (entry.flow.ipBytes ?? 0) + packet.ipOctets!;
    entry.flow.bytes += packet.ipOctets!;
    entry.flow.lastNs = ctx.now;
    const timeout = monitor.idleTimeoutSeconds * SEC;
    return [
      { type: 'cancelTimer', key: `flow:${entry.id}` },
      { type: 'timer', key: `flow:${entry.id}`, delay: timeout },
    ];
  }

  function parseCollectorEvent(ctx: ProcessCtx, ev: Extract<ProcessEvent, { kind: 'sock.datagram' }>): void {
    try {
      const result = collector.receive(ev.data, Math.floor(ctx.now / SEC));
      for (const record of collector.records.slice(collector.records.length - result.dataRecords)) {
        if (record.flowStartMilliseconds === undefined) continue;
        record.exporterAddress = ev.from;
        record.startStamp = formatClock({ source: 'host', authoritative: true, unixMs: record.flowStartMilliseconds,
          subMsNs: 0, tz: { name: 'UTC', offsetMin: 0 } }, 'timestamp-msec');
      }
      collectedMessages++;
      collectedRecords += result.dataRecords;
      if (result.sequenceGap !== undefined) sequenceGaps++;
      lastError = undefined;
      note(ctx, `received IPFIX v10 message from ${ev.from}:${ev.fromPort}`, {
        observationDomainId: result.observationDomainId, sequenceNumber: result.sequenceNumber,
        templates: result.templateIds, dataRecords: result.dataRecords, sequenceGap: result.sequenceGap,
      });
    } catch (error) {
      malformedMessages++;
      lastError = error instanceof Error ? error.message : 'Malformed IPFIX message.';
      note(ctx, `rejected IPFIX message: ${lastError}`, { from: ev.from, port: ev.fromPort });
    }
  }

  function sync(ctx: ProcessCtx): Action[] {
    const next = readIpfixRuntimeConfig(ctx.config.root);
    if (!sameConfig(config, next)) {
      const out: Action[] = [];
      for (const entry of active.values()) out.push({ type: 'cancelTimer', key: `flow:${entry.id}` });
      active.clear();
      if (next.collectorPort !== config.collectorPort) {
        for (const socket of [COLLECT4, COLLECT6]) {
          if (opened.delete(socket)) out.push({ type: 'request', to: 'udp', req: { kind: 'udp.close', socket } });
        }
      }
      config = next;
      note(ctx, 'telemetry configuration changed; active flow cache was reset', {
        exporters: config.exporters.size, monitors: config.monitors.size,
        monitoredInterfaces: config.interfaceMonitors.size, collector: config.collectorPort,
      });
      out.push(...socketActions());
      return out;
    }
    return socketActions();
  }

  return {
    name: IPFIX_PROCESS,
    onPdu: () => [],
    init(ctx: ProcessCtx): Action[] { return sync(ctx); },
    onConfig(ctx: ProcessCtx, delta: ConfigDelta): Action[] {
      const [first, second] = delta.line;
      const flowCommand = (first === 'flow' && (second === 'exporter' || second === 'monitor'))
        || (first === 'ipfix' && second === 'collector');
      return ipfixAttachmentChanged(delta) || (delta.context.length === 0 && flowCommand) ? sync(ctx) : [];
    },
    onTimer(ctx: ProcessCtx, key: string): Action[] {
      if (!key.startsWith('flow:')) return [];
      const id = Number(key.slice(5));
      const entry = [...active.values()].find((flow) => flow.id === id);
      return entry === undefined ? [] : flush(ctx, entry);
    },
    onEvent(ctx: ProcessCtx, ev: ProcessEvent): Action[] {
      if (ev.kind === 'ext.ipfix.packet') return observe(ctx, ev);
      if (ev.kind === 'sock.datagram' && (ev.socket === COLLECT4 || ev.socket === COLLECT6)) {
        parseCollectorEvent(ctx, ev);
        return [];
      }
      if (ev.kind === 'sock.error') {
        sendErrors++;
        lastError = `${ev.code}${ev.detail === undefined ? '' : `: ${ev.detail}`}`;
        note(ctx, `UDP telemetry socket ${ev.socket} reported ${lastError}`, { socket: ev.socket, code: ev.code });
      }
      return [];
    },
    onShutdown(ctx: ProcessCtx): Action[] {
      const out: Action[] = [];
      for (const entry of active.values()) out.push({ type: 'cancelTimer', key: `flow:${entry.id}` });
      for (const socket of opened) out.push({ type: 'request', to: 'udp', req: { kind: 'udp.close', socket } });
      active.clear();
      opened.clear();
      return out;
    },
    stateSnapshot(): StateView {
      const result: Record<string, unknown> = {
        process: IPFIX_PROCESS,
        state: {
          exporters: [...config.exporters.values()].map((entry) => ({ ...entry })),
          monitors: [...config.monitors.values()].map((entry) => ({ ...entry })),
          interfaceMonitors: [...config.interfaceMonitors.entries()].map(([iface, monitor]) => ({ iface, monitor })),
          collectorPort: config.collectorPort,
          observedPackets, sampledPackets, sampledOutPackets, unsupportedPackets,
          activeFlows: active.size, cacheDrops, exportedRecords, messagesSent, sendErrors,
          collectedMessages, collectedRecords, sequenceGaps, malformedMessages,
          retainedRecords: collector.records.length, retentionDrops: collector.droppedRecords,
          records: collector.records.map((record) => ({ ...record })),
          templates: collector.learnedTemplates.map((template) => ({ ...template, fields: template.fields.map((field) => ({ ...field })) })),
          lastError,
          flows: [...active.values()].map(({ id, monitor, exporter, flow }) => ({ id, monitor, exporter: exporter.name, ...flow })),
        },
      };
      return result as unknown as StateView;
    },
    debugEvents(): readonly DebugEvent[] { return debug.slice(); },
  };
}

