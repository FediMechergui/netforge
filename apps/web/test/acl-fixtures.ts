import type { AclListView } from '@netforge/engine';
import { device, port, snapshot } from './canvas-fixtures';

export function aclNetwork() {
  const router = device('r', 0, 0, [], { kind: 'router', tables: { cam: [], arp: [], rib: [
    { key: 'staff', network: '192.0.2.0', prefixLen: 24, source: 'C', ad: 0, metric: 0, iface: 'Gi0/0', updatedAt: 0 },
    { key: 'servers', network: '198.51.100.0', prefixLen: 24, source: 'C', ad: 0, metric: 0, iface: 'Gi0/1', updatedAt: 0 },
    { key: 'guest', network: '203.0.113.0', prefixLen: 24, source: 'C', ad: 0, metric: 0, iface: 'Gi0/2', updatedAt: 0 },
  ] } });
  const host = (name: string, address: string) => device(name, 0, 0, [port('eth0', { operUp: true, l3: { ipv4: { address, prefixLen: 24 } } })], { hostPorts: ['eth0'] });
  return { router, host, world: snapshot([router, host('staff', '192.0.2.10'), host('server', '198.51.100.20'), host('guest', '203.0.113.30')]) };
}

export function standardAcl(): AclListView {
  return { name: 'STAFF', family: 4, type: 'standard', bindings: [{ device: 'r', iface: 'Gi0/0', dir: 'in' }], entries: [
    { seq: 10, text: 'deny host 192.0.2.10', matches: 0 }, { seq: 20, text: 'permit any', matches: 0 },
    { seq: null, text: 'deny any', implicit: 'deny', matches: 0 },
  ] };
}
