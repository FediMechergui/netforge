import { describe, expect, it } from 'vitest';
import { aclImpactPreview } from '../src/inspector/acl-impact';
import { aclDraftText } from '../src/inspector/acl-tester';
import { aclNetwork, standardAcl } from './acl-fixtures';
import { NF_WORLD_EPOCH_UNIX_MS } from '@netforge/engine/contracts';

describe('bounded static ACL impact preview', () => {
  it('evaluates scheduled draft changes at the displayed clock and respects schedule edits', () => {
    const { router, world } = aclNetwork();
    router.runningConfig = 'time-range OFFICE\n periodic weekdays 08:00 to 09:00\n!\n';
    router.clock = { source: 'user', baseUnixMs: NF_WORLD_EPOCH_UNIX_MS, baseAt: world.now, tzOffsetMin: 0 };
    const list = { ...standardAcl(), type: 'extended' as const, entries: [{ seq: 10, text: 'deny ip any any', matches: 0 }] };
    const draft = '10 permit ip any any time-range OFFICE\n20 deny ip any any';
    expect(aclImpactPreview(list, draft, router, world).changes).toHaveLength(6);
    expect(aclImpactPreview(list, draft, router, { ...world, now: world.now + 3600e9 }).changes).toEqual([]);
    router.runningConfig = '';
    expect(aclImpactPreview(list, draft, router, world).changes).toEqual([]);
  });
  it('reports only changed representative flows that cross the bound interface', () => {
    const { router, world } = aclNetwork(), list = standardAcl();
    const before = JSON.stringify(world);
    const preview = aclImpactPreview(list, '10 permit any', router, world);
    expect(preview.tested).toBe(6);
    expect(preview.changes).toHaveLength(6);
    expect(new Set(preview.changes.map((flow) => flow.source))).toEqual(new Set(['STAFF']));
    expect(new Set(preview.changes.map((flow) => flow.destination))).toEqual(new Set(['SERVER', 'GUEST']));
    expect(preview.changes.every((flow) => flow.before === 'deny' && flow.after === 'permit')).toBe(true);
    expect(aclImpactPreview(list, aclDraftText(list), router, world).changes).toEqual([]);
    expect(JSON.stringify(world)).toBe(before);
  });
  it('treats an empty draft as inactive and excludes VTY-only bindings', () => {
    const { router, world } = aclNetwork(), list = standardAcl();
    expect(aclImpactPreview(list, '', router, world).changes).toHaveLength(6);
    expect(aclImpactPreview({ ...list, bindings: [{ device: 'r', iface: 'vty', dir: 'in' }] }, '', router, world).tested).toBe(0);
    expect(() => aclImpactPreview(list, 'no valid rule', router, world)).toThrow('invalid');
  });
});
