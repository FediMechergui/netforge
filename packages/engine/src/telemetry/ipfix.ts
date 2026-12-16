import { bytesToIpv6, ipv6ToBytes } from '../core/addr6.js';
import { parseIpv4 } from '../contracts/addr.js';
import type { CaptureFlowRecord } from '../contracts/capture.js';

export const IPFIX_VERSION = 10;
export const IPFIX_TEMPLATE_SET_ID = 2;
export const IPFIX_MAX_MESSAGE_BYTES = 65_535;
export const IPFIX_MAX_INPUT_FLOWS = 10_000;
export const IPFIX_MAX_EXPORT_RECORDS = 1_024;
export const IPFIX_MAX_COLLECTOR_RECORDS = 10_000;
export const IPFIX_MAX_TEMPLATES = 128;
export const IPFIX_DEFAULT_TEMPLATE_TTL_SECONDS = 600;

export interface IpfixField {
  id: number;
  name: string;
  length: number;
}

export interface IpfixMessage {
  kind: 'template' | 'data';
  templateId: number;
  records: number;
  bytes: Uint8Array;
}

export interface IpfixExport {
  messages: IpfixMessage[];
  exportedRecords: number;
  omittedFlows: number;
  templateIds: number[];
  observationDomainId: number;
  firstSequenceNumber: number;
  nextSequenceNumber: number;
}

export interface IpfixExportOptions {
  exportTimeSeconds: number;
  observationDomainId: number;
  sequenceNumber?: number;
  maxRecords?: number;
}

export interface IpfixCollectedFlow {
  flowStartMilliseconds?: number;
  flowEndMilliseconds?: number;
  exportTimeSeconds?: number;
  exporterAddress?: string;
  /** UTC rendering of the sender's first packet time for comparison with a syslog stamp. */
  startStamp?: string;
  observationDomainId: number;
  templateId: number;
  source: string;
  destination: string;
  protocol: number;
  sourcePort?: number;
  destinationPort?: number;
  packets: number;
  ipOctets: number;
  samplingInterval?: number;
}

export interface IpfixCollectorResult {
  observationDomainId: number;
  exportTimeSeconds: number;
  sequenceNumber: number;
  templateIds: number[];
  dataRecords: number;
  sequenceGap?: { expected: number; received: number };
}

export interface IpfixLearnedTemplate {
  observationDomainId: number;
  templateId: number;
  expiresAt: number;
  fields: IpfixField[];
}

interface TemplateField extends IpfixField {}
interface CachedTemplate {
  templateId: number;
  fields: TemplateField[];
  expiresAt: number;
  installedAt: number;
}

const IANA_FIELDS = Object.freeze({
  octetDeltaCount: { id: 1, name: 'octetDeltaCount' },
  packetDeltaCount: { id: 2, name: 'packetDeltaCount' },
  protocolIdentifier: { id: 4, name: 'protocolIdentifier' },
  sourceTransportPort: { id: 7, name: 'sourceTransportPort' },
  sourceIPv4Address: { id: 8, name: 'sourceIPv4Address' },
  destinationTransportPort: { id: 11, name: 'destinationTransportPort' },
  destinationIPv4Address: { id: 12, name: 'destinationIPv4Address' },
  sourceIPv6Address: { id: 27, name: 'sourceIPv6Address' },
  destinationIPv6Address: { id: 28, name: 'destinationIPv6Address' },
  samplingInterval: { id: 34, name: 'samplingInterval' },
  flowStartMilliseconds: { id: 152, name: 'flowStartMilliseconds' },
  flowEndMilliseconds: { id: 153, name: 'flowEndMilliseconds' },
});

function boundedInteger(value: number, min: number, max: number, name: string): number {
  if (!Number.isInteger(value) || value < min || value > max) throw new RangeError(`${name} must be an integer from ${min} through ${max}.`);
  return value;
}

function encodeUnsigned(value: number, width: number): Uint8Array {
  if (!Number.isSafeInteger(value) || value < 0 || width < 1 || width > 8 || value >= 2 ** Math.min(width * 8, 53)) {
    throw new RangeError('An IPFIX unsigned value is outside the supported safe-integer range.');
  }
  const bytes = new Uint8Array(width);
  let remaining = BigInt(value);
  for (let i = width - 1; i >= 0; i--) {
    bytes[i] = Number(remaining & 0xffn);
    remaining >>= 8n;
  }
  return bytes;
}

