import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { SEC, type MonitorSnapshot, type PolicyBinding } from '@netforge/engine';
import { device, port } from './canvas-fixtures';
import { PathControlDetails } from '../src/inspector/PathControl';

vi.mock('../src/inspector/TablesView', () => ({ useTickNow: () => 0 }));

const egress = 'GigabitEthernet0/1';
const configured = [
  'route-map EXPRESS permit 10',
  ' match ip address 110',
  ' set ip next-hop verify-availability 10.12.0.2 10 track 20',
  '!',
  'access-list 110 permit ip host 10.10.10.10 host 192.0.2.10',
  'end',
].join('\n');

function inspect(up: boolean, connected = true, now = 2.1 * SEC, manual = false) {
  const monitors: MonitorSnapshot = {
    operations: { 20: { id: 20, result: 'OK', sent: 2, successes: 1, failures: 1, pending: false, status: 'Running',
      target: '10.24.0.2', sourcePort: egress, size: 28, timeout: 800, frequency: 3, threshold: 500, rttMs: 0.4 } },
    tracks: { 20: { id: 20, operation: 20, mode: 'reachability', down: 5, up: 8, status: up ? 'Up' : 'Down',
      changes: 1, since: 0, ...(!up ? { pending: 'Up', due: 8 * SEC } : {}) } },
  };
  const edge = device('edge', 0, 0, [
    port(egress, { role: 'routed', operUp: connected, l3: { ipv4: { address: '10.12.0.1', prefixLen: 30 } } }),
  ], { runningConfig: manual ? 'track 20 interface ' + egress + ' line-protocol\n' + configured : configured });
  const binding: PolicyBinding = {
    port: 'GigabitEthernet0/0', name: 'EXPRESS', steered: 2, fallback: 1,
    packet: { family: 4, proto: 1, src: '10.10.10.10', dst: '192.0.2.10' },
    last: { name: 'EXPRESS', reason: 'no match', trail: [] },
  };
  return renderToStaticMarkup(createElement(PathControlDetails, {
    device: edge, monitors: manual ? undefined : monitors, bindings: [binding], now,
  })).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
}

describe('Path control in the device inspector', () => {
  it('keeps historical forwarding separate from a new read-only decision', () => {
    const text = inspect(true);
    expect(text).toContain('2 policy · 1 ordinary');
    expect(text).toContain('Last packet');
    expect(text).toContain('Normal routing (no match)');
    expect(text).toContain('ACL 110 permit at 10');
    expect(text).toContain('10.12.0.2 via ' + egress);
    expect(text).toContain('10.12.0.2 · track 20 · selected');
    expect(text).toContain('1 reply · 1 failed · 0.4 ms');
  });

  it('keeps the prior published state during recovery and bounds the simulated countdown', () => {
    const text = inspect(false);
    expect(text).toContain('Pending Up in 6 s');
    expect(text).toContain('Track 20 · Down');
    expect(text).toContain('Normal routing (no usable next hop)');
    expect(inspect(false, true, 9 * SEC)).toContain('Pending Up in 0 s');
  });

  it('consults both the egress and the configured tracking source', () => {
    expect(inspect(true, false)).toContain('track 20 · unreachable');
    expect(inspect(false, true, 0, true)).toContain('track 20 · selected');
    expect(inspect(true, false, 0, true)).toContain('track 20 · down');
  });
});
