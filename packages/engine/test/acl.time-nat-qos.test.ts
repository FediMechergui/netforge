import { describe, expect, it } from 'vitest';
import { NF_WORLD_EPOCH_UNIX_MS, type DeviceClockView } from '../src/contracts/clock.js';
import { parseConfigText } from '../src/cli/config-ast.js';
import { compileQosPolicy, isQosConfigDelta } from '../src/qos/config.js';
import { classifyQos } from '../src/qos/classify.js';
import { GI0, GI1, PC1, R1_OUT, SRV, natFake, tcp } from './nat.harness.js';

const clock = (hour: number): DeviceClockView => ({ source: 'user', authoritative: true, unixMs: NF_WORLD_EPOCH_UNIX_MS + (hour - 8) * 3600_000, subMsNs: 0, tz: { name: 'UTC', offsetMin: 0 } });
describe('Scheduled ACL consumers', () => {
  it('classifies new NAT translations with the current clock and invalidates deleted schedules', () => {
    const h = natFake(); let hour = 8;
    Object.defineProperty(h.ctx, 'clock', { value: () => clock(hour) });
    h.iface(GI0, 'ip nat inside'); h.iface(GI1, 'ip nat outside');
    h.global('time-range OFFICE'); h.configure([['time-range', 'OFFICE']], 'periodic weekdays 08:00 to 09:00'.split(' '));
    h.global('access-list 101 permit tcp any any time-range OFFICE'); h.global(`ip nat inside source list 101 interface ${GI1} overload`); h.boot();
    expect(h.outbound(tcp(PC1, 41000, SRV, 80, 'S')).pdu.get('ipv4.src')).toBe(R1_OUT);
    hour = 9; expect(h.outbound(tcp(PC1, 41001, SRV, 80, 'S')).pdu.get('ipv4.src')).toBe(PC1);
    hour = 8; h.global('time-range OFFICE', true); expect(h.outbound(tcp(PC1, 41002, SRV, 80, 'S')).pdu.get('ipv4.src')).toBe(PC1);
  });
  it('uses the same scheduled match in QoS and recompiles when schedule rows change', () => {
    const config = parseConfigText('time-range OFFICE\n periodic weekdays 08:00 to 09:00\n!\nip access-list extended WEB\n permit tcp any any eq www time-range OFFICE\n!\nclass-map match-all BUSINESS\n match access-group name WEB\n!\npolicy-map WAN\n class BUSINESS\n  set dscp af31\n!\n');
    const policy = compileQosPolicy(config, 'WAN')!;
    const facts = { tuple: { family: 4 as const, proto: 6, src: '10.0.0.1', dst: '10.0.0.2', srcPort: 41000, dstPort: 80 } };
    expect(classifyQos(policy, { ...facts, aclContext: { timeRanges: policy.timeRanges, clock: clock(8) } }).name).toBe('BUSINESS');
    expect(classifyQos(policy, { ...facts, aclContext: { timeRanges: policy.timeRanges, clock: clock(9) } }).name).toBe('class-default');
    expect(isQosConfigDelta({ context: [['time-range', 'OFFICE']], line: ['periodic', 'daily', '09:00', 'to', '10:00'] })).toBe(true);
    expect(isQosConfigDelta({ context: [], line: ['time-range', 'OFFICE'] })).toBe(true);
  });
});
