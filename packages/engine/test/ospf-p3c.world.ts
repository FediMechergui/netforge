import { SEC } from '../src/contracts/time.js';
import { createOspfv3 } from '../src/protocols/ospfv3.js';
import { createStagedSimulation } from './staged.world.js';
import { GI0, GI1, SE0, addRouter, iface, startup } from './ospf.harness.js';

/** The P3 acceptance triangle, with the same costs and a parallel IPv6 address family. */
export function dualOspfTriangle(seed = 63, options: { broadcast?: boolean; hello?: number } = {}) {
  const sim = createStagedSimulation({ seed, stage: 'P3c', factories: { ospfv3: createOspfv3 } });
  const interfaces = [
    [[GI0, '12', '1'], [GI1, '1', '1'], [SE0, '13', '1']],
    [[GI0, '12', '2'], [GI1, '23', '1']],
    [[GI0, '23', '2'], [GI1, '3', '1'], [SE0, '13', '2']],
  ] as const;
  for (const n of [1, 2, 3]) {
    const ports = interfaces[n - 1]!;
    addRouter(sim, `r${n}`, `R${n}`, [
      ['ipv6 unicast-routing'],
      ...ports.map(([port, net, host]) => {
        const lan = net === '1' || net === '3';
        const v4 = lan ? `10.${net}.0.${host}` : `10.0.${net}.${host}`;
        return iface(port, v4, lan ? '255.255.255.0' : '255.255.255.252', [
          `ipv6 address 2001:db8:${net}::${host}/64`, 'ipv6 ospf 1 area 0',
          ...(!lan ? [`ip ospf network ${net === '12' && options.broadcast ? 'broadcast' : 'point-to-point'}`, `ipv6 ospf network ${net === '12' && options.broadcast ? 'broadcast' : 'point-to-point'}`] : []),
          ...(!lan && options.hello !== undefined ? [`ip ospf hello-interval ${options.hello}`, `ip ospf dead-interval ${options.hello * 4}`, `ipv6 ospf hello-interval ${options.hello}`, `ipv6 ospf dead-interval ${options.hello * 4}`] : []),
          ...(port === SE0 && n === 1 ? ['clock rate 64000'] : []),
        ]);
      }),
      ['router ospf 1', ` router-id ${n}.${n}.${n}.${n}`, ' network 10.0.0.0 0.255.255.255 area 0', ...(n === 2 ? [] : [` passive-interface ${GI1}`])],
      ['ipv6 router ospf 1', ` router-id ${n}.${n}.${n}.${n}`, ...(n === 2 ? [] : [` passive-interface ${GI1}`])],
    ]);
  }
  if (options.broadcast) sim.addDevice({ id: 'sw12', name: 'SW12', type: 'switch.nfc2960', startupConfig: startup([
    ['interface FastEthernet0/1', ' spanning-tree portfast'], ['interface FastEthernet0/2', ' spanning-tree portfast'],
  ]) });
  for (const n of [1, 3]) {
    sim.addDevice({ id: `pc${n}`, name: `PC${n}`, type: 'pc.nfpc', startupConfig: startup([
      [`hostname PC${n}`], ['interface GigabitEthernet0', ` ip address 10.${n}.0.10 255.255.255.0`, ` ipv6 address 2001:db8:${n}::10/64`],
      [`ip default-gateway 10.${n}.0.1`], [`ipv6 route ::/0 2001:db8:${n}::1`],
    ]) });
    sim.addLink({ id: `lan${n}`, a: { device: `pc${n}`, port: 'GigabitEthernet0' }, b: { device: `r${n}`, port: GI1 } });
  }
  sim.addLink({ id: 'serial', a: { device: 'r1', port: SE0 }, b: { device: 'r3', port: SE0 }, media: 'serial-dce' });
  sim.runFor(100 * SEC); sim.runToIdle();
  return { sim, plug: () => {
    const l12 = sim.addLink({ id: '12', a: { device: 'r1', port: GI0 }, b: options.broadcast ? { device: 'sw12', port: 'FastEthernet0/1' } : { device: 'r2', port: GI0 } });
    if (options.broadcast) sim.addLink({ id: 'sw12-r2', a: { device: 'sw12', port: 'FastEthernet0/2' }, b: { device: 'r2', port: GI0 } });
    sim.addLink({ id: '23', a: { device: 'r2', port: GI1 }, b: { device: 'r3', port: GI0 } });
    return l12;
  } };
}
