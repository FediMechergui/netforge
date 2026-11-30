import { parseConfigText } from '../src/cli/config-ast.js';
import { describe, expect, it } from 'vitest';
import { SEC } from '../src/contracts/time.js';
import { readOspfConfig } from '../src/protocols/ospf/config.js';
import { createOspf } from '../src/protocols/ospf.js';
import { createStagedSimulation } from './staged.world.js';
import { addRouter, GI0, iface, ospfRoutes, nbrRows } from './ospf.harness.js';

describe('OSPF authentication through console commands', () => {
  it('supports area defaults, interface overrides, independent MD5 keys and authenticated adjacency', () => {
    const sim = createStagedSimulation({ seed: 5, stage: 'P3c', factories: { ospf: createOspf } });
    for (const n of [1, 2]) addRouter(sim, `r${n}`, `R${n}`, [
      iface(GI0, `10.0.12.${n}`, '255.255.255.0', ['ip ospf network point-to-point']),
      [`interface Loopback0`, ` ip address 10.${n}.0.1 255.255.255.0`],
      ['router ospf 1', ` router-id ${n}.${n}.${n}.${n}`, ' network 10.0.12.0 0.0.0.255 area 0', ` network 10.${n}.0.0 0.0.0.255 area 0`],
    ]);
    sim.addLink({ a: { device: 'r1', port: GI0 }, b: { device: 'r2', port: GI0 } }); sim.runFor(100 * SEC);
    const sessions = [1, 2].map((n) => sim.cli.open(`r${n}`, 'console'));
    const command = (n: number, line: string) => { const out = sim.cli.exec(sessions[n - 1]!, line); expect(out.error, `${line}: ${out.output}`).toBeUndefined(); return out; };
    for (const n of [1, 2]) for (const line of ['enable', 'configure terminal', 'router ospf 1', 'area 0 authentication message-digest', 'area 0.0.0.0 authentication message-digest', 'exit', `interface ${GI0}`, 'ip ospf message-digest-key 7 md5 shared seven', 'ip ospf message-digest-key 8 md5 shared eight', 'end']) command(n, line);
    for (const n of [1, 2]) {
      for (const line of ['configure terminal', `interface ${GI0}`, 'ip ospf message-digest-key 8 md5 shared  eight', 'end']) command(n, line);
      const imported = parseConfigText(command(n, 'show running-config').output);
      expect(readOspfConfig(imported).interfaces.get(GI0)!.md5Keys).toEqual([{ id: 7, key: 'shared seven' }, { id: 8, key: 'shared  eight' }]);
      command(n, 'configure terminal'); command(n, 'service password-encryption'); command(n, 'end');
      const encrypted = command(n, 'show running-config').output;
      expect(encrypted).toContain('message-digest-key 8 md5 nf7 ');
      expect(encrypted).not.toContain('shared');
      expect(readOspfConfig(parseConfigText(encrypted)).interfaces.get(GI0)!.md5Keys).toEqual([{ id: 7, key: 'shared seven' }, { id: 8, key: 'shared  eight' }]);
    }
    sim.runFor(60 * SEC);
    expect(nbrRows(sim, 'r1')[0]!.state).toBe('full');
    expect(ospfRoutes(sim, 'r1').some((r) => r.network === '10.2.0.1')).toBe(true);
    let cfg = readOspfConfig(sim.device('r1')!.running);
    expect(cfg.process!.areaAuth).toEqual([{ area: '0.0.0.0', mode: 'md5' }]);
    expect(cfg.interfaces.get(GI0)!.md5Keys).toEqual([{ id: 7, key: 'shared seven' }, { id: 8, key: 'shared  eight' }]);
    for (const line of ['configure terminal', `interface ${GI0}`, 'no ip ospf message-digest-key 7', 'ip ospf authentication null', 'ip ospf authentication-key plain key', 'ip ospf mtu-ignore', 'end']) command(1, line);
    cfg = readOspfConfig(sim.device('r1')!.running);
    expect(cfg.interfaces.get(GI0)).toMatchObject({ authentication: 'null', authKey: 'plain key', mtuIgnore: true, md5Keys: [{ id: 8, key: 'shared  eight' }] });
    for (const line of ['configure terminal', `interface ${GI0}`, 'no ip ospf authentication', 'no ip ospf authentication-key', 'no ip ospf mtu-ignore', 'exit', 'router ospf 1', 'no area 0 authentication', 'end']) command(1, line);
    cfg = readOspfConfig(sim.device('r1')!.running);
    expect(cfg.process!.areaAuth).toBeUndefined();
    expect(cfg.interfaces.get(GI0)!.authentication).toBeUndefined(); expect(cfg.interfaces.get(GI0)!.mtuIgnore).toBeUndefined();
  });
});