function readUnsigned(view: DataView, offset: number, width: number): number {
  if (width < 1 || width > 8 || offset < 0 || offset + width > view.byteLength) throw new Error('An IPFIX field is truncated or has an unsupported integer width.');
  let value = 0n;
  for (let i = 0; i < width; i++) value = (value << 8n) | BigInt(view.getUint8(offset + i));
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('The IPFIX counter exceeds the safe display range.');
  return Number(value);
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const size = parts.reduce((sum, part) => sum + part.byteLength, 0);
  const out = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) { out.set(part, offset); offset += part.byteLength; }
  return out;
}

function u16(value: number): Uint8Array { return encodeUnsigned(value, 2); }
function u32(value: number): Uint8Array { return encodeUnsigned(value, 4); }

function makeMessage(sets: readonly Uint8Array[], options: Pick<IpfixExportOptions, 'exportTimeSeconds' | 'observationDomainId'> & { sequenceNumber: number }): Uint8Array {
  const length = 16 + sets.reduce((sum, set) => sum + set.byteLength, 0);
  boundedInteger(length, 16, IPFIX_MAX_MESSAGE_BYTES, 'IPFIX message length');
  const header = concat([
    u16(IPFIX_VERSION), u16(length), u32(options.exportTimeSeconds),
    u32(options.sequenceNumber), u32(options.observationDomainId),
  ]);
  return concat([header, ...sets]);
}

function makeSet(setId: number, records: readonly Uint8Array[]): Uint8Array {
  const payload = concat(records);
  const length = payload.byteLength + 4;
  boundedInteger(length, 4, IPFIX_MAX_MESSAGE_BYTES, 'IPFIX Set length');
  return concat([u16(setId), u16(length), payload]);
}

function ipAddress(address: string): { family: 4 | 6; bytes: Uint8Array } | undefined {
  const v4 = parseIpv4(address);
  if (v4 !== null) return { family: 4, bytes: Uint8Array.of((v4 >>> 24) & 0xff, (v4 >>> 16) & 0xff, (v4 >>> 8) & 0xff, v4 & 0xff) };
  try { return { family: 6, bytes: ipv6ToBytes(address) }; } catch { return undefined; }
}

function fieldsFor(family: 4 | 6, ports: boolean, sampled: boolean, timed: boolean): TemplateField[] {
  const addressFields = family === 4
    ? [IANA_FIELDS.sourceIPv4Address, IANA_FIELDS.destinationIPv4Address]
    : [IANA_FIELDS.sourceIPv6Address, IANA_FIELDS.destinationIPv6Address];
  return [
    { ...addressFields[0]!, length: family === 4 ? 4 : 16 },
    { ...addressFields[1]!, length: family === 4 ? 4 : 16 },
    { ...IANA_FIELDS.protocolIdentifier, length: 1 },
    ...(ports ? [
      { ...IANA_FIELDS.sourceTransportPort, length: 2 },
      { ...IANA_FIELDS.destinationTransportPort, length: 2 },
    ] : []),
    ...(sampled ? [{ ...IANA_FIELDS.samplingInterval, length: 4 }] : []),
    { ...IANA_FIELDS.packetDeltaCount, length: 8 },
    { ...IANA_FIELDS.octetDeltaCount, length: 8 },
    ...(timed ? [{ ...IANA_FIELDS.flowStartMilliseconds, length: 8 }, { ...IANA_FIELDS.flowEndMilliseconds, length: 8 }] : []),
  ];
}

function templateIdFor(family: 4 | 6, ports: boolean, sampled: boolean): number {
  if (sampled) return family === 4 ? (ports ? 260 : 262) : (ports ? 261 : 263);
  return family === 4 ? (ports ? 256 : 258) : (ports ? 257 : 259);
}

function templateSet(templateId: number, fields: readonly TemplateField[]): Uint8Array {
  const record = concat([
    u16(templateId), u16(fields.length),
    ...fields.flatMap((field) => [u16(field.id), u16(field.length)]),
  ]);
  return makeSet(IPFIX_TEMPLATE_SET_ID, [record]);
}

