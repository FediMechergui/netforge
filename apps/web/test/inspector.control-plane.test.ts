import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {describe, expect, it} from 'vitest';
import type {ControlPlaneView} from '@netforge/engine';
import {comparePolicy, ProtectionPanel} from '../src/inspector/ManagementProtection';

function policy(multiple: number, revision = 1): ControlPlaneView {
  return {policy:'GUARD', revision, classes:[{name:'STATUS', rateBps:8000, burstBytes:1500,
    matched:10*multiple, bytes:5000*multiple, conform:3*multiple, exceed:7*multiple, dropped:7*multiple, marked:0}]};
}

describe('Control plane inspection', () => {
  it('compares every class counter without altering either snapshot', () => {
    const start = policy(2), end = policy(3);
    expect(comparePolicy(end, start)).toEqual(policy(1).classes);
    expect(start).toEqual(policy(2));
    expect(end).toEqual(policy(3));
  });
  it('does not attribute older counters to a new attachment or display negative changes', () => {
    expect(comparePolicy(policy(2, 5), policy(1))).toBeUndefined();
    expect(comparePolicy(policy(1), policy(2))).toBeUndefined();
    const changed = policy(3);
    changed.classes[0]!.rateBps = 24000;
    expect(comparePolicy(changed, policy(1))).toBeUndefined();
  });
  it('labels accepted and dropped packets separately from token bucket decisions and reports quiet time', () => {
    const current = policy(1);
    current.classes[0]!.dropped = 0;
    const html = renderToStaticMarkup(createElement(ProtectionPanel, {device:'EDGE',policy:current,
      guard:{block:20,attempts:2,window:20,except:'11',blocks:1,refused:1,quiet:true,remaining:15,failures:0}}));
    expect(html).toContain('10 accepted');
    expect(html).toContain('0 dropped');
    expect(html).toContain('7 exceed');
    expect(html).toContain('Quiet · 15 s left');
    expect(html).toContain('ACL 11');
  });
});
