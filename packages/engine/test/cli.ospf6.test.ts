import { describe, expect, it } from 'vitest';
import { CLI_MESSAGES } from '../src/contracts/cli.js';
import { SEC } from '../src/contracts/time.js';
import { readOspf6Config } from '../src/protocols/ospf/config-v6.js';
import { createOspfv3 } from '../src/protocols/ospfv3.js';
import { createStagedSimulation } from './staged.world.js';
import { ROUTE6_CODES_LEGEND } from '../src/cli/handlers/ipv6.js';

function world() {
  const sim = createStagedSimulation({ seed: 6, stage: 'P3c', factories: { ospfv3: createOspfv3 } });
  const device = sim.addDevice({ id: 'r1', type: 'router.nf2911', name: 'R1' });
  sim.runFor(60 * SEC);
  const session = sim.cli.open(device, 'console'); sim.cli.exec(session, 'enable');
  const exec = (line: string) => sim.cli.exec(session, line);
  const command = (line: string) => { const result = exec(line); expect(result.error, `${line}: ${result.output}`).toBeUndefined(); return result; };
  const config = () => readOspf6Config(sim.device(device)!.running);
  return { sim, device, session, exec, command, config };
}

describe('OSPFv3 console configuration and verification', () => {
  it('requires unicast routing, enters its own mode, validates values and keeps only one process', () => {
    const w = world();
    expect(w.command('show ipv6 route').output.split('\n')[0]).toBe(ROUTE6_CODES_LEGEND);
    expect(w.command('show ipv6 ospf').output).toBe('No OSPFv3 process is configured.');
    w.command('configure terminal');
    expect(w.exec('ipv6 router ospf 1').output).toContain(CLI_MESSAGES.ospf6NeedsUnicastRouting);
    w.command('ipv6 unicast-routing');
    expect(w.command('ipv6 router ospf 1')).toMatchObject({ mode: 'config-rtr', prompt: 'R1(config-rtr)#' });
    expect(w.exec('router-id 0.0.0.0').output).toContain('cannot be a router ID');
    w.command('router-id 1.1.1.1'); w.command('auto-cost reference-bandwidth 1000'); w.command('maximum-paths 2');
    expect(w.exec('maximum-paths 5').error).toBeDefined();
    expect(w.exec('ipv6 router ospf 2').output).toContain(CLI_MESSAGES.ospf6OneProcess.replaceAll('{pid}', '1'));
    expect(w.config().process).toMatchObject({ pid: 1, routerId: '1.1.1.1', referenceBandwidthMbps: 1000, maximumPaths: 2 });
    w.command('end');
    expect(w.command('show ipv6 route').output).toContain('OSPFv3 codes: O - intra-area, OI - inter-area, OE2 - external type 2');
  });

  it('stores and clears passive exceptions and every interface setting through their canonical slots', () => {
    const w = world();
    for (const line of ['configure terminal', 'ipv6 unicast-routing', 'ipv6 router ospf 1', 'router-id 1.1.1.1', 'passive-interface default', 'no passive-interface gi0/0']) w.command(line);
    expect(w.config().process).toMatchObject({ passiveDefault: true, notPassive: ['GigabitEthernet0/0'] });
    expect(w.exec('no passive-interface').error).toBeDefined();
    expect(w.config().process).toMatchObject({ passiveDefault: true, notPassive: ['GigabitEthernet0/0'] });
    w.command('no passive-interface default');
    expect(w.config().process).toMatchObject({ passiveDefault: false, notPassive: [] });
    w.command('passive-interface gi0/1'); w.command('no passive-interface gi0/1');
    expect(w.config().process).toMatchObject({ passive: [], notPassive: [] });
    w.command('interface gi0/0');
    for (const line of ['ipv6 address 2001:db8::1/64', 'ipv6 ospf 1 area 10', 'ipv6 ospf cost 12', 'ipv6 ospf priority 0', 'ipv6 ospf hello-interval 2', 'ipv6 ospf dead-interval 8', 'ipv6 ospf network point-to-point']) w.command(line);
    expect(w.config().interfaces.get('GigabitEthernet0/0')).toMatchObject({ area: { pid: 1, area: '0.0.0.10' }, cost: 12, priority: 0, helloS: 2, deadS: 8, networkType: 'point-to-point' });
    expect(w.exec('ipv6 ospf priority 256').error).toBeDefined();
    w.command('no ipv6 ospf 1 area 0.0.0.10');
    expect(w.config().interfaces.get('GigabitEthernet0/0')?.area).toBeUndefined();
    for (const setting of ['cost', 'priority', 'hello-interval', 'dead-interval', 'network']) w.command(`no ipv6 ospf ${setting}`);
    expect(w.config().interfaces.get('GigabitEthernet0/0')).toBeUndefined();
  });

  it('applies router-ID changes only on a confirmed restart and exposes every debug category', () => {
    const w = world();
    for (const line of ['configure terminal', 'ipv6 unicast-routing', 'ipv6 router ospf 1', 'router-id 1.1.1.1']) w.command(line);
    w.sim.runFor(SEC);
    expect(w.command('router-id 9.9.9.9').output).toContain('clear ipv6 ospf process');
    w.command('end');
    expect(w.command('show ipv6 ospf').output).toContain('router ID 1.1.1.1');
    w.command('clear ipv6 ospf process'); w.command('no');
    expect(w.command('show ipv6 ospf').output).toContain('router ID 1.1.1.1');
    w.command('clear ipv6 ospf process'); w.command('yes'); w.sim.runFor(SEC);
    expect(w.command('show ipv6 protocols').output).toContain('router ID 9.9.9.9');
    for (const category of ['adj', 'hello', 'flood', 'spf', 'packet']) { w.command(`debug ipv6 ospf ${category}`); w.command(`no debug ipv6 ospf ${category}`); }
    for (const line of ['show ipv6 ospf neighbor', 'show ipv6 ospf neighbor detail', 'show ipv6 ospf interface', 'show ipv6 ospf interface brief', 'show ipv6 ospf interface gi0/0', 'show ipv6 ospf database router', 'show ipv6 ospf database network', 'show ipv6 ospf database link', 'show ipv6 ospf database prefix', 'show ipv6 ospf database inter-area router', 'show ipv6 ospf database external']) w.command(line);
    w.command('configure terminal'); w.command('no ipv6 router ospf 1'); w.command('end');
    expect(w.command('show ipv6 route').output).not.toContain('OSPFv3 codes:');
  });
});