interface EncodableFlow {
  times?: readonly [number, number];
  templateId: number;
  fields: TemplateField[];
  sourceAddress: Uint8Array;
  destinationAddress: Uint8Array;
  protocol: number;
  sourcePort?: number;
  destinationPort?: number;
  packets: number;
  octets: number;
  samplingInterval?: number;
}

function normalizeFlow(flow: CaptureFlowRecord): EncodableFlow | undefined {
  const source = ipAddress(flow.src), destination = ipAddress(flow.dst);
  if (source === undefined || destination === undefined || source.family !== destination.family) return undefined;
  const protocol = flow.ipProtocol;
  if (!Number.isInteger(protocol) || protocol! < 0 || protocol! > 255) return undefined;
  if (!Number.isSafeInteger(flow.packets) || flow.packets < 1 || !Number.isSafeInteger(flow.ipBytes) || flow.ipBytes! < 1) return undefined;
  const ports = protocol === 6 || protocol === 17;
  if (ports && (!Number.isInteger(flow.srcPort) || flow.srcPort! < 0 || flow.srcPort! > 65_535 || !Number.isInteger(flow.dstPort) || flow.dstPort! < 0 || flow.dstPort! > 65_535)) return undefined;
  const sampled = flow.samplingInterval !== undefined;
  if (sampled && (!Number.isInteger(flow.samplingInterval) || flow.samplingInterval! < 2 || flow.samplingInterval! > 0xffff_ffff)) return undefined;
  const start = flow.flowStartMilliseconds, end = flow.flowEndMilliseconds;
  const timed = start !== undefined || end !== undefined;
  if (timed && (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start! < 0 || end! < start!)) return undefined;
  return {
    templateId: templateIdFor(source.family, ports, sampled) + (timed ? 8 : 0), fields: fieldsFor(source.family, ports, sampled, timed),
    ...(timed ? { times: [start!, end!] as const } : {}),
    sourceAddress: source.bytes, destinationAddress: destination.bytes,
    protocol: protocol!, ...(ports ? { sourcePort: flow.srcPort!, destinationPort: flow.dstPort! } : {}),
    packets: flow.packets, octets: flow.ipBytes!, ...(sampled ? { samplingInterval: flow.samplingInterval } : {}),
  };
}

function dataRecord(flow: EncodableFlow): Uint8Array {
  return concat([
    flow.sourceAddress, flow.destinationAddress, Uint8Array.of(flow.protocol),
    ...(flow.sourcePort === undefined ? [] : [u16(flow.sourcePort), u16(flow.destinationPort!)]),
    ...(flow.samplingInterval === undefined ? [] : [u32(flow.samplingInterval)]),
    encodeUnsigned(flow.packets, 8), encodeUnsigned(flow.octets, 8),
    ...(flow.times ? flow.times.map(ms => encodeUnsigned(ms, 8)) : []),
  ]);
}

/** Build IPv4/IPv6 IPFIX v10 template and data messages from bounded capture-derived flow counters. */
export function buildIpfixExport(flows: readonly CaptureFlowRecord[], options: IpfixExportOptions): IpfixExport {
  if (flows.length > IPFIX_MAX_INPUT_FLOWS) throw new RangeError(`An IPFIX export accepts at most ${IPFIX_MAX_INPUT_FLOWS} input flows.`);
  boundedInteger(options.exportTimeSeconds, 0, 0xffff_ffff, 'IPFIX export time');
  boundedInteger(options.observationDomainId, 0, 0xffff_ffff, 'IPFIX observation domain');
  const firstSequenceNumber = boundedInteger(options.sequenceNumber ?? 0, 0, 0xffff_ffff, 'IPFIX sequence number');
  const maxRecords = boundedInteger(options.maxRecords ?? IPFIX_MAX_EXPORT_RECORDS, 1, IPFIX_MAX_EXPORT_RECORDS, 'IPFIX export record limit');
  const normalized = flows.map(normalizeFlow).filter((flow): flow is EncodableFlow => flow !== undefined);
  const selected = normalized.slice(0, maxRecords);
  const byTemplate = new Map<number, EncodableFlow[]>();
  for (const flow of selected) {
    const group = byTemplate.get(flow.templateId);
    if (group === undefined) byTemplate.set(flow.templateId, [flow]);
    else group.push(flow);
  }
  const templateIds = [...byTemplate.keys()].sort((a, b) => a - b);
  const messages: IpfixMessage[] = [];
  for (const templateId of templateIds) {
    const fields = byTemplate.get(templateId)![0]!.fields;
    const bytes = makeMessage([templateSet(templateId, fields)], { ...options, observationDomainId: options.observationDomainId, sequenceNumber: firstSequenceNumber });
    messages.push({ kind: 'template', templateId, records: 0, bytes });
  }
  let nextSequenceNumber = firstSequenceNumber;
  for (const templateId of templateIds) {
    const group = byTemplate.get(templateId)!;
    const records = group.map(dataRecord);
    const bytes = makeMessage([makeSet(templateId, records)], {
      exportTimeSeconds: options.exportTimeSeconds,
      observationDomainId: options.observationDomainId,
      sequenceNumber: nextSequenceNumber,
    });
    messages.push({ kind: 'data', templateId, records: records.length, bytes });
    nextSequenceNumber = (nextSequenceNumber + records.length) >>> 0;
  }
  return {
    messages,
    exportedRecords: selected.length,
    omittedFlows: flows.length - selected.length,
    templateIds,
    observationDomainId: options.observationDomainId,
    firstSequenceNumber,
    nextSequenceNumber,
  };
}

