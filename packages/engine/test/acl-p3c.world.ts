import { SEC } from '../src/contracts/time.js';
import { configText, section } from '../src/sim/scenarios/kit.js';
import { createStagedSimulation } from './staged.world.js';
import { INJECTOR_HOST_TYPE, withInjector } from './inject.js';

export const ACL_HOST = 'GigabitEthernet0', ACL_IN = 'GigabitEthernet0/0', ACL_OUT = 'GigabitEthernet0/1';
export function aclTrafficWorld() {
  const sim = createStagedSimulation({ seed: 3311, stage: 'P3c', factories: withInjector() });
  sim.addDevice({ id: 'r', name: 'R1', type: 'router.nf2911', startupConfig: configText([
    ['hostname R1'], ['ipv6 unicast-routing'],
    section(`interface ${ACL_IN}`, ['ip address 192.168.10.1 255.255.255.0', 'ipv6 address 2001:db8:10::1/64', 'no shutdown']),
    section(`interface ${ACL_OUT}`, ['ip address 192.168.20.1 255.255.255.0', 'ipv6 address 2001:db8:20::1/64', 'no shutdown']),
  ]) });
  sim.addDevice({ id: 'sw', name: 'SW', type: 'switch.nfc2960', startupConfig: configText([
    ['hostname SW'], ...[1, 2, 3, 4].map((n) => section(`interface FastEthernet0/${n}`, ['spanning-tree portfast'])),
  ]) });
  for (const [id, name, net, host] of [['pc1', 'PC1', 10, 10], ['pc2', 'PC2', 10, 11], ['srv', 'SRV', 20, 100]] as const) {
    sim.addDevice({ id, name, type: id === 'srv' ? 'server.nfserver' : 'pc.nfpc', startupConfig: configText([
      [`hostname ${name}`], section(`interface ${ACL_HOST}`, [`ip address 192.168.${net}.${host} 255.255.255.0`, `ipv6 address 2001:db8:${net}::${host}/64`]),
      [`ip default-gateway 192.168.${net}.1`], [`ipv6 route ::/0 2001:db8:${net}::1`], ...(id === 'srv' ? [['ip http server']] : []),
    ]) });
  }
  sim.addDevice({ id: 'inj', name: 'INJ', type: INJECTOR_HOST_TYPE });
  for (const [id, port] of [['pc1', 1], ['pc2', 2], ['inj', 3]] as const) {
    sim.addLink({ a: { device: id, port: ACL_HOST }, b: { device: 'sw', port: `FastEthernet0/${port}` } });
  }
  sim.addLink({ a: { device: 'r', port: ACL_IN }, b: { device: 'sw', port: 'FastEthernet0/4' } });
  sim.addLink({ a: { device: 'r', port: ACL_OUT }, b: { device: 'srv', port: ACL_HOST } });
  sim.runFor(100 * SEC);
  return sim;
}
