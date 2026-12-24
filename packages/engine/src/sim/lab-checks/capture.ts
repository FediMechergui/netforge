/** Packet assertions use real clone wire captures, never the live trace (P3c S38, RC14). */
import { parseDisplayFilter } from '../../capture/filter/parser.js';
import type { CaptureSpec } from '../../contracts/capture.js';
import type { FollowStreamResult } from '../../contracts/capture.js';
import type { LabAssertion } from '../../contracts/scenario.js';
import type { Simulation } from '../../contracts/simulation.js';
import type { DeviceRuntime } from '../../contracts/device.js';
import type { TrafficFlowSpec } from '../../contracts/process.js';
import { buildIpfixExport, IpfixCollector } from '../../telemetry/ipfix.js';
import { MS, SEC } from '../../contracts/time.js';
import type { TraceEvent } from '../../contracts/trace.js';
import { decodeTrafficHeader, planTrafficFlow } from '../../protocols/traffic.js';
import { SIM_PROCESS_NAME } from '../simulation.js';
import { canonicalJson, deviceNamed, fail, noDevice, noPort, pingAddressOf, portNamed, resolveFaults, runPing, runTransportProbe, settleNsOf, type Check, type CloneHost } from './core.js';

export const LAB_CAPTURE_MAX_RECORDS = 10_000;
export const LAB_CAPTURE_MAX_MS = 300_000;
export const LAB_CAPTURE_MAX_EVENTS = 200_000;
type Assertion = Extract<LabAssertion, { kind: 'packetSeen' }>;
type StreamAssertion = Extract<LabAssertion, { kind: 'captureStream' }>;
type FlowAssertion = Extract<LabAssertion, { kind: 'captureFlow' }>;
type IpfixAssertion = Extract<LabAssertion, { kind: 'captureIpfix' }>;
type IpfixTransportAssertion = Extract<LabAssertion, { kind: 'captureIpfixTransport' }>;
type CaptureLocation = Assertion['at'] | StreamAssertion['at'] | FlowAssertion['at'] | IpfixAssertion['at'] | IpfixTransportAssertion['at'];
const duration = (ms: number) => Number.isFinite(ms) && ms >= 0 && ms <= LAB_CAPTURE_MAX_MS;

function capturePoint(sim: Simulation, at: CaptureLocation): CaptureSpec | Check {
  if ('device' in at) {
    const dev = deviceNamed(sim, at.device);
    if (dev === undefined) return noDevice(at.device);
    if (at.port !== undefined) {
      const port = portNamed(dev, at.port);
      return port === undefined ? noPort(at.device, at.port) : { ports: [{ device: dev.id, port: port.id }] };
    }
    if (dev.ports.size === 0) return fail(`${at.device} has no capture interfaces.`);
    return { ports: [...dev.ports.keys()].map((port) => ({ device: dev.id, port })) };
  }
  const [aName, bName] = at.link;
  const from = deviceNamed(sim, aName), to = deviceNamed(sim, bName);
  if (from === undefined) return noDevice(aName);
  if (to === undefined) return noDevice(bName);
  const links = sim.exportTopology().links.filter((link) => (link.a.device === from.id && link.b.device === to.id) || (link.b.device === from.id && link.a.device === to.id));
  if (links.length !== 1) return fail(`${aName} and ${bName} must share exactly one cable; use a device and port to select parallel cables.`);
  return { links: [links[0]!.id] };
}

function endpoints(clone: Simulation, fromName: string, toName: string): { from: DeviceRuntime; to: DeviceRuntime } | Check {
  const from = deviceNamed(clone, fromName), to = deviceNamed(clone, toName);
  if (from === undefined) return noDevice(fromName);
  if (to === undefined) return noDevice(toName);
  if (from.id === to.id) return fail('A packet drive must send between different devices.');
  return { from, to };
}

/** Require the requested traffic to leave its sender, even when an absence assertion could otherwise pass. */
function watchEmission(clone: Simulation, from: string, accepts: (event: Extract<TraceEvent, { kind: 'frameTx' }>) => boolean) {
  let emitted = false;
  const stop = clone.onTrace((event) => { if (event.kind === 'frameTx' && event.from.device === from && accepts(event)) emitted = true; });
  return { stop, didEmit: () => emitted };
}