function ipv4Text(view: DataView, offset: number): string {
  return `${view.getUint8(offset)}.${view.getUint8(offset + 1)}.${view.getUint8(offset + 2)}.${view.getUint8(offset + 3)}`;
}

function ipv6Text(view: DataView, offset: number): string {
  return bytesToIpv6(new Uint8Array(view.buffer, view.byteOffset + offset, 16));
}

function decodeTemplateSet(view: DataView, start: number, end: number): { templateId: number; fields: TemplateField[] }[] {
  const result: { templateId: number; fields: TemplateField[] }[] = [];
  let offset = start;
  while (offset < end) {
    const remaining = end - offset;
    if (remaining <= 3) {
      for (let i = offset; i < end; i++) if (view.getUint8(i) !== 0) throw new Error('IPFIX Template Set has non-zero padding.');
      break;
    }
    const templateId = view.getUint16(offset, false), count = view.getUint16(offset + 2, false);
    offset += 4;
    if (templateId < 256 || count < 1 || count > 64 || offset + count * 4 > end) throw new Error('IPFIX Template Record has an invalid ID, field count or length.');
    const fields: TemplateField[] = [];
    const seen = new Set<number>();
    for (let i = 0; i < count; i++) {
      const rawId = view.getUint16(offset, false), length = view.getUint16(offset + 2, false);
      offset += 4;
      if ((rawId & 0x8000) !== 0) throw new Error('Enterprise-specific IPFIX fields are outside this training collector subset.');
      if (length < 1 || length > 32 || seen.has(rawId)) throw new Error('IPFIX Template Field has an invalid length or duplicate information-element ID.');
      seen.add(rawId);
      const known = Object.values(IANA_FIELDS).find((field) => field.id === rawId);
      fields.push({ id: rawId, name: known?.name ?? `informationElement${rawId}`, length });
    }
    result.push({ templateId, fields });
  }
  return result;
}

