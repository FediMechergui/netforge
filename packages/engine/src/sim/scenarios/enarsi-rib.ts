import type { LabAssertion, ScenarioInfo } from '../../contracts/scenario.js';
import { ccna2FloatingStatic, FLOATING_SERVER } from './ccna2/routing.js';
import { MASK24, MASK32, section, topology } from './kit.js';

const resolver = '203.0.113.9';
const primary = `ip route ${resolver} ${MASK32} 10.0.0.2`;
const reserve = `ip route ${resolver} ${MASK32} 10.0.0.6 40`;
const service = `ip route 198.51.100.0 ${MASK24}`;
const invalid = service + ' 198.51.100.99';
const objectives = ['Restore the preferred resolver', 'Forward through a recursively resolved next hop', 'Verify failover and withdrawal'];
const primaryDown = { shutdown: { device: 'R1', port: 'GigabitEthernet0/1' } };
const serialDown = { shutdown: { device: 'R1', port: 'Serial0/0/0' } };
const serviceRoute: LabAssertion = { kind: 'route', device: 'R1', destination: FLOATING_SERVER,
  network: '198.51.100.0/24', source: 'S', nextHop: resolver, ad: 1 };

export const enarsiRib: ScenarioInfo = {
  name: 'enarsi-rib', title: 'Repair a recursive route to headquarters', category: 'ccnp-lab', labType: 'troubleshoot',
  course: 'Advanced routing and services', topic: 'Route selection and recursion', seed: 514, version: 1, difficulty: 3, estimatedMinutes: 28,
  description: 'Diagnose why a configured service route is missing, correct its recursive next hop and restore a floating backup on the serial circuit.',
  objectives,
  instructions: [
    '## Branch incident', '',
    'PC1 cannot reach the headquarters service at 198.51.100.10. R2 owns loopback 203.0.113.9/32 and already knows the return path. The design routes the whole 198.51.100.0/24 service network through that loopback. R1 has Ethernet next hop 10.0.0.2 and serial next hop 10.0.0.6.',
    'On R1 compare `show running-config`, `show ip route 198.51.100.10` and `show ip route 203.0.113.9`. The service route currently points inside its own destination. The loopback route prefers the serial circuit even while Ethernet is up.',
    'Replace the self-referencing static route with one through the R2 loopback. Correct the route to the loopback so Ethernet wins at distance 5 and serial waits at distance 40. Preserve the return routes on R2. The branch has no default route.',
    'Confirm that PC1 can reach the service. Inspect the two lookups on R1 separately. With Ethernet shut down the service route should keep its logical next hop while the loopback resolves across serial. With both circuits down the service route should withdraw. Check my work tries both failures on a copy of the network.',
  ].join('\n\n'),
  build() {
    const campus = ccna2FloatingStatic.build();
    for (const device of campus.devices) {
      let additions: string[];
      if (device.name === 'R1') additions = [primary + ' 200', reserve, invalid];
      else if (device.name === 'R2') additions = [
        ...section('interface Loopback0', ['ip address ' + resolver + ' ' + MASK32]),
        `ip route 192.168.10.0 ${MASK24} 10.0.0.1`, `ip route 192.168.10.0 ${MASK24} 10.0.0.5 40`,
      ];
      else continue;
      device.config = device.config!.replace(/end\s*$/, [...additions, '!', 'end', ''].join('\n'));
    }
    return topology(514, campus.devices, campus.links, objectives, 'Headquarters loopback 203.0.113.9 can resolve through either branch circuit.', { profile: 'P3' });
  },
  tasks: [
    { id: 'resolver', title: 'Restore the preferred route to the loopback', description: 'R1 selects the Ethernet path to R2’s loopback at distance 5.', points: 30,
      assertions: [{ kind: 'route', device: 'R1', destination: resolver, network: resolver + '/32', source: 'S', ad: 5, iface: 'GigabitEthernet0/1', nextHop: '10.0.0.2' }] },
    { id: 'service', title: 'Resolve and forward the service route', description: 'The service route points through the loopback and forwards bidirectional traffic.', points: 30,
      assertions: [serviceRoute, { kind: 'route', device: 'R1', destination: '203.0.114.12', none: true },
        { kind: 'connectivity', from: 'PC1', to: 'SRV', expect: 'success' }] },
    { id: 'withdraw', title: 'Keep one circuit working and withdraw after both fail', description: 'Verify the remaining candidate, the service next hop and loss of both routes.', points: 40,
      assertions: [
        { kind: 'connectivity', from: 'PC1', to: 'SRV', expect: 'success', after: [primaryDown], then: [
          { kind: 'route', device: 'R1', destination: resolver, network: resolver + '/32', source: 'S', ad: 40, nextHop: '10.0.0.6', iface: 'Serial0/0/0' }, serviceRoute] },
        { kind: 'connectivity', from: 'PC1', to: 'SRV', expect: 'fail', after: [primaryDown, serialDown], then: [
          { kind: 'route', device: 'R1', destination: resolver, none: true }, { kind: 'route', device: 'R1', destination: FLOATING_SERVER, none: true }] },
      ] },
  ],
  solution: { R1: ['no ' + primary + ' 200', primary + ' 5', 'no ' + invalid, service + ' ' + resolver] },
};
