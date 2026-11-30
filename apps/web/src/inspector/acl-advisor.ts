import type { AclListView, DeviceSnapshot, SimSnapshot } from '@netforge/engine';
import { aclPlacementFindings, routeEgress } from '@netforge/engine/pure';
import { aclDraft, aclDraftText } from './acl-tester';
import { aclSnapshotContext } from './acl-context';

export const ACL_PREVIEW_HOST_LIMIT = 50;

/** One active address per host. Return routes infer the ingress; this is explicitly a static approximation. */
export function aclPreviewHosts(world: Pick<SimSnapshot, 'devices'>, router: DeviceSnapshot) {
  const hosts = world.devices.filter((device) => device.id !== router.id && device.hostPorts.length > 0 && device.booted)
    .flatMap((device) => {
      const address = device.ports.find((port) => device.hostPorts.includes(port.id) && port.operUp && port.l3.ipv4 !== undefined)?.l3.ipv4?.address;
      if (address === undefined) return [];
      const iface = routeEgress(router.tables.rib, address);
      return iface === undefined ? [] : [{ label: device.name, address, iface }];
    });
  return { hosts: hosts.slice(0, ACL_PREVIEW_HOST_LIMIT), omitted: Math.max(0, hosts.length - ACL_PREVIEW_HOST_LIMIT) };
}

export function aclAdvisor(view: AclListView, router: DeviceSnapshot, world: Pick<SimSnapshot, 'devices'> & Partial<Pick<SimSnapshot, 'now'>>) {
  const list = aclDraft(view, aclDraftText(view));
  if (list.type === 'ipv6' || list.entries.length === 0) return [];
  const { hosts } = aclPreviewHosts(world, router);
  return view.bindings.filter((binding) => binding.iface !== 'vty').flatMap((binding) => aclPlacementFindings({
    list, iface: binding.iface, dir: binding.dir, context: aclSnapshotContext(router, world.now),
    sources: hosts.map((host) => ({ ...host, ingress: host.iface })),
    destinations: hosts.map((host) => ({ ...host, egress: host.iface })),
  }));
}
