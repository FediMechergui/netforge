import { describe, expect, it } from 'vitest';
import { SEC } from '../src/contracts/time.js';
import type { AclRow } from '../src/contracts/tables.js';
import { readAcls6 } from '../src/core/acl6.js';
import { readAcls } from '../src/core/acl.js';
import { createStagedSimulation } from './staged.world.js';
import { addRouter, GI0, GI1, startup } from './ospf.harness.js';

function world() {
  const sim = createStagedSimulation({ seed: 611, stage: 'P3c' });
  addRouter(sim, 'r', 'R', [['ipv6 unicast-routing'], [`interface ${GI0}`, ' ipv6 address 2001:db8:1::1/64', ' no shutdown'], [`interface ${GI1}`, ' ipv6 address 2001:db8:2::1/64', ' no shutdown']]);
  for (const n of [1, 2]) {
    sim.addDevice({ id: `h${n}`, type: 'pc.nfpc', name: `H${n}`, startupConfig: startup([['interface GigabitEthernet0', ` ipv6 address 2001:db8:${n}::2/64`], [`ipv6 route ::/0 2001:db8:${n}::1`]]) });
    sim.addLink({ a: { device: 'r', port: n === 1 ? GI0 : GI1 }, b: { device: `h${n}`, port: 'GigabitEthernet0' } });
  }
  sim.runFor(70 * SEC);
  const session = sim.cli.open('r', 'console'); sim.cli.exec(session, 'enable');
  const exec = (line: string) => sim.cli.exec(session, line);
  const cmd = (line: string) => { const out = exec(line); expect(out.error, `${line}: ${out.output}`).toBeUndefined(); return out; };
  return { sim, exec, cmd };
}
describe('IPv6 access-list console configuration', () => {
  it('supports sequenced entries, named ports, ICMPv6, remarks and precise removal', () => {
    const w = world(); w.cmd('configure terminal');
    expect(w.cmd('ipv6 access-list EDGE').prompt).toBe('R(config-ipv6-acl)#');
    for (const line of ['10 remark Management and DNS', '20 permit tcp 2001:db8:1::/64 gt 1023 host 2001:db8:2::2 eq www established log', '30 permit udp any range 53 54 2001:db8:2::/64 eq domain', '40 permit icmp any any nd-ns', '50 deny ipv6 any any log']) w.cmd(line);
    const list = () => readAcls6(w.sim.device('r')!.running).get('EDGE')!;
    expect(list().entries.map((e) => e.seq)).toEqual([20, 30, 40, 50]);
    expect(list().entries[0]!.entry).toMatchObject({ protocol: 6, established: true, log: true });
    expect(w.exec('20 deny ipv6 any any').error).toBeDefined();
    expect(w.exec('60 permit tcp any range 100 10 any').error).toBeDefined();
    expect(w.exec('60 permit ipv6 2001:db8::/129 any').error).toBeDefined();
    w.cmd('sequence 5 permit icmp any any nd-na'); w.cmd('sequence 6 remark Neighbor discovery');
    expect(list().entries[0]!.seq).toBe(5); w.cmd('no sequence 5'); w.cmd('no sequence 6');
    w.cmd('no sequence 30'); w.cmd('no 10');
    expect(list().entries.map((e) => e.seq)).toEqual([20, 40, 50]); expect(list().remarks).toEqual([]);
    w.cmd('remark End of list'); w.cmd('end');
    const show = w.cmd('show ipv6 access-list EDGE').output;
    expect(show).toContain('End of list'); expect(show).toContain('permit icmp any any nd-na (implicit)');
    w.cmd('configure terminal'); w.cmd('no ipv6 access-list EDGE'); w.cmd('end');
    expect(w.cmd('show ipv6 access-list').output).toContain('No IPv6 access list');
  });

  it('keeps IPv4 and IPv6 names independent and replaces only the selected interface direction', () => {
    const w = world();
    for (const line of ['configure terminal', 'ip access-list standard EDGE', 'permit any', 'exit', 'ipv6 access-list EDGE', '10 permit ipv6 any any', 'exit', 'ipv6 access-list OTHER', 'deny ipv6 any any', 'exit', `interface ${GI0}`, 'ipv6 traffic-filter EDGE in', 'ipv6 traffic-filter EDGE out', 'ipv6 traffic-filter OTHER in', 'exit', 'line vty 0 4', 'ipv6 access-class EDGE in', 'exit', 'line con 0']) w.cmd(line);
    expect(w.exec('ipv6 access-class EDGE in').error).toBeDefined(); w.cmd('end');
    const running = w.cmd('show running-config').output;
    expect(running).toContain('ipv6 traffic-filter OTHER in'); expect(running).toContain('ipv6 traffic-filter EDGE out');
    expect(running).not.toContain('ipv6 traffic-filter EDGE in');
    expect(readAcls(w.sim.device('r')!.running).get('EDGE')!.entries.map((e) => e.seq)).toEqual([10]);
    expect(readAcls6(w.sim.device('r')!.running).get('EDGE')!.entries.map((e) => e.seq)).toEqual([10]);
    for (const line of ['configure terminal', 'ipv6 access-list EDGE', 'no sequence 10', '20 permit ipv6 any any', 'end']) w.cmd(line);
    expect(readAcls(w.sim.device('r')!.running).get('EDGE')!.entries.map((e) => e.seq)).toEqual([10]);
    expect(readAcls6(w.sim.device('r')!.running).get('EDGE')!.entries.map((e) => e.seq)).toEqual([20]);
    w.cmd('configure terminal'); w.cmd(`interface ${GI0}`); w.cmd('no ipv6 traffic-filter OTHER in'); w.cmd('end');
    expect(w.cmd('show running-config').output).not.toContain('ipv6 traffic-filter OTHER in');
  });

  it('filters real IPv6 forwarding, retains neighbor discovery and clears family-6 counters', () => {
    const w = world();
    for (const line of ['configure terminal', 'ipv6 access-list EDGE', '10 deny icmp any any echo-request log', '20 permit ipv6 any any', 'exit', `interface ${GI0}`, 'ipv6 traffic-filter EDGE in', 'end']) w.cmd(line);
    const host = w.sim.cli.open('h1', 'console');
    const ping = () => { const c = w.sim.trace(0).next; w.sim.cli.exec(host, 'ping 2001:db8:2::2'); w.sim.runFor(15 * SEC); return w.sim.trace(c).events.filter((e) => e.kind === 'cliOutput').map((e) => e.text).join(''); };
    expect(ping()).toContain('received 0');
    const counters = () => w.sim.device('r')!.tables.get<AclRow>('acl')!.rows().filter((r) => r.family === 6 && r.list === 'EDGE');
    expect(counters().find((r) => r.seq === 10)!.matches).toBe(5);
    expect(w.cmd('show ipv6 access-list EDGE').output).toContain('(5 matches)');
    w.cmd('clear ipv6 access-list EDGE'); expect(counters().every((r) => r.matches === 0)).toBe(true);
    w.cmd('configure terminal'); w.cmd('ipv6 access-list EDGE'); w.cmd('no sequence 10'); w.cmd('end');
    expect(ping()).toContain('Sent 5, received 5, lost 0');
  });

  it('accepts IPv4 DSCP, precedence and log-input entries through the existing grammar', () => {
    const w = world();
    for (const line of ['configure terminal', 'ip access-list extended MARKED', '10 permit tcp any any eq www dscp ef log-input', '20 deny udp any any precedence critical log', '30 permit ip any any fragments log-input', 'exit', `interface ${GI0}`, 'no ip unreachables', 'end']) w.cmd(line);
    const entries = readAcls(w.sim.device('r')!.running).get('MARKED')!.entries.map((e) => e.entry);
    expect(entries[0]).toMatchObject({ dscp: 46, logInput: true }); expect(entries[1]).toMatchObject({ precedence: 5, log: true }); expect(entries[2]).toMatchObject({ fragments: true, logInput: true });
    expect(w.cmd('show running-config').output).toContain('no ip unreachables');
  });
});
