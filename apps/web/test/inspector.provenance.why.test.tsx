import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { createPduFactory } from '@netforge/engine';
import type { DropRule, TraceEvent } from '@netforge/engine';
vi.mock('../src/bridge/client', () => ({ engine: {}, fmtSimTime: (time: number) => String(time), fmtDuration: (time: number) => String(time) }));
vi.mock('../src/inspector/DeviceInspector', () => ({ openDeviceTab: vi.fn() }));
import { buildHops, PolicyStop } from '../src/inspector/Provenance';
import { buildTraceFilter, chipsFromFilter, describeFilter, filterKey, NO_CHIPS, toggleChip } from '../src/simmode/sim-events-client';

const packet = () => createPduFactory().build([{ proto: 'ipv4', fields: { src: '192.0.2.1', dst: '198.51.100.2', protocol: 1 } }, { proto: 'icmpv4', fields: { type: 8, code: 0 } }], { born: 0, origin: 'r' }).toJSON();

describe('policy explanations in packet provenance', () => {
  it('retains the exact drop rule and renders a route to the access-list inspector', () => {
    const pdu = packet(), rule: DropRule = { kind: 'acl', text: 'Denied by EDGE entry 10 inbound on Gi0/0', list: 'EDGE', seq: 10, family: 4 };
    const events: TraceEvent[] = [{ kind: 'drop', t: 1, device: 'r', pdu: { id: pdu.id, proto: pdu.topProto, size: pdu.bytes.length, summary: pdu.summary }, reason: 'acl-deny', rule }];
    expect(buildHops(pdu, events).find((hop) => hop.drop)?.drop?.rule).toEqual(rule);
    const html = renderToStaticMarkup(createElement(PolicyStop, { rule, device: 'r' }));
    expect(html).toContain('Why it stopped here'); expect(html).toContain(rule.text); expect(html).toContain('Open access lists');
  });
  it('shows recorded permit matches and ignores row refreshes and unrelated packets', () => {
    const pdu = packet();
    const row = { family: 6, list: 'EDGE', seq: null, implicit: 'nd-ns', entry: 'permit icmp any any nd-ns', action: 'permit', matches: 1, lastPdu: pdu.id, lastAt: 2, lastIface: 'Gi0/0', lastDir: 'in' };
    const events: TraceEvent[] = [
      { kind: 'tableWrite', t: 2, device: 'r', table: 'acl', key: '6|EDGE|nd-ns', row, previous: { ...row, matches: 0 } },
      { kind: 'tableWrite', t: 2, device: 'r', table: 'acl', key: '6|EDGE|nd-ns', row: { ...row, applied: 'Gi0/1 in' }, previous: row },
      { kind: 'tableWrite', t: 2, device: 'r', table: 'acl', key: '6|EDGE|nd-ns', row: { ...row, lastPdu: 999 }, previous: { matches: 0 } },
    ];
    expect(buildHops(pdu, events).flatMap((hop) => hop.permits ?? [])).toEqual([{ list: 'EDGE', family: 6, seq: 'nd-ns', text: row.entry, iface: 'Gi0/0', dir: 'in' }]);
  });
  it('round-trips reason chips into the worker filter and keeps their identity distinct', () => {
    const chips = toggleChip(NO_CHIPS, 'reasons', 'acl-deny');
    const filter = buildTraceFilter(chips);
    expect(filter.reasons).toEqual(['acl-deny']); expect(chipsFromFilter(filter)).toEqual(chips);
    expect(filterKey(filter)).not.toBe(filterKey({ includeBackground: false }));
    expect(describeFilter(filter)).toContain('drop reason');
    expect(toggleChip(chips, 'reasons', 'invented')).toBe(chips);
    expect(buildTraceFilter(toggleChip(chips, 'reasons', 'acl-deny'))).not.toHaveProperty('reasons');
  });
});
