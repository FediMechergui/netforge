import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { AclListView } from '@netforge/engine';
vi.mock('../src/bridge/client', () => ({ engine: {} }));
import { AclDecisionView, AclEntries, AclScheduleView } from '../src/inspector/AclView';
import { aclNetwork } from './acl-fixtures';
import { NF_WORLD_EPOCH_UNIX_MS } from '@netforge/engine/contracts';

describe('ACL table and first-match walk', () => {
  it('shows active schedules, local clock and precise boundary guidance', () => {
    const { router, world } = aclNetwork();
    router.runningConfig = 'time-range OFFICE\n periodic weekdays 08:00 to 09:00\n!\n';
    router.clock = { source: 'user', baseUnixMs: NF_WORLD_EPOCH_UNIX_MS, baseAt: world.now, tzOffsetMin: 0 };
    const html = renderToStaticMarkup(createElement(AclScheduleView, { device: router, now: world.now }));
    for (const text of ['Access schedules', 'OFFICE', '>Active<', 'Device clock:', 'end is excluded']) expect(html).toContain(text);
    expect(renderToStaticMarkup(createElement(AclScheduleView, { device: router, now: world.now + 3600e9 }))).toContain('>Inactive<');
  });
  it('labels family, bindings, counters and implicit entries accessibly', () => {
    const list: AclListView = { name: 'WEB', family: 4, type: 'extended', bindings: [{ device: 'r', iface: 'Gi0/0', dir: 'in' }], entries: [{ seq: 10, text: 'deny tcp any any eq 443', matches: 7 }, { seq: null, text: 'deny ip any any', implicit: 'deny', matches: 3 }] };
    const html = renderToStaticMarkup(createElement(AclEntries, { list }));
    for (const text of ['IPv4 extended list WEB', 'Gi0/0 in', '>7<', 'implicit deny', 'deny tcp any any eq 443']) expect(html).toContain(text);
  });
  it('explains an inactive empty list and preserves IPv6 ND decisions', () => {
    const empty: AclListView = { name: 'EMPTY', family: 4, type: 'extended', bindings: [], entries: [{ seq: null, text: 'deny ip any any', implicit: 'deny', matches: 0 }] };
    expect(renderToStaticMarkup(createElement(AclEntries, { list: empty }))).toContain('permits traffic until a rule is added');
    const html = renderToStaticMarkup(createElement(AclDecisionView, { result: { list: null, decision: { action: 'permit', seq: null, implicit: 'nd-ns', trail: [{ seq: 10, text: 'deny tcp any any', result: 'miss', failed: 'protocol' }, { seq: 'nd-ns', text: 'permit icmp any any nd-ns', result: 'match' }] } } }));
    expect(html).toContain('PERMIT'); expect(html).toContain('implicit nd-ns'); expect(html).toContain('missed (protocol)'); expect(html).toContain('evaluation stops here');
  });
});
