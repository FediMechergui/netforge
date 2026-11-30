import { describe, expect, it } from 'vitest';
import { SEC } from '../src/contracts/time.js';
import { aclTrafficWorld, ACL_IN } from './acl-p3c.world.js';
import { ping } from './sim.harness.js';
import { checkAclDecision } from '../src/sim/lab-checks/acl.js';
import type { Simulation } from '../src/contracts/simulation.js';
import { createStagedSimulation } from './staged.world.js';
import { createReplay } from '../src/sim/replay.js';
function clock(sim: Simulation, time: string) {
  const session = sim.cli.open('r', 'console'); sim.cli.exec(session, 'enable'); expect(sim.cli.exec(session, `clock set ${time} 6 Jan 2025`).error).toBeUndefined(); sim.runFor(SEC / 100);
}
describe('Time-based filtering on real routed packets', () => {
  it('replays clock changes and scheduled packet decisions with exact trace and snapshots', () => {
    const sim = createStagedSimulation({ seed: 501, stage: 'P4' });
    sim.addDevice({ id: 'r', type: 'router.nf2911', name: 'R1' });
    sim.addDevice({ id: 'pc', type: 'pc.nfpc', name: 'PC' });
    sim.addLink({ id: 'wire', a: { device: 'r', port: ACL_IN }, b: { device: 'pc', port: 'GigabitEthernet0' } }); sim.runFor(100 * SEC);
    expect(sim.configure('r', ['time-range X', 'periodic daily 08:00 to 09:00', 'exit', 'ip access-list extended EDGE', 'permit ip any any time-range X', 'exit', `interface ${ACL_IN}`, 'ip address 10.0.0.1 255.255.255.0', 'ip access-group EDGE in', 'no shutdown']).ok).toBe(true);
    expect(sim.configure('pc', ['ip address 10.0.0.2 255.255.255.0']).ok).toBe(true);
    clock(sim, '08:00:00'); expect(ping(sim, 'pc', '10.0.0.1').text).toContain('received 5');
    clock(sim, '09:00:00'); expect(ping(sim, 'pc', '10.0.0.1').text).toContain('received 0');
    const replay = createReplay(sim.journal(), { traceCapacity: 10_000 }); expect(replay.advance(sim.position()).reached).toBe(true);
    expect(replay.sim.snapshot()).toEqual(sim.snapshot()); expect(replay.sim.trace(0).events).toEqual(sim.trace(0).events);
  });
  it('changes IPv4 and IPv6 filtering at the device clock boundary with matching grading evidence', () => {
    const sim = aclTrafficWorld();
    expect(sim.configure('r', ['time-range SCHOOL', 'periodic weekdays 08:00 to 09:00', 'exit', 'ip access-list extended V4', 'permit ip any any time-range SCHOOL', 'deny ip any any', 'exit', 'ipv6 access-list V6', 'permit ipv6 any any time-range SCHOOL', 'deny ipv6 any any', 'exit', `interface ${ACL_IN}`, 'ip access-group V4 in', 'ipv6 traffic-filter V6 in']).ok).toBe(true);
    for (const [time, permit] of [['07:59:00', false], ['08:00:00', true], ['09:00:00', false]] as const) {
      clock(sim, time);
      expect(ping(sim, 'pc1', '192.168.20.100').text).toContain(`Sent 5, received ${permit ? 5 : 0}`);
      expect(ping(sim, 'pc1', '2001:db8:20::100').text).toContain(`Sent 5, received ${permit ? 5 : 0}`);
      expect(checkAclDecision(sim, { kind: 'aclDecision', device: 'R1', list: 'V4', packet: { proto: 'icmp', src: '192.168.10.10', dst: '192.168.20.100' }, expect: permit ? 'permit' : 'deny' }).pass).toBe(true);
    }
  });
  it('re-evaluates live schedule removal, replacement and timezone changes without stale permit state', () => {
    const sim = aclTrafficWorld();
    expect(sim.configure('r', ['time-range X', 'periodic daily 08:00 to 09:00', 'exit', 'ip access-list extended EDGE', 'permit ip any any time-range X', 'exit', `interface ${ACL_IN}`, 'ip access-group EDGE in']).ok).toBe(true);
    clock(sim, '08:15:00'); expect(ping(sim, 'pc1', '192.168.20.100').text).toContain('received 5');
    expect(sim.configure('r', ['no time-range X']).ok).toBe(true); expect(ping(sim, 'pc1', '192.168.20.100').text).toContain('received 0');
    expect(sim.configure('r', ['time-range X', 'periodic daily 09:00 to 10:00']).ok).toBe(true); expect(ping(sim, 'pc1', '192.168.20.100').text).toContain('received 0');
    expect(sim.configure('r', ['clock timezone SCHOOL 1']).ok).toBe(true); expect(ping(sim, 'pc1', '192.168.20.100').text).toContain('received 5');
  });
});
