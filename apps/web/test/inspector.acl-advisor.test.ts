import { describe, expect, it } from 'vitest';
import { aclAdvisor, aclPreviewHosts } from '../src/inspector/acl-advisor';
import { aclNetwork, standardAcl } from './acl-fixtures';

describe('placement advice from the displayed routing snapshot', () => {
  it('includes remote destinations reached through recursive static routes', () => {
    const { router, world } = aclNetwork();
    router.tables.rib = router.tables.rib.map((r) => r.key === 'servers' ? { ...r, source: 'S', nextHop: '203.0.113.1', iface: undefined } : r);
    expect(aclPreviewHosts(world, router).hosts.find((h) => h.label === 'SERVER')).toMatchObject({ iface: 'Gi0/2' });
    expect(aclAdvisor(standardAcl(), router, world)[0]?.destinations).toEqual(['SERVER', 'GUEST']);
  });
  it('names destinations cut by a standard list near the source and clears the warning near the destination', () => {
    const { router, world } = aclNetwork(), list = standardAcl();
    expect(aclAdvisor(list, router, world)).toEqual([expect.objectContaining({ code: 'standard-near-source', sources: ['STAFF'], destinations: ['SERVER', 'GUEST'] })]);
    expect(aclAdvisor({ ...list, bindings: [{ device: 'r', iface: 'Gi0/1', dir: 'out' }] }, router, world)).toEqual([]);
  });
  it('does not infer routes for disconnected hosts and bounds host sampling at 50', () => {
    const { router, world, host } = aclNetwork();
    world.devices.push(host('unrouted', '10.10.10.10'));
    expect(aclPreviewHosts(world, router).hosts).toHaveLength(3);
    for (let i = 40; i < 95; i++) world.devices.push(host(`staff-${i}`, `192.0.2.${i}`));
    expect(aclPreviewHosts(world, router)).toMatchObject({ hosts: expect.any(Array), omitted: 8 });
    expect(aclPreviewHosts(world, router).hosts).toHaveLength(50);
  });
});
