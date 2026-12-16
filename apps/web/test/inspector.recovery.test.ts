import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { DeviceSnapshot } from '@netforge/engine';
import { RecoveryView } from '../src/inspector/RecoveryView';

vi.mock('../src/inspector/TablesView', () => ({ useTickNow: () => 12e9, fmtRemaining: (ns: number) => (ns / 1e9) + ' seconds' }));

const state: NonNullable<DeviceSnapshot['recovery']> = {
  path: 'usbflash0:dispatch', maximum: 3, writeMemory: false, startupMatches: false,
  versions: [{ url: 'usbflash0:dispatch-1', number: 1, size: 132, matchesRunning: false }],
  pending: { url: 'flash:new.cfg', deadline: 72e9 },
  history: [{ action: 'replaced', url: 'flash:new.cfg', at: 11e9 }],
  comparison: { left: 'running-config', right: 'flash:new.cfg', total: 2, changes: [
    { op: 'unset', context: '', command: 'ip route 10.1.2.0 255.255.255.0 10.1.3.4' },
    { op: 'set', context: 'interface GigabitEthernet0/0', command: 'description Dispatch' },
  ] },
};
const show = (props: Partial<typeof state> = {}) => renderToStaticMarkup(createElement(RecoveryView, { state: { ...state, ...props } }));

describe('Recovery controls in the configuration tab', () => {
  it('shows the deadline against simulated time, the last comparison and the saved state', () => {
    const html = show();
    for (const expected of ['Rollback in 60 seconds', 'configure confirm', 'configure revert now',
      'Startup differs from running', '1 of 3 versions', 'Remove 1', 'Apply 1', 'interface GigabitEthernet0/0',
      'description Dispatch', 'Change history · 1', '11.0 s']) expect(html).toContain(expected);
    expect(html).not.toContain('Current');
  });
  it('distinguishes a matching version, saved startup and error without a pending deadline', () => {
    const html = show({ pending: undefined, startupMatches: true, writeMemory: true, comparison: undefined,
      versions: [{ ...state.versions[0]!, matchesRunning: true }], lastError: 'Archive write failed.' });
    expect(html).not.toContain('Rollback in');
    for (const expected of ['Startup matches running', 'Current', 'Also archives on write memory', 'Archive write failed.',
      'show archive config differences']) expect(html).toContain(expected);
  });
});
