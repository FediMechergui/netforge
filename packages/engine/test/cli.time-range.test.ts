import { describe, expect, it } from 'vitest';
import { createStagedSimulation } from './staged.world.js';
import { SEC } from '../src/contracts/time.js';
import { parseConfigText } from '../src/cli/config-ast.js';
import { readTimeRanges } from '../src/core/time-range.js';
import { readAcls } from '../src/core/acl.js';
import { readAcls6 } from '../src/core/acl6.js';
function fixture() {
  const sim = createStagedSimulation({ seed: 14, stage: 'P3c' }); sim.addDevice({ id: 'r', type: 'router.nf2911', name: 'R' }); sim.runFor(sim.device('r')!.model.bootNs + SEC);
  const session = sim.cli.open('r', 'console'), cmd = (line: string) => sim.cli.exec(session, line), ok = (line: string) => { const result = cmd(line); expect(result.error, line).toBeUndefined(); return result.output; };
  ok('enable'); return { sim, cmd, ok };
}
describe('Time-range console authoring', () => {
  it('persists scheduled IPv4/IPv6 entries, sequence edits, date bounds and active status', () => {
    const { ok, sim } = fixture();
    ok('clock set 08:30:00 6 Jan 2025');
    for (const line of ['configure terminal', 'time-range SCHOOL', 'periodic weekdays 8:00 to 12:00', 'periodic monday 14:00 to 16:00', 'absolute start 00:00 1 Jan 2025 end 00:00 1 Jan 2026', 'exit', 'ip access-list extended EDGE', '10 permit tcp any any eq www time-range SCHOOL log-input', '20 deny ip any any', 'exit', 'access-list 101 deny udp any any eq 53 dscp ef time-range SCHOOL log', 'ipv6 access-list EDGE6', 'sequence 15 permit ipv6 any any time-range SCHOOL log', 'end']) ok(line);
    sim.runFor(SEC / 100); expect(ok('show time-range SCHOOL')).toContain('SCHOOL: active');
    const imported = parseConfigText(ok('show running-config'));
    expect(readTimeRanges(imported).get('SCHOOL')?.periodic).toHaveLength(2);
    expect(readAcls(imported).get('EDGE')?.entries[0]?.text).toContain('time-range SCHOOL log-input');
    expect(readAcls6(imported).get('EDGE6')?.entries[0]?.text).toContain('time-range SCHOOL log');
    ok('clock set 12:00:00 6 Jan 2025'); sim.runFor(SEC / 100); expect(ok('show time-range')).toContain('SCHOOL: inactive');
    for (const line of ['configure terminal', 'ip access-list extended EDGE', 'no 10', 'end']) ok(line);
    expect(readAcls(sim.device('r')!.running).get('EDGE')?.entries).toHaveLength(1);
  });
  it('selectively removes recurring intervals, replaces absolute bounds and refuses bad dates without mutation', () => {
    const { ok, cmd, sim } = fixture();
    for (const line of ['configure terminal', 'time-range X', 'periodic weekdays 08:00 to 12:00', 'periodic weekend 09:00 to 17:00', 'absolute start 00:00 1 Jan 2025', 'absolute end 00:00 1 Jan 2026']) ok(line);
    const before = sim.device('r')!.running.render(); expect(cmd('absolute start 00:00 29 Feb 2025').error).toBeDefined(); expect(sim.device('r')!.running.render()).toBe(before);
    ok('no periodic weekdays 08:00 to 12:00'); ok('no absolute start 00:00 1 Jan 2025');
    let r = readTimeRanges(sim.device('r')!.running).get('X')!; expect(r.periodic).toHaveLength(1); expect(r.absolute?.text).toBe('absolute end 00:00 1 Jan 2026');
    ok('no absolute'); ok('no periodic'); r = readTimeRanges(sim.device('r')!.running).get('X')!; expect(r.absolute).toBeUndefined(); expect(r.periodic).toEqual([]);
    ok('exit'); ok('no time-range X'); expect(readTimeRanges(sim.device('r')!.running).has('X')).toBe(false);
  });
});
