import { describe, expect, it } from 'vitest';
import type { VtyOutputEvent } from '../src/contracts/transport.js';
import { approvedHarness, withProcesses, withProfile } from './cli.p3-approved.fixture.js';
import { SEC } from '../src/contracts/time.js';
import { aclTrafficWorld } from './acl-p3c.world.js';
import { ofKind } from './sim.harness.js';

describe('streamed diagnostic line boundaries', () => {
  it.each(['console', 'telnet'] as const)('puts diagnostics on their own line during a real ping through %s', (via) => {
    const sim = aclTrafficWorld();
    expect(sim.configure('r', ['username admin privilege 15 secret Lab-Pass1', 'line vty 0 4', 'login local', 'transport input telnet']).ok).toBe(true);
    const session = sim.cli.open(via === 'console' ? 'r' : 'pc1', 'console');
    const type = (line: string, seconds = 1) => { sim.cli.exec(session, line); sim.runFor(seconds * SEC); };
    if (via === 'telnet') {
      type('telnet 192.168.10.1', 5); type('admin'); type('Lab-Pass1', 2);
      expect(sim.cli.session(session)?.remote).toBe('R1 via Telnet');
    }
    type('enable'); type('terminal monitor'); type('debug ip icmp');
    const cursor = sim.trace(0).next; type('ping 192.168.20.100', 15);
    const chunks = ofKind(sim.trace(cursor).events, 'cliOutput').filter((e) => e.session === session).map((e) => e.text);
    const text = chunks.join('');
    expect(text).toContain('Sent 5, received 5, lost 0');
    expect(text).toContain('ip icmp:');
    expect(text).toMatch(/!\n\*/);
    expect(text).not.toMatch(/!\*/);
  });
  it.each(['P1', 'P2', 'P3'] as const)('preserves earlier profiles and separates diagnostics in %s', (profile) => {
    const h = approvedHarness(); withProfile(h.add('d_1', 'router', 'R1'), profile);
    const a = h.cli.open('d_1', 'console'), b = h.cli.open('d_1', 'console');
    h.cli.exec(a, 'enable'); h.cli.exec(a, 'debug ip icmp'); h.trace.clear();
    h.cli.onOutput(a, '!', 1);
    h.cli.onDebugEvent({ at: 2, device: 'd_1', process: 'icmpv4', category: 'ip icmp', message: 'reply' });
    const outputs = h.trace.of('cliOutput');
    expect(outputs.find((e) => e.session === a && e.t === 2)!.text.startsWith('\n')).toBe(profile === 'P3');
    expect(outputs.find((e) => e.session === b && e.t === 2)!.text.startsWith('\n')).toBe(false);
    h.cli.onOutput(a, 'complete\n', 3); h.trace.clear();
    h.cli.onDebugEvent({ at: 4, device: 'd_1', process: 'icmpv4', category: 'ip icmp', message: 'next' });
    expect(h.trace.of('cliOutput').find((e) => e.session === a)!.text.startsWith('\n')).toBe(false);
  });

  it('separates log and debug lines on monitored VTY relays without leaking them to local trace output', () => {
    const remote: VtyOutputEvent[] = [];
    const h = approvedHarness({ remoteOutput: (_device, event) => remote.push(event) });
    const device = withProfile(withProcesses(h.add('d_1', 'router', 'R1'), 'vty'), 'P3');
    device.running.set([], ['service', 'timestamps', 'debug', 'uptime']);
    const session = h.cli.openRemote('d_1', { type: 'remoteCli', op: 'open', conn: 'c1', proto: 'ssh' }, 0);
    for (const text of ['enable', 'terminal monitor', 'debug ip icmp']) h.cli.execRemote('d_1', { type: 'remoteCli', op: 'line', conn: 'c1', text }, 0);
    remote.length = 0; h.trace.clear();
    h.cli.onOutput(session, '!', 1);
    h.cli.onLogEvent({ kind: 'log', t: 2, device: 'd_1', facility: 'LINK', severity: 3, message: 'test link down' });
    expect(remote.at(-1)!.text).toMatch(/^\n.*test link down\n$/);
    h.cli.onOutput(session, '.', 3);
    h.cli.onDebugEvent({ at: 4, device: 'd_1', process: 'icmpv4', category: 'ip icmp', message: 'test reply' });
    expect(remote.at(-1)!.text).toMatch(/^\n.*test reply\n$/);
    expect(h.trace.of('cliOutput')).toEqual([]);
  });
});
