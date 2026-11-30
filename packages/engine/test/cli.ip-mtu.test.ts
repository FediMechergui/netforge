import { describe, expect, it } from 'vitest';
import { SEC } from '../src/contracts/time.js';
import { readOspfConfig } from '../src/protocols/ospf/config.js';
import { createStagedSimulation } from './staged.world.js';

describe('P3c routed MTU and tunnel configuration', () => {
  it('accepts and removes MTUs on routed Ethernet, subinterfaces, serial and tunnels with bounded values', () => {
    const s = createStagedSimulation({ seed: 7, stage: 'P3c' });
    const id = s.addDevice({ type: 'router.nf2911', name: 'R1' }); s.runFor(60 * SEC);
    const session = s.cli.open(id, 'console');
    const cmd = (line: string) => { const out = s.cli.exec(session, line); expect(out.error, `${line}: ${out.output}`).toBeUndefined(); return out; };
    cmd('enable'); cmd('configure terminal');
    for (const port of ['GigabitEthernet0/0', 'GigabitEthernet0/0.10', 'Serial0/0/0', 'Tunnel0']) {
      cmd(`interface ${port}`); cmd('ip mtu 1400');
      expect(readOspfConfig(s.device(id)!.running).interfaces.get(port)!.ipMtu).toBe(1400);
      expect(s.cli.exec(session, 'ip mtu 67').error).toBeDefined(); expect(s.cli.exec(session, 'ip mtu 1501').error).toBeDefined();
      cmd('no ip mtu'); expect(readOspfConfig(s.device(id)!.running).interfaces.get(port)?.ipMtu).toBeUndefined(); cmd('exit');
    }
    cmd('interface Tunnel0'); cmd('tunnel key 4294967295'); cmd('keepalive 5 4'); cmd('ipv6 enable'); cmd('ipv6 address 2001:db8:47::1/64'); cmd('end');
    const running = cmd('show running-config').output;
    expect(running).toContain('tunnel key 4294967295'); expect(running).toContain('keepalive 5 4'); expect(running).toContain('ipv6 address 2001:db8:47::1/64');
    cmd('configure terminal'); cmd('interface Tunnel0'); cmd('no tunnel key'); cmd('no keepalive'); cmd('keepalive'); cmd('end');
    expect(cmd('show running-config').output).toContain('keepalive 10 3');
  });
});
