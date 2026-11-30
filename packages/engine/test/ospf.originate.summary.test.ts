import { describe, expect, it } from 'vitest';
import { OSPF_LS_INFINITY } from '../src/core/ospf-spf.js';
import { summaryLsasOf, type SummaryAsbr, type SummaryRoute } from '../src/protocols/ospf/originate.js';

const A0 = '0.0.0.0';
const A1 = '0.0.0.1';
const A2 = '0.0.0.2';
const RID = '2.2.2.2';

const route = (network: string, prefixLen: number, cost: number, area: string, inter = false, hopAreas: string[] = []): SummaryRoute => ({ network, prefixLen, cost, area, inter, hopAreas });
const asbr = (routerId: string, cost: number, area: string, inter = false, hopAreas: string[] = []): SummaryAsbr => ({ routerId, cost, area, inter, hopAreas });
const keysOf = (m: Map<string, unknown>) => [...m.keys()];

describe('ospf.originate.summary: summaryLsasOf (pure)', () => {
  it('§3.1 step 3: the two connected networks, one type 3 each into the other area, metric 1; area 0 first', () => {
    const want = summaryLsasOf(RID, true, [A1, A0], [route('10.0.12.0', 30, 1, A1), route('10.0.23.0', 30, 1, A0)], []);
    expect([...want.entries()].map(([k, b]) => [k, b.type, b.lsid, b.mask, b.metric, b.advRouter])).toEqual([
      ['0.0.0.0|3|10.0.12.0|2.2.2.2', 3, '10.0.12.0', '255.255.255.252', 1, RID],
      ['0.0.0.1|3|10.0.23.0|2.2.2.2', 3, '10.0.23.0', '255.255.255.252', 1, RID],
    ]);
  });

  it('§3.1 step 4: the LANs at metric 2, the type 4 for 3.3.3.3 into area 1 only, type 3s before type 4s', () => {
    const routes = [route('10.0.12.0', 30, 1, A1), route('10.1.0.0', 24, 2, A1, false, [A1]), route('10.0.23.0', 30, 1, A0), route('10.3.0.0', 24, 2, A0, false, [A0])];
    const want = summaryLsasOf(RID, true, [A1, A0], routes, [asbr('3.3.3.3', 1, A0, false, [A0])]);
    expect([...want.entries()].map(([k, b]) => [k, b.metric])).toEqual([
      ['0.0.0.0|3|10.0.12.0|2.2.2.2', 1],
      ['0.0.0.0|3|10.1.0.0|2.2.2.2', 2],
      ['0.0.0.1|3|10.0.23.0|2.2.2.2', 1],
      ['0.0.0.1|3|10.3.0.0|2.2.2.2', 2],
      ['0.0.0.1|4|3.3.3.3|2.2.2.2', 1],
    ]);
    expect(want.get('0.0.0.1|4|3.3.3.3|2.2.2.2')).toEqual({ type: 4, lsid: '3.3.3.3', advRouter: RID, options: 2, mask: '0.0.0.0', metric: 1 });
  });

  it('an inter-area route (or ASBR) is summarised from the backbone into non-backbone areas only, never back into area 0', () => {
    const want = summaryLsasOf(RID, true, [A1, A0, A2], [route('10.8.0.0', 24, 2, A0, true, [A0]), route('10.9.0.0', 24, 2, A1, true, [A1])], [asbr('7.7.7.7', 3, A0, true, [A0]), asbr('8.8.8.8', 3, A1, true, [A1])]);
    expect(keysOf(want)).toEqual(['0.0.0.1|3|10.8.0.0|2.2.2.2', '0.0.0.2|3|10.8.0.0|2.2.2.2', '0.0.0.1|4|7.7.7.7|2.2.2.2', '0.0.0.2|4|7.7.7.7|2.2.2.2']);
  });

  it('no summary of a route whose next hop lies in the target area; none for the router itself as ASBR; none at LSInfinity', () => {
    const want = summaryLsasOf(RID, true, [A1, A0, A2], [route('10.6.0.0', 24, 3, A0, false, [A0, A2]), route('10.7.0.0', 24, OSPF_LS_INFINITY, A0)], [asbr(RID, 0, A0), asbr('5.5.5.5', 2, A1, false, [A2])]);
    expect(keysOf(want)).toEqual(['0.0.0.1|3|10.6.0.0|2.2.2.2', '0.0.0.0|4|5.5.5.5|2.2.2.2']);
  });

  it('Appendix E: two prefixes sharing a network address — the shorter keeps it, the longer sets its host bits', () => {
    const want = summaryLsasOf(RID, true, [A1, A0], [route('10.0.0.0', 24, 2, A1), route('10.0.0.0', 16, 3, A1), route('10.0.0.0', 8, 4, A1)], []);
    expect([...want.entries()].map(([k, b]) => [k, b.lsid, b.mask, b.metric])).toEqual([
      ['0.0.0.0|3|10.0.0.0|2.2.2.2', '10.0.0.0', '255.0.0.0', 4],
      ['0.0.0.0|3|10.0.255.255|2.2.2.2', '10.0.255.255', '255.255.0.0', 3],
      ['0.0.0.0|3|10.0.0.255|2.2.2.2', '10.0.0.255', '255.255.255.0', 2],
    ]);
  });

  it('not an ABR (D7), or no backbone among the areas: no summaries', () => {
    const routes = [route('10.0.12.0', 30, 1, A1), route('10.0.23.0', 30, 1, A0)];
    expect(summaryLsasOf(RID, false, [A1, A0], routes, []).size).toBe(0);
    expect(summaryLsasOf(RID, true, [A1, A2], [route('10.0.12.0', 30, 1, A1), route('10.0.23.0', 30, 1, A2)], []).size).toBe(0);
    expect(summaryLsasOf(RID, true, [A0], routes, []).size).toBe(0);
  });

  it('does not overwrite a prefix when its host-bit ID is another advertised host route', () => {
    const routes = [route('10.0.0.0', 24, 2, A1), route('10.0.0.0', 25, 3, A1), route('10.0.0.127', 32, 4, A1)];
    const result = summaryLsasOf(RID, true, [A1, A0], routes, []);
    expect(result.size).toBe(3);
    expect([...result.values()].map((r) => [r.lsid, r.mask, r.metric])).toEqual([
      ['10.0.0.0', '255.255.255.0', 2], ['10.0.0.126', '255.255.255.128', 3], ['10.0.0.127', '255.255.255.255', 4],
    ]);
    expect(summaryLsasOf(RID, true, [A0, A1], [...routes].reverse(), [])).toEqual(result);
  });

  it('preserves reachability when a /31 and both of its host routes exhaust the two possible IDs', () => {
    const result = summaryLsasOf(RID, true, [A0, A1], [route('10.0.0.0', 31, 2, A1), route('10.0.0.0', 32, 3, A1), route('10.0.0.1', 32, 4, A1)], []);
    expect([...result.values()].map((r) => [r.lsid, r.mask, r.metric])).toEqual([
      ['10.0.0.0', '255.255.255.255', 3], ['10.0.0.1', '255.255.255.255', 4],
    ]);
  });

  it('never discards a broader route that is not fully covered when a nested /31 exhausts its IDs', () => {
    const routes = [route('10.0.0.0', 8, 1, A1), route('10.0.0.0', 31, 2, A1), route('10.0.0.0', 32, 3, A1), route('10.0.0.1', 32, 4, A1)];
    const result = summaryLsasOf(RID, true, [A0, A1], routes, []);
    expect([...result.values()].map((r) => [r.lsid, r.mask, r.metric])).toEqual([
      ['10.255.255.255', '255.0.0.0', 1], ['10.0.0.0', '255.255.255.255', 3], ['10.0.0.1', '255.255.255.255', 4],
    ]);
    expect(summaryLsasOf(RID, true, [A1, A0], [...routes].reverse(), [])).toEqual(result);
  });
});