function drive(clone: Simulation, a: Assertion, session: () => string, maxEvents: number): Check {
  const action = a.drive;
  const run = (ms: number): Check => clone.runFor(ms * MS, { maxEvents }).stopped === 'maxEvents'
    ? fail('The packet drive reached its event limit before its window ended.') : { pass: true };
  if (action === undefined) return run(1_000);
  if ('probe' in action) {
    const pair = endpoints(clone, action.probe.from, action.probe.to);
    if ('pass' in pair) return pair;
    const proto = action.probe.proto ?? 'icmp';
    const target = pingAddressOf(pair.to, 4) ?? (proto === 'icmp' ? pingAddressOf(pair.to, 6) : undefined);
    if (target === undefined) return fail(`${action.probe.to} has no address for this probe.`);
    const watch = watchEmission(clone, pair.from.id, (event) => proto === 'icmp' ? /^(ping#|ping6#)/.test(event.pdu.tag ?? '') : event.pdu.tag === `${proto}-probe`);
    try {
      if (proto === 'icmp') runPing(clone, pair.from.id, target.includes(':') ? 6 : 4, session(), target, false, 2 * SEC);
      else runTransportProbe(clone, pair.from.id, proto, session(), target, action.probe.port!, undefined, 2 * SEC);
      return watch.didEmit() ? { pass: true } : fail(`${action.probe.from} did not transmit the requested ${proto} probe; absence cannot be established.`);
    } finally { watch.stop(); }
  }
  if ('snmp' in action) {
    const pair = endpoints(clone, action.snmp.from, action.snmp.to);
    if ('pass' in pair) return pair;
    if (!pair.from.processes.has('snmp-manager')) return fail(`${action.snmp.from} has no SNMP manager.`);
    const target = pingAddressOf(pair.to, 4);
    if (target === undefined) return fail(`${action.snmp.to} has no IPv4 address for SNMP.`);
    const watch = watchEmission(clone, pair.from.id, (event) => {
      const pdu = clone.pdu(event.pdu.id);
      return pdu?.layers.some((layer) => layer.proto === 'udp' && layer.fields['dstPort'] === 161) === true;
    });
    try {
      clone.hostRequest(pair.from.id, { app: 'snmp', op: 'get', target, version: '2c', community: action.snmp.community, oid: action.snmp.oid });
      const result = run(action.runMs);
      if (!result.pass) return result;
      return watch.didEmit() ? { pass: true } : fail(`${action.snmp.from} did not transmit the requested SNMP GET; absence cannot be established.`);
    } finally { watch.stop(); }
  }
  if ('flows' in action) {
    const started: { device: DeviceRuntime; id: string; stop: () => void; didEmit: () => boolean }[] = [];
    try {
      for (const [index, flow] of action.flows.entries()) {
        const pair = endpoints(clone, flow.from, flow.to);
        if ('pass' in pair) return pair;
        if (!pair.from.processes.has('traffic')) return fail(`${flow.from} cannot generate traffic.`);
        const { from: _from, to: _to, ...rest } = flow;
        const dst = flow.dst || pingAddressOf(pair.to, 4);
        if (dst === undefined) return fail(`${flow.to} has no IPv4 address for its flow.`);
        const id = flow.id ?? `f${index + 1}`;
        const spec: TrafficFlowSpec = { ...rest, id, dst };
        const planned = planTrafficFlow(spec, new Set(started.filter((f) => f.device.id === pair.from.id).map((f) => f.id)));
        if (!planned.ok) return fail(`${flow.from} refused flow ${id}: ${planned.error}`);
        const watch = watchEmission(clone, pair.from.id, (event) => {
          if (event.pdu.tag !== 'traffic') return false;
          const pdu = clone.pdu(event.pdu.id), udp = pdu?.layer('udp');
          return pdu !== undefined && udp !== undefined && decodeTrafficHeader(pdu.bytes, udp.offset + udp.headerLength, udp.offset + udp.length)?.flow === id;
        });
        started.push({ device: pair.from, id, ...watch });
        pair.from.applyActions(SIM_PROCESS_NAME, [{ type: 'request', to: 'traffic', req: { kind: 'traffic.start', flow: spec } }], clone.now);
      }
      const result = run(action.runMs);
      if (!result.pass) return result;
      const missing = started.filter((f) => !f.didEmit()).map((f) => `${f.device.spec.name}/${f.id}`);
      return missing.length === 0 ? { pass: true } : fail(`No wire traffic was emitted for ${missing.join(', ')}; absence cannot be established.`);
    } finally {
      for (const flow of started) {
        flow.stop();
        flow.device.applyActions(SIM_PROCESS_NAME, [{ type: 'request', to: 'traffic', req: { kind: 'traffic.stop', id: flow.id } }], clone.now);
      }
    }
  }
  return run(action.runMs);
}

export function checkPacketSeen(sim: Simulation, host: CloneHost, a: Assertion, maxEvents = LAB_CAPTURE_MAX_EVENTS): Check {
  const filter = parseDisplayFilter(a.filter);
  if (!filter.ok || a.filter.trim() === '') return fail(`Invalid packet filter${filter.ok ? '.' : `: ${filter.error.message}`}`);
  if (!Number.isInteger(a.min ?? 1) || (a.min ?? 1) < 1 || (a.min ?? 1) > LAB_CAPTURE_MAX_RECORDS) return fail('A packet count must be between 1 and 10000.');
  if (a.expect !== undefined && a.expect !== 'seen' && a.expect !== 'absent') return fail('Choose seen or absent for a packet check.');
  if (a.dir !== undefined && !['tx', 'rx', 'both'].includes(a.dir)) return fail('Choose tx, rx or both capture directions.');
  if (!duration(a.settleMs ?? 60_000)) return fail('Packet settling must be between 0 and 300000 ms.');
  if (a.drive !== undefined && 'runMs' in a.drive && (!duration(a.drive.runMs) || a.drive.runMs === 0)) return fail('A packet drive window must be greater than 0 and at most 300000 ms.');
  if (a.drive !== undefined && 'flows' in a.drive && (a.drive.flows.length === 0 || a.drive.flows.length > 64)) return fail('A packet drive needs between 1 and 64 flows.');
  if (a.drive !== undefined && 'probe' in a.drive) {
    const probe = a.drive.probe, proto = probe.proto ?? 'icmp';
    if (!['icmp', 'tcp', 'udp'].includes(proto)) return fail('Choose icmp, tcp or udp for a packet probe.');
    if (proto !== 'icmp' && (!Number.isInteger(probe.port) || probe.port! < 1 || probe.port! > 65535)) return fail('A TCP or UDP packet probe needs a destination port from 1 to 65535.');
    if (proto === 'icmp' && probe.port !== undefined) return fail('An ICMP probe has no destination port.');
  }
  const points = capturePoint(sim, a.at);
  if ('pass' in points) return points;
  const faults = resolveFaults(sim, a.after ?? []);
  if (!faults.ok) return fail(faults.detail);
  return host.run(faults.faults, settleNsOf(a.settleMs), canonicalJson(a), (entry, session) => {
    const clone = entry.clone;
    if (clone === undefined) return fail(entry.error ?? 'This world could not be copied for a packet check.');
    const capture = clone.startCapture({ ...points, maxRecords: LAB_CAPTURE_MAX_RECORDS, ...(a.dir === undefined ? {} : { dir: a.dir }), includeBackground: a.includeBackground === true });
    try {
      const driven = drive(clone, a, session, maxEvents);
      clone.stopCapture(capture);
      if (!driven.pass) return driven;
      const info = clone.captures().find((c) => c.id === capture);
      if (info === undefined || info.dropped > 0) return fail('The packet capture exceeded its retained record limit; shorten the drive window.');
      const result = clone.queryCapture(capture, { filter: a.filter, from: 0, limit: LAB_CAPTURE_MAX_RECORDS });
      if (result.filterError !== undefined) return fail(`Invalid packet filter: ${result.filterError.message}`);
      if (result.next < info.head) return fail('The packet capture could not be read completely.');
      const first = result.rows[0];
      const detail = `${result.rows.length} matching frames${first === undefined ? '.' : `; first frame ${first.index + 1}: ${first.proto} ${first.src} -> ${first.dst}, ${first.info}.`}`;
      const pass = a.expect === 'absent' ? result.rows.length === 0 : result.rows.length >= (a.min ?? 1);
      return { pass, detail: pass ? detail : `${detail} Expected ${a.expect === 'absent' ? 'none' : `at least ${a.min ?? 1}`}.` };
    } finally { clone.stopCapture(capture); clone.removeCapture(capture); }
  }, { isolated: true });
}

/** Reconstruct an actual simulated browser exchange at a bounded capture point (P4/SOC session analysis). */
export function checkCaptureStream(sim: Simulation, host: CloneHost, a: StreamAssertion): Check {
  const runMs = a.runMs ?? 30_000;
  if (!Number.isInteger(runMs) || !duration(runMs) || runMs === 0) return fail('A stream capture window must be between 1 and 300000 ms.');
  if (a.url.trim() === '' || !/^http:\/\//i.test(a.url)) return fail('A stream reconstruction exercise needs an http:// URL.');
  if (a.requestContains.trim() === '' || a.responseContains.trim() === '') return fail('Specify request and response evidence for the reconstructed exchange.');
  if (a.minPayloadBytes !== undefined && (!Number.isInteger(a.minPayloadBytes) || a.minPayloadBytes < 0 || a.minPayloadBytes > LAB_CAPTURE_MAX_RECORDS * 65_535)) return fail('The reconstructed payload bound is invalid.');
  if (a.maxRetransmissions !== undefined && (!Number.isInteger(a.maxRetransmissions) || a.maxRetransmissions < 0 || a.maxRetransmissions > LAB_CAPTURE_MAX_RECORDS)) return fail('The retransmission bound is invalid.');
  const points = capturePoint(sim, a.at);
  if ('pass' in points) return points;
  const from = deviceNamed(sim, a.from);
  if (from === undefined) return noDevice(a.from);
  const faults = resolveFaults(sim, []);
  if (!faults.ok) return fail(faults.detail);
  return host.run(faults.faults, 0, canonicalJson(a), (entry) => {
    const clone = entry.clone;
    if (clone === undefined) return fail(entry.error ?? 'This world could not be copied for a stream capture.');
    const capture = clone.startCapture({ ...points, maxRecords: LAB_CAPTURE_MAX_RECORDS });
    try {
      clone.hostRequest(from.id, { app: 'http.get', url: a.url });
      const run = clone.runFor(runMs * MS, { maxEvents: LAB_CAPTURE_MAX_EVENTS });
      clone.stopCapture(capture);
      if (run.stopped === 'maxEvents') return fail('The simulated HTTP exchange reached its event limit before the capture window ended.');
      const info = clone.captures().find((c) => c.id === capture);
      if (info === undefined || info.dropped > 0) return fail('The stream capture exceeded its retained record limit; shorten the window.');
      const rows = clone.queryCapture(capture, { filter: 'tcp', from: 0, limit: LAB_CAPTURE_MAX_RECORDS });
      if (rows.filterError !== undefined || rows.next < info.head) return fail('The complete TCP capture could not be read.');
      const keys = [...new Set(rows.rows.flatMap((row) => row.stream === undefined ? [] : [row.stream]))];
      const candidates = keys.map((key) => clone.followStream(capture, key));
      const messageText = (stream: FollowStreamResult, kind: 'request' | 'response'): string => (stream.http ?? [])
        .filter((m) => m.kind === kind).map((m) => `${m.startLine}\n${m.headers}\n${m.body}`).join('\n');
      const match = candidates.find((stream) => messageText(stream, 'request').includes(a.requestContains)
        && messageText(stream, 'response').includes(a.responseContains));
      if (match === undefined) return fail(`No captured TCP conversation reconstructed both "${a.requestContains}" and "${a.responseContains}". Check the HTTP service, capture point and requested URL.`);
      const payloadBytes = match.chunks.reduce((sum, chunk) => sum + chunk.bytes, 0);
      if (a.minPayloadBytes !== undefined && payloadBytes < a.minPayloadBytes) return fail(`The reconstructed exchange carries ${payloadBytes} payload bytes; at least ${a.minPayloadBytes} are required.`);
      if (a.maxRetransmissions !== undefined && match.retransmissions > a.maxRetransmissions) return fail(`The stream has ${match.retransmissions} repeated segments; at most ${a.maxRetransmissions} are allowed.`);
      return { pass: true, detail: `Reconstructed ${match.proto.toUpperCase()} ${match.key}: ${match.http?.filter((m) => m.kind === 'request' || m.kind === 'response').map((m) => m.startLine).join(' → ')}; ${payloadBytes} payload bytes, ${match.retransmissions} repeated segments, ${match.gaps.length} internal capture gaps.` };
    } finally {
      clone.stopCapture(capture);
      clone.removeCapture(capture);
    }
  }, { isolated: true });
}

/** Grade directional flow summaries from one real captured exchange; this is not an IPFIX export check. */
export function checkCaptureFlow(sim: Simulation, host: CloneHost, a: FlowAssertion): Check {
  const runMs = a.runMs ?? 30_000;
  if (!Number.isInteger(runMs) || !duration(runMs) || runMs === 0) return fail('A flow capture window must be between 1 and 300000 ms.');
  if (a.url.trim() === '' || !/^http:\/\//i.test(a.url)) return fail('A flow baseline needs an http:// URL.');
  const points = capturePoint(sim, a.at);
  if ('pass' in points) return points;
  const from = deviceNamed(sim, a.from);
  if (from === undefined) return noDevice(a.from);
  if (a.at.device !== a.from) return fail('The capture point must be the HTTP client named by from.');
  let target: string;
  let port: number;
  try {
    const url = new URL(a.url);
    target = url.hostname;
    port = url.port === '' ? 80 : Number(url.port);
  } catch {
    return fail('The HTTP flow URL is malformed.');
  }
  if (!Number.isInteger(port) || port < 1 || port > 65_535) return fail('The HTTP flow URL has an invalid destination port.');
  const faults = resolveFaults(sim, []);
  if (!faults.ok) return fail(faults.detail);
  return host.run(faults.faults, 0, canonicalJson(a), (entry) => {
    const clone = entry.clone;
    if (clone === undefined) return fail(entry.error ?? 'This world could not be copied for a flow capture.');
    const client = deviceNamed(clone, a.from);
    if (client === undefined) return noDevice(a.from);
    const source = pingAddressOf(client, 4);
    if (source === undefined) return fail(`${a.from} has no IPv4 address for the HTTP flow.`);
    const capture = clone.startCapture({ ...points, maxRecords: LAB_CAPTURE_MAX_RECORDS });
    try {
      clone.hostRequest(client.id, { app: 'http.get', url: a.url });
      const run = clone.runFor(runMs * MS, { maxEvents: LAB_CAPTURE_MAX_EVENTS });
      clone.stopCapture(capture);
      if (run.stopped === 'maxEvents') return fail('The simulated HTTP exchange reached its event limit before the flow window ended.');
      const info = clone.captures().find((c) => c.id === capture);
      if (info === undefined || info.dropped > 0) return fail('The flow capture exceeded its retained record limit; shorten the window.');
      const stats = clone.captureStats(capture, 'tcp');
      if (stats.flowsTruncated) return fail('The directional flow summary reached its unique-flow bound.');
      const outbound = stats.flows.filter((flow) => flow.proto === 'tcp' && flow.src === source && flow.dst === target && flow.dstPort === port);
      const paired = outbound.flatMap((request) => {
        const response = stats.flows.find((flow) => flow.proto === 'tcp' && flow.src === target && flow.dst === source
          && flow.srcPort === port && flow.dstPort === request.srcPort);
        return response === undefined ? [] : [{ request, response }];
      });
      const minPackets = a.minPackets ?? 4;
      const minBytes = a.minBytes ?? 240;
      const valid = paired.filter(({ request, response }) => {
        const totalPackets = request.packets + response.packets;
        const totalBytes = request.bytes + response.bytes;
        const ordered = request.firstNs <= request.lastNs && response.firstNs <= response.lastNs;
        return totalPackets >= minPackets && totalBytes >= minBytes && request.packets > 0 && response.packets > 0 && ordered;
      });
      const selected = valid[0];
      if (selected === undefined) return fail(`No bidirectional TCP flow for ${source} and ${target}:${port} met ${minPackets} packets and ${minBytes} captured bytes. Verify the service and capture point.`);
      const directional = stats.flows.length;
      if (a.maxDirectionalFlows !== undefined && directional > a.maxDirectionalFlows) return fail(`The capture produced ${directional} directional TCP flows; at most ${a.maxDirectionalFlows} are allowed.`);
      const bytes = selected.request.bytes + selected.response.bytes;
      const packets = selected.request.packets + selected.response.packets;
      const durationNs = Math.max(selected.request.lastNs, selected.response.lastNs) - Math.min(selected.request.firstNs, selected.response.firstNs);
      return { pass: true, detail: `Captured ${packets} TCP frames and ${bytes} frame bytes across both directions in ${durationNs} ns; the summary retained addresses, ports, counters and times without payload.` };
    } finally {
      clone.stopCapture(capture);
      clone.removeCapture(capture);
    }
  }, { isolated: true });
}

/** Grade the template/data path for flow records from one bounded simulated HTTP capture. */
export function checkCaptureIpfix(sim: Simulation, host: CloneHost, a: IpfixAssertion): Check {
  const runMs = a.runMs ?? 30_000;
  const minRecords = a.minRecords ?? 2;
  const maxRecords = a.maxRecords ?? 1_024;
  if (!Number.isInteger(runMs) || !duration(runMs) || runMs === 0) return fail('An IPFIX capture window must be between 1 and 300000 ms.');
  if (!Number.isInteger(a.observationDomainId) || a.observationDomainId < 0 || a.observationDomainId > 0xffff_ffff) return fail('The IPFIX observation domain ID is invalid.');
  if (!Number.isInteger(minRecords) || minRecords < 2 || minRecords > 1_024 || !Number.isInteger(maxRecords) || maxRecords < minRecords || maxRecords > 1_024) return fail('The IPFIX record limits are invalid.');
  if (a.url.trim() === '' || !/^http:\/\//i.test(a.url)) return fail('An IPFIX flow exercise needs an http:// URL.');
  if (a.responseContains.trim() === '') return fail('An IPFIX flow exercise must identify its authorized HTTP response fixture.');
  const points = capturePoint(sim, a.at);
  if ('pass' in points) return points;
  const from = deviceNamed(sim, a.from);
  if (from === undefined) return noDevice(a.from);
  if (a.at.device !== a.from) return fail('The IPFIX capture point must be the HTTP client named by from.');
  let target: string;
  let port: number;
  try {
    const url = new URL(a.url);
    target = url.hostname;
    port = url.port === '' ? 80 : Number(url.port);
  } catch {
    return fail('The IPFIX URL is malformed.');
  }
  if (!Number.isInteger(port) || port < 1 || port > 65_535) return fail('The IPFIX URL has an invalid destination port.');
  const faults = resolveFaults(sim, []);
  if (!faults.ok) return fail(faults.detail);
  return host.run(faults.faults, 0, canonicalJson(a), (entry) => {
    const clone = entry.clone;
    if (clone === undefined) return fail(entry.error ?? 'This world could not be copied for an IPFIX capture.');
    const client = deviceNamed(clone, a.from);
    if (client === undefined) return noDevice(a.from);
    const source = pingAddressOf(client, 4);
    if (source === undefined) return fail(`${a.from} has no IPv4 address for the IPFIX flow.`);
    const capture = clone.startCapture({ ...points, maxRecords: LAB_CAPTURE_MAX_RECORDS });
    try {
      clone.hostRequest(client.id, { app: 'http.get', url: a.url });
      const run = clone.runFor(runMs * MS, { maxEvents: LAB_CAPTURE_MAX_EVENTS });
      clone.stopCapture(capture);
      if (run.stopped === 'maxEvents') return fail('The simulated HTTP exchange reached its event limit before the IPFIX capture window ended.');
      const info = clone.captures().find((current) => current.id === capture);
      if (info === undefined || info.dropped > 0) return fail('The IPFIX capture exceeded its retained record bound.');
      const rows = clone.queryCapture(capture, { filter: 'tcp', from: 0, limit: LAB_CAPTURE_MAX_RECORDS });
      if (rows.filterError !== undefined || rows.next < info.head) return fail('The IPFIX source TCP capture could not be read completely.');
      const streams = [...new Set(rows.rows.flatMap((row) => row.stream === undefined ? [] : [row.stream]))]
        .map((key) => clone.followStream(capture, key));
      const fixtureResponse = streams.some((stream) => (stream.http ?? []).some((message) =>
        message.kind === 'response' && /^HTTP\/\d(?:\.\d)? 200\b/.test(message.startLine) && message.body.includes(a.responseContains)));
      if (!fixtureResponse) return fail('No successful captured HTTP response contained the authorized fixture "' + a.responseContains + '".');
      const stats = clone.captureStats(capture, 'tcp');
      if (stats.flowsTruncated) return fail('The IPFIX source summary reached its unique-flow limit.');
      const exported = buildIpfixExport(stats.flows, {
        exportTimeSeconds: 0,
        observationDomainId: a.observationDomainId,
        sequenceNumber: 0,
        maxRecords,
      });
      if (exported.omittedFlows > 0) return fail(`${exported.omittedFlows} flow rows did not have complete supported IP tuple and counter fields.`);
      const collector = new IpfixCollector({ templateTtlSeconds: 600, maxRecords, maxTemplates: 16 });
      const messages = exported.messages.map((message, index) => collector.receive(message.bytes, index));
      if (messages.some((message) => message.observationDomainId !== a.observationDomainId)) return fail('The collector decoded a different observation domain.');
      if (collector.records.length < minRecords) return fail(`The collector retained ${collector.records.length} flow records; at least ${minRecords} are required.`);
      const request = collector.records.find((record) => record.source === source && record.destination === target && record.destinationPort === port && record.protocol === 6);
      const response = collector.records.find((record) => record.source === target && record.destination === source && record.sourcePort === port && record.protocol === 6);
      if (request === undefined || response === undefined) return fail('The decoded IPFIX records do not contain both directions of the simulated TCP exchange.');
      if (request.packets < 1 || response.packets < 1 || request.ipOctets < request.packets * 20 || response.ipOctets < response.packets * 20) return fail('The decoded flow counters are incomplete or smaller than the captured IP headers.');
      if (exported.templateIds.length !== 1 || exported.templateIds[0] !== 256 || messages.filter((message) => message.templateIds.includes(256)).length !== 1) return fail('The IPv4 TCP template was not learned before its Data Set.');
      if (collector.droppedRecords > 0) return fail('Collector retention discarded flow records.');
      return {
        pass: true,
        detail: `Encoded ${exported.exportedRecords} IPv4 flow records in ${messages.length} IPFIX v10 messages for observation domain ${a.observationDomainId}. The collector learned template 256 before the Data Set, decoded both TCP directions, and retained ${collector.records.length} records with packet and IP-octet counters. This lab uses an offline in-browser collector; it does not configure a router exporter or transmit UDP.`,
      };
    } finally {
      clone.stopCapture(capture);
      clone.removeCapture(capture);
    }
  }, { isolated: true });
}

function stateObject(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function stateRows(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.map(stateObject).filter((row): row is Record<string, unknown> => row !== undefined) : [];
}

function ipfixProcessState(sim: Simulation, name: string): Record<string, unknown> | undefined {
  const dev = deviceNamed(sim, name);
  if (dev === undefined) return undefined;
  return dev.processes.get('ipfix')?.stateSnapshot().state;
}

/** Grade actual ingress sampling, IPFIX v10 UDP export, and remote collector decoding from a real HTTP exchange. */
export function checkCaptureIpfixTransport(sim: Simulation, host: CloneHost, a: IpfixTransportAssertion): Check {
  const runMs = a.runMs ?? 30_000;
  const minRecords = a.minRecords ?? 2;
  if (!Number.isInteger(runMs) || !duration(runMs) || runMs === 0) return fail('An IPFIX transport window must be between 1 and 300000 ms.');
  if (!Number.isInteger(minRecords) || minRecords < 2 || minRecords > 1_024) return fail('The minimum IPFIX transport record count must be from 2 through 1024.');
  if (!Number.isInteger(a.observationDomainId) || a.observationDomainId < 0 || a.observationDomainId > 0xffff_ffff) return fail('The IPFIX observation domain ID is invalid.');
  if (!Number.isInteger(a.sampleInterval) || a.sampleInterval < 2 || a.sampleInterval > 65_535) return fail('The required deterministic sample interval must be from 2 through 65535.');
  if (!Number.isInteger(a.collectorPort) || a.collectorPort < 1 || a.collectorPort > 65_535) return fail('The IPFIX collector UDP port is invalid.');
  if (!/^http:\/\//i.test(a.url) || a.responseContains.trim() === '') return fail('The transport exercise needs an http:// URL and an authorized response fixture.');
  const points = capturePoint(sim, a.at);
  if ('pass' in points) return points;
  const client = deviceNamed(sim, a.from);
  if (client === undefined) return noDevice(a.from);
  const exporter = deviceNamed(sim, a.exporterDevice);
  if (exporter === undefined) return noDevice(a.exporterDevice);
  const collector = deviceNamed(sim, a.collectorDevice);
  if (collector === undefined) return noDevice(a.collectorDevice);
  if (exporter.id === collector.id) return fail('The exporter and remote collector must be separate devices.');
  if (a.at.device !== a.from) return fail('The source capture point must be the HTTP client named by from.');
  let target: string;
  let port: number;
  try {
    const url = new URL(a.url);
    target = url.hostname;
    port = url.port === '' ? 80 : Number(url.port);
  } catch {
    return fail('The HTTP URL is malformed.');
  }
  if (!Number.isInteger(port) || port < 1 || port > 65_535) return fail('The HTTP URL has an invalid destination port.');
  const faults = resolveFaults(sim, []);
  if (!faults.ok) return fail(faults.detail);
  return host.run(faults.faults, 0, canonicalJson(a), (entry) => {
    const clone = entry.clone;
    if (clone === undefined) return fail(entry.error ?? 'This world could not be copied for the IPFIX transport check.');
    const clientClone = deviceNamed(clone, a.from);
    if (clientClone === undefined) return noDevice(a.from);
    const source = pingAddressOf(clientClone, 4);
    if (source === undefined) return fail(`${a.from} has no IPv4 address for the HTTP request.`);
    const capture = clone.startCapture({ ...points, maxRecords: LAB_CAPTURE_MAX_RECORDS });
    try {
      clone.hostRequest(clientClone.id, { app: 'http.get', url: a.url });
      const run = clone.runFor(runMs * MS, { maxEvents: LAB_CAPTURE_MAX_EVENTS });
      clone.stopCapture(capture);
      if (run.stopped === 'maxEvents') return fail('The HTTP and IPFIX exchange reached its event limit before the capture window ended.');
      const info = clone.captures().find((current) => current.id === capture);
      if (info === undefined || info.dropped > 0) return fail('The IPFIX transport check exceeded its bounded packet-capture limit.');
      const rows = clone.queryCapture(capture, { filter: 'tcp', from: 0, limit: LAB_CAPTURE_MAX_RECORDS });
      if (rows.filterError !== undefined || rows.next < info.head) return fail('The HTTP capture could not be read completely.');
      const streams = [...new Set(rows.rows.flatMap((row) => row.stream === undefined ? [] : [row.stream]))]
        .map((key) => clone.followStream(capture, key));
      const fixtureResponse = streams.some((stream) => (stream.http ?? []).some((message) =>
        message.kind === 'response' && /^HTTP\/\d(?:\.\d)? 200\b/.test(message.startLine) && message.body.includes(a.responseContains)));
      if (!fixtureResponse) return fail(`No successful captured HTTP response contained the authorized fixture "${a.responseContains}".`);

      const exporterState = ipfixProcessState(clone, a.exporterDevice);
      if (exporterState === undefined) return fail(`${a.exporterDevice} is not running the P4 IPFIX exporter process.`);
      const collectorState = ipfixProcessState(clone, a.collectorDevice);
      if (collectorState === undefined) return fail(`${a.collectorDevice} is not running the P4 IPFIX collector process.`);
      const exporters = stateRows(exporterState['exporters']);
      const monitors = stateRows(exporterState['monitors']);
      const attachments = stateRows(exporterState['interfaceMonitors']);
      const expectedExporter = exporters.find((row) => row['name'] === a.exporterName);
      if (expectedExporter === undefined || expectedExporter['destination'] !== a.collectorAddress
        || expectedExporter['port'] !== a.collectorPort || expectedExporter['observationDomainId'] !== a.observationDomainId) {
        return fail(`${a.exporterDevice} has no exporter named ${a.exporterName} with the expected destination, UDP port, and observation domain.`);
      }
      const expectedMonitor = monitors.find((row) => row['exporter'] === expectedExporter['name'] && row['sampleOneIn'] === a.sampleInterval);
      if (expectedMonitor === undefined || !attachments.some((row) => row['monitor'] === expectedMonitor['name'])) {
        return fail(`${a.exporterDevice} has no ingress monitor using deterministic 1-in-${a.sampleInterval} sampling.`);
      }
      const exportedRecords = Number(exporterState['exportedRecords'] ?? 0);
      if (Number(exporterState['sendErrors'] ?? 0) > 0) return fail(`${a.exporterDevice} reported an IPFIX UDP send error.`);
      if (Number(exporterState['cacheDrops'] ?? 0) > 0) return fail(`${a.exporterDevice} dropped flows at its bounded active-flow cache.`);
      if (exportedRecords < minRecords) return fail(`${a.exporterDevice} exported ${exportedRecords} sampled flow records; at least ${minRecords} are required.`);
      if (Number(collectorState['collectorPort']) !== a.collectorPort) return fail(`${a.collectorDevice} is not listening for IPFIX on UDP/${a.collectorPort}.`);
      if (Number(collectorState['collectedMessages'] ?? 0) < 2) return fail('The remote collector did not receive both IPFIX template and data messages over simulated UDP.');
      const records = stateRows(collectorState['records']);
      const templates = stateRows(collectorState['templates']);
      if (records.length < minRecords || Number(collectorState['collectedRecords'] ?? 0) < minRecords) {
        return fail(`The remote collector retained ${records.length} decoded records. At least ${minRecords} are required.`);
      }
      // Verified time adds two fields to the sampled IPv4 template. Match both directions of one conversation.
      const exchange = records.filter(row => row['observationDomainId'] === a.observationDomainId &&
        row['protocol'] === 6 && (row['templateId'] === 260 || row['templateId'] === 268));
      const request = exchange.find(row => row['source'] === source && row['destination'] === target && row['destinationPort'] === port);
      const response = exchange.find(row => row['source'] === target && row['destination'] === source && row['sourcePort'] === port &&
        row['destinationPort'] === request?.['sourcePort'] && row['exporterAddress'] === request?.['exporterAddress']);
      if (!request || !response) return fail('The remote collector did not decode both directions of the captured TCP exchange.');
      for (const row of [request,response]) {
        const template = templates.find(t => t['observationDomainId'] === a.observationDomainId && t['templateId'] === row['templateId']);
        const fields = stateRows(template?.['fields']).map(f => f['name']);
        if (!fields.includes('samplingInterval')) return fail('The sampled IPv4 template must include samplingInterval.');
        if (row['templateId'] === 268 && (!fields.includes('flowStartMilliseconds') || !fields.includes('flowEndMilliseconds') ||
            !Number.isSafeInteger(row['flowStartMilliseconds']) || !Number.isSafeInteger(row['flowEndMilliseconds']) ||
            Number(row['flowEndMilliseconds']) < Number(row['flowStartMilliseconds']))) return fail('Invalid flow timestamps on the collector.');
      }
      if (request['samplingInterval'] !== a.sampleInterval || response['samplingInterval'] !== a.sampleInterval) {
        return fail(`The decoded forward and reverse records must both carry samplingInterval ${a.sampleInterval}.`);
      }
      if (Number(collectorState['malformedMessages'] ?? 0) > 0 || Number(collectorState['retentionDrops'] ?? 0) > 0) {
        return fail('The remote collector rejected a message or dropped a record at its retention bound.');
      }
      return {
        pass: true,
        detail: `Captured the authorized HTTP response, exported ${exportedRecords} sampled flow records over simulated UDP from ${a.exporterDevice}, and decoded ${records.length} at ${a.collectorDevice}. The collector learned IPv4/TCP template ${request['templateId']} with samplingInterval ${a.sampleInterval}, observation domain ${a.observationDomainId}, and both exchange directions. No payload was exported.`,
      };
    } finally {
      clone.stopCapture(capture);
      clone.removeCapture(capture);
    }
  }, { isolated: true });
}
