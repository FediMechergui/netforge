import { describe, expect, it } from 'vitest';
import { aclDraft, aclFindings, aclPacket } from '../src/inspector/acl-tester';

describe('packet tester input and draft validation', () => {
  it('keeps omitted fields absent and parses protocol names by family', () => {
    expect(aclPacket({ family: 4, src: '192.0.2.1', dst: '198.51.100.2', protocol: 'tcp', dstPort: '443', tcpFlags: '2', dscp: '46' })).toEqual({ family: 4, src: '192.0.2.1', dst: '198.51.100.2', proto: 6, dstPort: 443, tcpFlags: 2, dscp: 46 });
    expect(aclPacket({ family: 6, src: '2001:db8::1', dst: 'ff02::1', protocol: 'icmp', icmpType: '135', icmpCode: '0' })).toMatchObject({ family: 6, proto: 58, icmpType: 135 });
  });
  it('rejects mixed addresses, out-of-range fields and fields from another protocol', () => {
    const input = { family: 4 as const, src: '192.0.2.1', dst: '198.51.100.2', protocol: 'tcp' };
    for (const patch of [{ dst: '::1' }, { dstPort: '65536' }, { protocol: '256' }, { dscp: '-1' }, { protocol: 'udp', tcpFlags: '2' }, { protocol: 'tcp', icmpType: '8' }, { protocol: 'icmp', icmpCode: '1' }]) expect(() => aclPacket({ ...input, ...patch })).toThrow();
    expect(aclPacket({ ...input, fragment: true, dstPort: '443', tcpFlags: '2' })).not.toHaveProperty('dstPort');
  });
  it('sorts drafts by sequence, reports shadowed rules and refuses invalid entries', () => {
    const view = { name: 'EDGE', type: 'extended' as const };
    const list = aclDraft(view, '20 deny tcp any any eq 443\n10 permit ip any any');
    expect(list.entries.map((entry) => entry.seq)).toEqual([10, 20]);
    expect(aclFindings(list)).toContainEqual(expect.objectContaining({ code: 'unreachable', seq: 20 }));
    expect(() => aclDraft(view, '10 permit ip any any\n10 deny ip any any')).toThrow('unique');
    expect(() => aclDraft(view, 'permit tcp potato any')).toThrow('invalid');
    expect(aclFindings(aclDraft(view, ''))).toEqual([]);
    expect(aclFindings(aclDraft({ name: 'V6', type: 'ipv6' }, 'deny ipv6 any any'))).toContainEqual(expect.objectContaining({ code: 'nd-blocked' }));
  });
});