function decodeDataSet(
  view: DataView,
  start: number,
  end: number,
  template: CachedTemplate,
  observationDomainId: number,
): IpfixCollectedFlow[] {
  const stride = template.fields.reduce((size, field) => size + field.length, 0);
  if (stride < 1) throw new Error('IPFIX Template has an empty record.');
  const byteLength = end - start;
  const count = Math.floor(byteLength / stride), padding = byteLength - count * stride;
  if (count > IPFIX_MAX_INPUT_FLOWS || padding > 3) throw new Error('IPFIX Data Set exceeds its record or padding bound.');
  for (let i = end - padding; i < end; i++) if (padding > 0 && view.getUint8(i) !== 0) throw new Error('IPFIX Data Set has non-zero padding.');
  const records: IpfixCollectedFlow[] = [];
  for (let i = 0; i < count; i++) {
    const values = new Map<number, { offset: number; length: number }>();
    let offset = start + i * stride;
    for (const field of template.fields) { values.set(field.id, { offset, length: field.length }); offset += field.length; }
    const value = (id: number) => values.get(id);
    const src4 = value(IANA_FIELDS.sourceIPv4Address.id), dst4 = value(IANA_FIELDS.destinationIPv4Address.id);
    const src6 = value(IANA_FIELDS.sourceIPv6Address.id), dst6 = value(IANA_FIELDS.destinationIPv6Address.id);
    if ((src4 === undefined) !== (dst4 === undefined) || (src6 === undefined) !== (dst6 === undefined) || (src4 === undefined) === (src6 === undefined)) {
      throw new Error('IPFIX Data Record must contain one matching source/destination address family.');
    }
    const source = src4 !== undefined
      ? (src4.length === 4 ? ipv4Text(view, src4.offset) : undefined)
      : (src6!.length === 16 ? ipv6Text(view, src6!.offset) : undefined);
    const destination = dst4 !== undefined
      ? (dst4.length === 4 ? ipv4Text(view, dst4.offset) : undefined)
      : (dst6!.length === 16 ? ipv6Text(view, dst6!.offset) : undefined);
    const protocol = value(IANA_FIELDS.protocolIdentifier.id);
    const packets = value(IANA_FIELDS.packetDeltaCount.id), octets = value(IANA_FIELDS.octetDeltaCount.id);
    const sourcePort = value(IANA_FIELDS.sourceTransportPort.id), destinationPort = value(IANA_FIELDS.destinationTransportPort.id);
    const samplingInterval = value(IANA_FIELDS.samplingInterval.id);
    if (source === undefined || destination === undefined || protocol?.length !== 1 || packets?.length !== 8 || octets?.length !== 8) {
      throw new Error('IPFIX Data Record is missing a required address, protocol or counter field.');
    }
    if ((sourcePort === undefined) !== (destinationPort === undefined) || (sourcePort !== undefined && (sourcePort.length !== 2 || destinationPort!.length !== 2))) {
      throw new Error('IPFIX transport port fields must appear as a two-field pair.');
    }
    if (samplingInterval !== undefined && samplingInterval.length !== 4) throw new Error('IPFIX samplingInterval must be a four-byte field.');
    const first = value(IANA_FIELDS.flowStartMilliseconds.id), last = value(IANA_FIELDS.flowEndMilliseconds.id);
    if ((first || last) && (first?.length !== 8 || last?.length !== 8))
      throw new Error('IPFIX flow times require a pair of eight-byte fields.');
    const startMs = first && readUnsigned(view, first.offset, 8), endMs = last && readUnsigned(view, last.offset, 8);
    if (startMs !== undefined && endMs !== undefined && endMs < startMs) throw new Error('IPFIX flow end precedes its start.');
    const sampledBy = samplingInterval === undefined ? undefined : readUnsigned(view, samplingInterval.offset, samplingInterval.length);
    if (sampledBy !== undefined && sampledBy < 2) throw new Error('IPFIX samplingInterval must exceed one.');
    records.push({
      observationDomainId,
      templateId: template.templateId,
      source,
      destination,
      protocol: view.getUint8(protocol.offset),
      ...(sourcePort === undefined ? {} : { sourcePort: view.getUint16(sourcePort.offset, false), destinationPort: view.getUint16(destinationPort!.offset, false) }),
      packets: readUnsigned(view, packets.offset, packets.length),
      ipOctets: readUnsigned(view, octets.offset, octets.length),
      ...(sampledBy === undefined ? {} : { samplingInterval: sampledBy }),
      ...(startMs !== undefined && endMs !== undefined ? { flowStartMilliseconds: startMs, flowEndMilliseconds: endMs } : {}),
    });
  }
  return records;
}

/** In-memory collector for the bounded IANA-field subset used by the SEC-07 lesson. */
export class IpfixCollector {
  readonly records: IpfixCollectedFlow[] = [];
  droppedRecords = 0;
  private readonly templates = new Map<string, CachedTemplate>();
  private readonly expectedSequence = new Map<number, number>();
  private readonly ttlSeconds: number;
  private readonly maxRecords: number;
  private readonly maxTemplates: number;

  constructor(options: { templateTtlSeconds?: number; maxRecords?: number; maxTemplates?: number } = {}) {
    this.ttlSeconds = boundedInteger(options.templateTtlSeconds ?? IPFIX_DEFAULT_TEMPLATE_TTL_SECONDS, 1, 86_400, 'IPFIX template TTL');
    this.maxRecords = boundedInteger(options.maxRecords ?? IPFIX_MAX_COLLECTOR_RECORDS, 1, IPFIX_MAX_COLLECTOR_RECORDS, 'IPFIX collector record limit');
    this.maxTemplates = boundedInteger(options.maxTemplates ?? IPFIX_MAX_TEMPLATES, 1, IPFIX_MAX_TEMPLATES, 'IPFIX template-cache limit');
  }

