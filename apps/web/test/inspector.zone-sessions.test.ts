import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { ZoneState } from '@netforge/engine';
import { device } from './canvas-fixtures';
import { ZoneSessions } from '../src/inspector/ZoneSessions';
import { dropRuleLabel } from '../src/canvas/markers';

vi.mock('../src/inspector/TablesView', () => ({useTickNow: () => 2e9}));
const empty: ZoneState = {
  zones: ['STAFF', 'SERVICES'], members: [], classes: [], policies: [], recent: [], sessions: [],
  pairs: [{name: 'OUTBOUND', source: 'STAFF', destination: 'SERVICES'}],
  counters: {inspected: 1, returned: 1, passed: 0, dropped: 1, expired: 0, closed: 0, revoked: 0},
};
const html = (zones?: ZoneState) => renderToStaticMarkup(createElement(ZoneSessions, {
  device: device('edge', 0, 0, [], { processes: [{process: 'ipv4', state: {zones}}] }),
}));

describe('Zone firewall in Processes', () => {
  it('keeps routers without zones unchanged and distinguishes no active state from no history', () => {
    expect(html()).toBe('');
    expect(html(empty)).toContain('No active sessions');
    expect(html(empty)).toContain('No matching decisions');
  });
  it('distinguishes monitored replies from inline drops, even when the application policy permits both', () => {
    expect(html(empty)).not.toContain('Alerts');
    const page = html({...empty, recent: (['alert', 'block'] as const).map((action, i) => ({
      src: '10.7.1.10', dst: '10.7.2.20', source: 'STAFF', destination: 'SERVICES', pair: 'OUTBOUND',
      rule: 'WEB', service: 'TCP 80', time: (i + 1) * 1e9, action: action === 'alert' ? 'inspect' : 'drop',
      logged: true, reason: 'Match',
      sensor: {mode: action === 'alert' ? 'monitor' : 'inline', seq: 10, requested: 'block', action, count: 3, seconds: 60},
      application: {profile: 'PAGES', seq: 5, application: 'web-read', method: 'GET', host: '10.7.2.20', path: '/imports', action: 'permit'},
    }))});
    for (const text of ['Alerts', 'Alert · web-read', 'Blocked · web-read', 'Signature 10 · monitor · forwarded',
      'Signature 10 · inline · blocked', 'Threshold reached · 3 in 60 s']) expect(page).toContain(text);
    expect(page).not.toContain('Allowed · web-read');
  });
  it('shows the application rule and URL on the matching request, including the implicit denial label', () => {
    expect(html(empty)).not.toContain('Applications');
    const page = html({...empty, recent: [{
      src: '10.0.1.10', dst: '10.0.2.20', source: 'STAFF', destination: 'SERVICES', pair: 'OUTBOUND',
      rule: 'PORTAL', service: 'TCP 80', time: 2e9, action: 'drop', logged: true, reason: 'Denied',
      application: {profile: 'STAFF-WEB', seq: 10, application: 'web-read', method: 'GET', host: '10.0.2.20', path: '/catalog/drafts', action: 'deny'},
    }]});
    for (const text of ['Applications', 'Blocked · web-read', 'GET 10.0.2.20/catalog/drafts', 'STAFF-WEB · Rule 10 · logged']) {
      expect(page).toContain(text);
    }
    expect(dropRuleLabel({kind: 'zone', list: 'OUTBOUND', key: 'STAFF-WEB', seq: 10})).toBe('STAFF-WEB #10');
    expect(dropRuleLabel({kind: 'zone', list: 'OUTBOUND', key: 'STAFF-WEB', seq: 'implicit'})).toBe('STAFF-WEB implicit denial');
  });
  it('renders transport endpoints, lifetime, reason and a safe rule label', () => {
    const route = {source: 'STAFF', destination: 'SERVICES', src: '10.0.1.10', dst: '10.0.2.20', pair: 'OUTBOUND'};
    const page = html({...empty, sessions: [{
      ...route, input: 'GigabitEthernet0/0', output: 'GigabitEthernet0/1', rule: 'PORTAL', protocol: 'tcp',
      phase: 'established', srcPort: 2020, dstPort: 80, opened: 1e9, expires: 3.5e9, sent: 2, returned: 1,
    }], recent: [{
      ...route, rule: 'class-default', time: 2e9, service: 'TCP 22', action: 'drop', logged: true, reason: 'Denied <test>',
    }]});
    for (const text of ['Expires in 1.50 s', '10.0.1.10:2020', '10.0.2.20:80', 'Blocked', 'Denied &lt;test&gt;', 'logged']) expect(page).toContain(text);
    expect(dropRuleLabel({kind: 'zone', list: 'OUTBOUND'})).toBe('Zone pair OUTBOUND');
    expect(dropRuleLabel({kind: 'zone', list: 'none'})).toBe('Zone firewall');
  });
});
