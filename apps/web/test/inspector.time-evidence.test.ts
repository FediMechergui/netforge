import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { IpfixCollectedFlow } from '@netforge/engine/pure';
import { device, port } from './canvas-fixtures';
import { FlowComparison, logMatchesFlow } from '../src/inspector/TimeEvidence';

vi.mock('../src/store/store', () => ({ useStore: () => [] }));

const startStamp = 'Jan  1 00:00:00.000';
const flow: IpfixCollectedFlow = {
  observationDomainId: 524, templateId: 264, exporterAddress: '10.0.12.1',
  source: '10.0.1.10', destination: '10.0.23.20', protocol: 17, sourcePort: 58713, destinationPort: 17001,
  packets: 12, ipOctets: 1920, flowStartMilliseconds: 1_577_836_800_000, flowEndMilliseconds: 1_577_836_801_100, startStamp,
};
const log = {
  from: '10.0.12.1', hostname: 'EDGE', stamp: startStamp, receivedStamp: 'Jan  6 08:00:45.000', severity: 6, updatedAt: 500,
  message: '%ACL-6: list 114 line 10 permitted udp 10.0.1.10(58713) -> 10.0.23.20(17001), 1 packet',
};

function inspect(clock: Record<string, unknown>, logs = [log], records = [flow]) {
  const edge = device('edge', 0, 0, [port('Gi0/1', { l3: { ipv4: { address: '10.0.12.1', prefixLen: 24 } } })]);
  const receiver = device('log', 0, 0, []);
  edge.tables.extra = [{ name: 'clock', title: 'Clock', columns: [], rows: [clock] }];
  receiver.tables.extra = [{ name: 'syslog-messages', title: 'Logs', columns: [], rows: logs }];
  return renderToStaticMarkup(createElement(FlowComparison, { devices: [edge, receiver], records }));
}

describe('Flow and log comparison', () => {
  it('matches sender time and the complete transport tuple independently of the receiver clock', () => {
    expect(logMatchesFlow(flow, log)).toBe(true);
    for (const change of [{ sourcePort: 58712 }, { destinationPort: 17 }, { exporterAddress: '10.0.12.3' },
      { source: flow.destination, destination: flow.source }, { protocol: 6 }, { protocol: 1 }, { startStamp: log.receivedStamp }]) {
      expect(logMatchesFlow({ ...flow, ...change }, log)).toBe(false);
    }
    expect(logMatchesFlow(flow, { ...log, severity: 5 })).toBe(false);
    expect(logMatchesFlow(flow, { ...log, message: log.message.replace('permitted', 'denied') })).toBe(false);
  });

  it('distinguishes current verification from a retained message across a key or clock change', () => {
    const selected = { source: 'ntp', since: 400, authenticationKeyId: 17 };
    const html = inspect(selected);
    expect(html).toContain('Matching permit · exporter time verified with key 17');
    expect(html).toContain('1100 ms');
    expect(html).toContain('Receiver clock · ' + log.receivedStamp);
    for (const clock of [{ ...selected, since: 501 }, { ...selected, source: 'user' }, { source: 'ntp', since: 400 }]) {
      expect(inspect(clock)).toContain('check the current clock source');
    }
    expect(inspect(selected, [{ ...log, hostname: 'OTHER' }])).toContain('check the current clock source');
    expect(inspect(selected, [])).toContain('No matching permit');
    expect(inspect(selected, [log], [{ ...flow, flowStartMilliseconds: undefined }])).toBe('');
  });
});