  get learnedTemplates(): IpfixLearnedTemplate[] {
    return [...this.templates.entries()].sort((a, b) => a[1].templateId - b[1].templateId).map(([key, entry]) => ({
      observationDomainId: Number(key.slice(0, key.indexOf(':'))),
      templateId: entry.templateId,
      expiresAt: entry.expiresAt,
      fields: entry.fields.map((field) => ({ ...field })),
    }));
  }

  receive(bytes: Uint8Array, receivedAtSeconds: number): IpfixCollectorResult {
    boundedInteger(receivedAtSeconds, 0, Number.MAX_SAFE_INTEGER, 'IPFIX receive time');
    if (bytes.byteLength < 16 || bytes.byteLength > IPFIX_MAX_MESSAGE_BYTES) throw new Error('IPFIX message length is outside the 16-to-65535-byte bound.');
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (view.getUint16(0, false) !== IPFIX_VERSION) throw new Error('Only IPFIX version 10 messages are supported by this collector.');
    const declaredLength = view.getUint16(2, false);
    if (declaredLength !== bytes.byteLength) throw new Error('IPFIX message header length does not match the received bytes.');
    const exportTimeSeconds = view.getUint32(4, false);
    const sequenceNumber = view.getUint32(8, false);
    const observationDomainId = view.getUint32(12, false);
    for (const [key, template] of this.templates) if (template.expiresAt <= receivedAtSeconds) this.templates.delete(key);

    const templateIds: number[] = [];
    const decoded: IpfixCollectedFlow[] = [];
    let offset = 16;
    while (offset < bytes.byteLength) {
      if (offset + 4 > bytes.byteLength) throw new Error('IPFIX Set header is truncated.');
      const setId = view.getUint16(offset, false), setLength = view.getUint16(offset + 2, false);
      if (setLength < 4 || offset + setLength > bytes.byteLength) throw new Error('IPFIX Set length is invalid or truncated.');
      const start = offset + 4, end = offset + setLength;
      if (setId === IPFIX_TEMPLATE_SET_ID) {
        for (const parsed of decodeTemplateSet(view, start, end)) {
          const key = `${observationDomainId}:${parsed.templateId}`;
          if (!this.templates.has(key) && this.templates.size >= this.maxTemplates) {
            const oldest = [...this.templates.entries()].sort((a, b) => a[1].installedAt - b[1].installedAt)[0];
            if (oldest !== undefined) this.templates.delete(oldest[0]);
          }
          this.templates.set(key, { ...parsed, expiresAt: receivedAtSeconds + this.ttlSeconds, installedAt: receivedAtSeconds });
          templateIds.push(parsed.templateId);
        }
      } else if (setId >= 256) {
        const key = `${observationDomainId}:${setId}`;
        const template = this.templates.get(key);
        if (template === undefined) throw new Error(`IPFIX Data Set ${setId} arrived without a current Template Record.`);
        decoded.push(...decodeDataSet(view, start, end, template, observationDomainId));
      } else {
        throw new Error(`IPFIX Set ID ${setId} is reserved or outside the supported template/data subset.`);
      }
      offset += setLength;
    }

    let sequenceGap: IpfixCollectorResult['sequenceGap'];
    if (decoded.length > 0) {
      const expected = this.expectedSequence.get(observationDomainId);
      if (expected !== undefined && expected !== sequenceNumber) sequenceGap = { expected, received: sequenceNumber };
      this.expectedSequence.set(observationDomainId, (sequenceNumber + decoded.length) >>> 0);
      for (const record of decoded) if (record.flowStartMilliseconds !== undefined) record.exportTimeSeconds = exportTimeSeconds;
      this.records.push(...decoded);
      const excess = this.records.length - this.maxRecords;
      if (excess > 0) { this.records.splice(0, excess); this.droppedRecords += excess; }
    }
    return { observationDomainId, exportTimeSeconds, sequenceNumber, templateIds, dataRecords: decoded.length, ...(sequenceGap === undefined ? {} : { sequenceGap }) };
  }
}
