import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { DeviceSnapshot } from '@netforge/engine';
import { PacketReview } from '../src/inspector/PacketReview';

type State = NonNullable<DeviceSnapshot['diagnostics']>;
const empty: State = { condition: {}, active: false, paths: [], comparisons: [], limit: 16, evicted: 0 };
const html = (props: Partial<State>) => renderToStaticMarkup(createElement(PacketReview, { state: { ...empty, ...props } }));
const before = { command: 'show ip route 10.1.2.3', at: 2e9, lines: ['Missing route'] };

describe('Packet review in Processes', () => {
  it('distinguishes a stopped review, empty capture, evicted paths and a recorded lookup', () => {
    expect(html({})).toContain('No retained packet paths');
    const report = html({ active: true, evicted: 7, condition: { ingress: 'Serial0/0/0' },
      comparisons: [{ before, removed: [], added: [] }] });
    for (const label of ['Waiting for a matching', 'Serial0/0/0', '7 evicted', 'Saved baseline', 'Missing route', '2.000 s'])
      expect(report).toContain(label);
  });
  it('distinguishes a sub-millisecond change from two commands at the same simulation instant', () => {
    const changes = (at: number) => html({ comparisons: [{ before, after: { ...before, at }, removed: [], added: [] }] });
    expect(changes(before.at + 2500)).toContain('Compared 2.5 µs later');
    expect(changes(before.at)).toContain('Same simulation instant');
  });
  it('preserves packet identity and presents the final rule, timing, diff and outcome as text', () => {
    const report = html({ paths: [{
      condition: {}, number: 3, pdu: 18, parent: 16, triggeredBy: 2, truncated: true,
      source: '10.1.0.3', destination: '10.1.2.3', protocol: 1, icmpType: 8, steps: [
        { stage: 'receive', at: 2e9, ttl: 128, detail: 'GigabitEthernet0/0' },
        { stage: 'drop', at: 2e9 + 300, detail: 'Denied <value>', reason: 'acl-deny', list: '103', sequence: 20 },
      ],
    }], comparisons: [{ before, after: { ...before, at: 4e9, lines: ['Static'] }, removed: before.lines, added: ['Static'] }] });
    for (const label of ['Dropped 1', 'PDU 18', 'Copy of PDU 16', 'Triggered by PDU 2', 'Echo request', 'TTL 128', '+300 ns',
      'acl-deny', 'ACL 103 · sequence 20', 'Intermediate steps omitted', 'Denied &lt;value&gt;', '− Missing route', '+ Static'])
      expect(report).toContain(label);
    expect(report).not.toContain('<value>');
  });
});
