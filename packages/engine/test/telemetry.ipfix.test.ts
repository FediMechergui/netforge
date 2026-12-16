import { describe, expect, it } from 'vitest';
import type { CaptureFlowRecord } from '../src/contracts/capture.js';
import { buildIpfixExport, IpfixCollector, IPFIX_VERSION } from '../src/telemetry/ipfix.js';

const tcpFlow = (overrides: Partial<CaptureFlowRecord> = {}): CaptureFlowRecord => ({
  interface: 0, proto: 'tcp', ipProtocol: 6,
  src: '10.0.0.1', dst: '10.0.0.254', srcPort: 49152, dstPort: 80,
  packets: 4, bytes: 420, ipBytes: 364, firstNs: 1_000_000, lastNs: 2_000_000,
  ...overrides,
});

function deliver(exported: ReturnType<typeof buildIpfixExport>, collector: IpfixCollector, startAt = 10) {
  return exported.messages.map((message, index) => collector.receive(message.bytes, startAt + index));
}

describe('IPFIX v10 bounded template and collector path', () => {
  it('round-trips an IPv4 TCP template and both directional flow records', () => {
    const forward = tcpFlow();
    const reverse = tcpFlow({ src: '10.0.0.254', dst: '10.0.0.1', srcPort: 80, dstPort: 49152, packets: 3, bytes: 280, ipBytes: 232 });
    const exported = buildIpfixExport([forward, reverse], { exportTimeSeconds: 1_700_000_000, observationDomainId: 42007 });
    expect(exported.messages.map((message) => message.kind)).toEqual(['template', 'data']);
    expect(exported.templateIds).toEqual([256]);
    const header = new DataView(exported.messages[0]!.bytes.buffer, exported.messages[0]!.bytes.byteOffset);
    expect(header.getUint16(0, false)).toBe(IPFIX_VERSION);
    expect(header.getUint16(2, false)).toBe(exported.messages[0]!.bytes.length);
    expect(header.getUint32(12, false)).toBe(42007);

    const collector = new IpfixCollector();
    const [template, data] = deliver(exported, collector);
    expect(template?.templateIds).toEqual([256]);
    expect(template?.dataRecords).toBe(0);
    expect(data?.dataRecords).toBe(2);
    expect(data?.sequenceNumber).toBe(0);
    expect(collector.learnedTemplates[0]?.fields.map((field) => field.name)).toEqual([
      'sourceIPv4Address', 'destinationIPv4Address', 'protocolIdentifier',
      'sourceTransportPort', 'destinationTransportPort', 'packetDeltaCount', 'octetDeltaCount',
    ]);
    expect(collector.records).toMatchObject([
      { source: '10.0.0.1', destination: '10.0.0.254', protocol: 6, sourcePort: 49152, destinationPort: 80, packets: 4, ipOctets: 364 },
      { source: '10.0.0.254', destination: '10.0.0.1', protocol: 6, sourcePort: 80, destinationPort: 49152, packets: 3, ipOctets: 232 },
    ]);
  });

  it('preserves millisecond times as 64-bit values and keeps untimed records on their original template', () => {
    const times = { flowStartMilliseconds: 1_700_000_000_001, flowEndMilliseconds: 1_700_000_001_101 };
    const exported = buildIpfixExport([tcpFlow(), tcpFlow(times), tcpFlow({ ...times, samplingInterval: 3 }),
      tcpFlow({ flowEndMilliseconds: 10 }), tcpFlow({ flowStartMilliseconds: 3, flowEndMilliseconds: 2 }),
      tcpFlow({ ...times, flowEndMilliseconds: Number.MAX_SAFE_INTEGER + 1 })],
    { exportTimeSeconds: 1_700_000_002, observationDomainId: 524 });
    expect(exported.templateIds).toEqual([256, 264, 268]);
    const collector = new IpfixCollector();
    deliver(exported, collector);
    expect(collector.records).toHaveLength(3);
    expect(collector.records[0]?.flowStartMilliseconds).toBeUndefined();
    expect(collector.records[1]).toMatchObject({ ...times, exportTimeSeconds: 1_700_000_002 });
    expect(collector.records[2]).toMatchObject({ ...times, samplingInterval: 3 });
    expect(collector.learnedTemplates[1]?.fields.slice(-2)).toMatchObject([{ id: 152, length: 8 }, { id: 153, length: 8 }]);
  });

  it('supports IPv6 address information elements and protocol-only flows', () => {
    const flow = tcpFlow({
      proto: 'ip', ipProtocol: 1, src: '2001:db8::1', dst: '2001:db8::2',
      srcPort: undefined, dstPort: undefined, ipBytes: 84,
    });
    const exported = buildIpfixExport([flow], { exportTimeSeconds: 30, observationDomainId: 5 });
    expect(exported.templateIds).toEqual([259]);
    const collector = new IpfixCollector();
    deliver(exported, collector);
    expect(collector.records[0]).toMatchObject({ source: '2001:db8::1', destination: '2001:db8::2', protocol: 1, packets: 4, ipOctets: 84 });
  });

  it('announces and decodes the sampling interval as an IANA information element', () => {
    const exported = buildIpfixExport([tcpFlow({ samplingInterval: 2 })], { exportTimeSeconds: 10, observationDomainId: 42 });
    expect(exported.templateIds).toEqual([260]);
    const collector = new IpfixCollector();
    const [template, data] = deliver(exported, collector);
    expect(template?.templateIds).toEqual([260]);
    expect(collector.learnedTemplates[0]?.fields.map((field) => field.name)).toContain('samplingInterval');
    expect(data?.dataRecords).toBe(1);
    expect(collector.records[0]).toMatchObject({ samplingInterval: 2, packets: 4, ipOctets: 364 });
  });

  it('requires the current template before decoding data and expires stale templates', () => {
    const exported = buildIpfixExport([tcpFlow()], { exportTimeSeconds: 1, observationDomainId: 9 });
    const collector = new IpfixCollector({ templateTtlSeconds: 5 });
    expect(() => collector.receive(exported.messages[1]!.bytes, 1)).toThrow('without a current Template Record');
    collector.receive(exported.messages[0]!.bytes, 1);
    expect(() => collector.receive(exported.messages[1]!.bytes, 7)).toThrow('without a current Template Record');
  });

  it('reports data-record sequence gaps and enforces bounded collector retention', () => {
    const collector = new IpfixCollector({ maxRecords: 1 });
    deliver(buildIpfixExport([tcpFlow()], { exportTimeSeconds: 10, observationDomainId: 11, sequenceNumber: 0 }), collector, 20);
    const next = buildIpfixExport([
      tcpFlow({ srcPort: 49153 }),
      tcpFlow({ src: '10.0.0.254', dst: '10.0.0.1', srcPort: 80, dstPort: 49153 }),
    ], { exportTimeSeconds: 11, observationDomainId: 11, sequenceNumber: 5 });
    const result = deliver(next, collector, 30).at(-1);
    expect(result?.sequenceGap).toEqual({ expected: 1, received: 5 });
    expect(collector.records).toHaveLength(1);
    expect(collector.droppedRecords).toBe(2);
  });

  it('limits exports and omits malformed or incomplete flow rows explicitly', () => {
    const exported = buildIpfixExport([
      tcpFlow(),
      tcpFlow({ src: 'invalid', ipBytes: undefined }),
      tcpFlow({ src: '10.0.0.2', srcPort: 49153 }),
    ], { exportTimeSeconds: 0, observationDomainId: 1, maxRecords: 1 });
    expect(exported.exportedRecords).toBe(1);
    expect(exported.omittedFlows).toBe(2);
  });
});
