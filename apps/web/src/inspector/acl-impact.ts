import type { AclListView, DeviceSnapshot, SimSnapshot } from '@netforge/engine';
import { evaluateAcl } from '@netforge/engine/pure';
import { aclPreviewHosts } from './acl-advisor';
import { aclDraft, aclDraftText } from './acl-tester';
import { aclSnapshotContext } from './acl-context';

/** Compare representative ICMP, DNS and HTTPS flows that cross this list's interface bindings. */
export function aclImpactPreview(view: AclListView, draftText: string, router: DeviceSnapshot, world: Pick<SimSnapshot, 'devices'> & Partial<Pick<SimSnapshot, 'now'>>) {
  const before = aclDraft(view, aclDraftText(view)), after = aclDraft(view, draftText);
  if (before.type === 'ipv6' || after.type === 'ipv6') throw new Error('The host-pair preview uses IPv4 routes. Use the packet tester for IPv6.');
  const { hosts, omitted } = aclPreviewHosts(world, router);
  const context = aclSnapshotContext(router, world.now);
  const changes: { source: string; destination: string; service: string; before: string; after: string }[] = [];
  let tested = 0;
  for (const source of hosts) for (const destination of hosts) {
    if (source === destination || source.iface === destination.iface) continue;
    if (!view.bindings.some((binding) => binding.iface !== 'vty' && (binding.dir === 'in' ? source.iface : destination.iface) === binding.iface)) continue;
    for (const service of [{ label: 'ICMP echo', proto: 1, icmpType: 8, icmpCode: 0 }, { label: 'DNS', proto: 17, srcPort: 49152, dstPort: 53 }, { label: 'HTTPS', proto: 6, srcPort: 49152, dstPort: 443, tcpFlags: 2 }]) {
      const tuple = { family: 4 as const, src: source.address, dst: destination.address, ...service };
      const oldDecision = before.entries.length === 0 ? 'permit' : evaluateAcl(before, tuple, context).action;
      const newDecision = after.entries.length === 0 ? 'permit' : evaluateAcl(after, tuple, context).action;
      tested++;
      if (oldDecision !== newDecision) changes.push({ source: source.label, destination: destination.label, service: service.label, before: oldDecision, after: newDecision });
    }
  }
  return { changes, tested, hosts: hosts.length, omitted };
}
