import { describe, expect, it } from 'vitest';
import { SEC } from '../src/contracts/time.js';
import { addRouter, GI0, GI1, iface, ospfWorld } from './ospf.harness.js';

describe('Multi-area OSPF console verification', () => {
  it('shows actual type-3/type-4 LSAs and computes reachable border-router paths', () => {
    const s = ospfWorld();
    addRouter(s, 'r1', 'R1', [iface(GI0, '10.0.12.1', '255.255.255.252', ['ip ospf network point-to-point']), ['router ospf 1', ' router-id 1.1.1.1', ' network 10.0.12.0 0.0.0.3 area 1']]);
    addRouter(s, 'r2', 'R2', [iface(GI0, '10.0.12.2', '255.255.255.252', ['ip ospf network point-to-point']), iface(GI1, '10.0.23.1', '255.255.255.252', ['ip ospf network point-to-point']), ['router ospf 1', ' router-id 2.2.2.2', ' network 10.0.12.0 0.0.0.3 area 1', ' network 10.0.23.0 0.0.0.3 area 0']]);
    addRouter(s, 'r3', 'R3', [iface(GI0, '10.0.23.2', '255.255.255.252', ['ip ospf network point-to-point']), ['router ospf 1', ' router-id 3.3.3.3', ' network 10.0.23.0 0.0.0.3 area 0', ' default-information originate always']]);
    s.addLink({ a: { device: 'r1', port: GI0 }, b: { device: 'r2', port: GI0 } });
    s.addLink({ a: { device: 'r2', port: GI1 }, b: { device: 'r3', port: GI0 } }); s.runFor(120 * SEC);
    const session = s.cli.open('r1', 'console'); s.cli.exec(session, 'enable');
    const show = (line: string) => { const out = s.cli.exec(session, line); expect(out.error, out.output).toBeUndefined(); return out.output; };
    expect(show('show ip ospf database summary')).toContain('10.0.23.0');
    expect(show('show ip ospf database summary')).toContain('inter-area metric 1');
    expect(show('show ip ospf database asbr-summary')).toContain('AS boundary router 3.3.3.3');
    const borders = show('show ip ospf border-routers');
    expect(borders).toContain('2.2.2.2'); expect(borders).toContain('ABR');
    expect(borders).toContain('3.3.3.3'); expect(borders).toContain('ASBR'); expect(borders).toContain('inter-area');
    expect(borders).toContain('10.0.12.2');
    expect(show('show ip ospf database summary self-originate')).toContain('holds no LSA of this kind');
  });
});
