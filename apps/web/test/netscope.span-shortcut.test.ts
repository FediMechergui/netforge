import { describe, expect, it } from 'vitest';
import { spanCapturePoints, spanCaptureSpec } from '../src/netscope/span-shortcut';
import { device, port, snapshot } from './canvas-fixtures';
import { createStagedSimulation } from '../../../packages/engine/test/staged.world';

describe('NetScope SPAN capture shortcut', () => {
  it('uses the shared active-session rules and captures transmitted copies on the destination only', () => {
    const dev = device('sw', 0, 0, [port('FastEthernet0/1'), port('FastEthernet0/24', { short: 'Fa0/24', operUp: true })], {
      name: 'SW1', processes: [{ process: 'eth-switch', state: {} }],
      runningConfig: 'monitor session 1 source interface FastEthernet0/1 both\nmonitor session 1 destination interface FastEthernet0/24\n!\nmonitor session 2 destination interface FastEthernet0/1\n!\nend\n',
    });
    const points = spanCapturePoints(snapshot([dev]));
    expect(points).toEqual([{ key: 'sw/1', label: 'SW1 · session 1 · Fa0/24', ref: { device: 'sw', port: 'FastEthernet0/24' }, session: 1, ready: true }]);
    expect(spanCaptureSpec(points[0]!)).toEqual({ ports: [{ device: 'sw', port: 'FastEthernet0/24' }], dir: 'tx', includeBackground: true, name: 'SPAN SW1 · session 1 · Fa0/24' });
    expect(spanCapturePoints(snapshot([{ ...dev, processes: [] }]))).toEqual([]);
    expect(spanCapturePoints(snapshot([{ ...dev, ports: [] }]))).toEqual([]);
    expect(spanCapturePoints(snapshot([{ ...dev, ports: dev.ports.map((p) => ({ ...p, operUp: false })) }]))[0]!.ready).toBe(false);
  });
  it('offers source-VLAN sessions and honors the two-session limit', () => {
    const dev = device('sw', 0, 0, [1, 2, 3].map((n) => port(`FastEthernet0/${n}`, { operUp: true })), {
      processes: [{ process: 'eth-switch', state: {} }], runningConfig: [1, 2, 3].map((n) => `monitor session ${n} source vlan 10 rx\nmonitor session ${n} destination interface FastEthernet0/${n}`).join('\n'),
    });
    expect(spanCapturePoints(snapshot([dev])).map((point) => point.session)).toEqual([1, 2]);
    expect(spanCapturePoints(null)).toEqual([]);
  });
  it('labels remote analyzer ports and disables a session whose transport VLAN is inactive', () => {
    const dev = device('soc', 0, 0, [port('FastEthernet0/24', { operUp: true })], {
      processes: [{ process: 'eth-switch', state: {} }],
      runningConfig: 'monitor session 2 source remote vlan 911\nmonitor session 2 destination interface FastEthernet0/24\n',
    });
    expect(spanCapturePoints(snapshot([dev]))[0]).toMatchObject({ ready: false, unavailable: 'transport VLAN inactive' });
    dev.tables.extra = [{ name: 'vlans', title: 'VLANs', columns: [], rows: [{ vlan: 911, remoteSpan: true }] }];
    const point = spanCapturePoints(snapshot([dev]))[0]!;
    expect(point).toMatchObject({ ready: true, remoteVlan: 911 });
    expect(spanCaptureSpec(point).name).toContain('RSPAN VLAN 911');
  });
  it('offers the actual destination after the console expands abbreviated interface names', () => {
    const sim = createStagedSimulation({ seed: 34, stage: 'P3c' });
    sim.addDevice({ id: 'sw', type: 'switch.nfc2960', name: 'SW1' });
    sim.addDevice({ id: 'analyzer', type: 'pc.nfpc', name: 'Analyzer' });
    sim.addLink({ a: { device: 'sw', port: 'FastEthernet0/24' }, b: { device: 'analyzer', port: 'GigabitEthernet0' } });
    sim.runFor(60_000_000_000);
    const session = sim.cli.open('sw', 'console');
    for (const line of ['enable', 'configure terminal', 'monitor session 1 source interface fa0/1 both', 'monitor session 1 destination interface fa0/24', 'end']) {
      expect(sim.cli.exec(session, line).error, line).toBeUndefined();
    }
    const points = spanCapturePoints(sim.snapshot());
    expect(points).toHaveLength(1);
    expect(points[0]).toMatchObject({ session: 1, ready: true, ref: { device: 'sw', port: 'FastEthernet0/24' } });
    expect(spanCaptureSpec(points[0]!)).toMatchObject({ ports: [{ device: 'sw', port: 'FastEthernet0/24' }], dir: 'tx', includeBackground: true });
  });
});
