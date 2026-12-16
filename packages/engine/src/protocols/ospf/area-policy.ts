/** OSPFv2 type-3 policy. Only the ABR computes these advertisements after SPF. */
import { isIpv4, maskToPrefixLen, networkOf, type Ipv4Address } from '../../contracts/addr.js';
import type { ConfigNode } from '../../contracts/config.js';
import { routeKey, type OspfAreaId } from '../../contracts/tables.js';
import { OSPF_BACKBONE_AREA, OSPF_LS_INFINITY } from '../../core/ospf-spf.js';
import { evaluatePrefixList, prefixCovers, readPrefixLists, validPrefixListName, type Ipv4Prefix, type PrefixRule } from '../../core/prefix-list.js';
import { parseNssa, parseStaticPolicy, type NssaOptions, type StaticPolicy } from './external-policy.js';
import { parseOspfArea } from './config.js';
import type { SummaryRoute } from './originate.js';

export interface AreaRange extends Ipv4Prefix {
  readonly area: OspfAreaId;
  readonly advertise: boolean;
  readonly cost?: number;
}
export interface AreaFilter {
  readonly area: OspfAreaId;
  readonly direction: 'in' | 'out';
  readonly list: string;
  readonly rules: readonly PrefixRule[];
}
export interface StubArea {
  readonly area: OspfAreaId;
  readonly noSummary: boolean;
  readonly defaultCost: number;
  /** NSSA and ordinary stub areas both exclude types 4 and 5. */
  readonly nssa?: NssaOptions;
}
export interface AreaPolicy {
  readonly ranges: readonly AreaRange[];
  readonly filters: readonly AreaFilter[];
  readonly stubs?: readonly StubArea[];
  readonly redistributeStatic?: StaticPolicy;
}

export const stubOf = (policy: AreaPolicy | undefined, area: OspfAreaId) => policy?.stubs?.find(stub => stub.area === area);

export function parseAreaRange(area: OspfAreaId, address: Ipv4Address, mask: Ipv4Address, options: readonly string[]): AreaRange | undefined {
  if (!isIpv4(address) || !isIpv4(mask)) return undefined;
  const prefixLen = maskToPrefixLen(mask);
  if (prefixLen === null || networkOf(address, prefixLen) !== address) return undefined;
  const advertise = options[0] !== 'not-advertise';
  const tail = options[0] === 'advertise' || !advertise ? options.slice(1) : options;
  const range = { area, network: address, prefixLen, advertise };
  if (!tail.length) return range;
  if (tail.length !== 2 || tail[0] !== 'cost' || !/^\d{1,8}$/.test(tail[1]!) || +tail[1]! >= OSPF_LS_INFINITY) return undefined;
  return { ...range, cost: Number(tail[1]) };
}

/** Resolve only the lists referenced by this process. An unresolved reference never permits a route. */
export function readAreaPolicy(root: ConfigNode): AreaPolicy | undefined {
  const section = root.children.find(node => node.key === 'router' && node.args[0] === 'ospf');
  if (!section) return undefined;
  const ranges = new Map<string, AreaRange>(), filters = new Map<string, AreaFilter>();
  const stubs = new Map<OspfAreaId, boolean>(), defaultCosts = new Map<OspfAreaId, number>();
  const nssas = new Map<OspfAreaId, NssaOptions>();
  let redistributeStatic: StaticPolicy | undefined;
  let lists: ReturnType<typeof readPrefixLists> | undefined;
  for (const item of section.children) {
    if (item.key === 'redistribute' && item.args[0] === 'static') {
      redistributeStatic = parseStaticPolicy(item.args.slice(1));
    }
    if (item.key !== 'area') continue;
    const [id, kind, first, second, ...options] = item.args;
    const area = parseOspfArea(id);
    if (!area) continue;
    if (area !== OSPF_BACKBONE_AREA && kind === 'nssa') {
      const opts = parseNssa(item.args.slice(2));
      if (opts) {
        stubs.set(area, !!opts.noSummary);
        nssas.set(area, opts);
      }
      continue;
    }
    if (area !== OSPF_BACKBONE_AREA && second === undefined) {
      if (kind === 'stub' && (first === undefined || first === 'no-summary')) {
        stubs.set(area, first === 'no-summary');
        nssas.delete(area);
      }
      if (kind === 'default-cost' && first && /^\d{1,8}$/.test(first) && +first < OSPF_LS_INFINITY) defaultCosts.set(area, +first);
    }
    if (!first || !second) continue;
    if (kind === 'range') {
      const range = parseAreaRange(area, first, second, options);
      if (range) ranges.set(area + ' ' + routeKey(range.network, range.prefixLen), range);
    } else if (kind === 'filter-list' && first === 'prefix' && validPrefixListName(second) && options.length === 1) {
      const direction = options[0];
      if (direction !== 'in' && direction !== 'out') continue;
      const rules = (lists ??= readPrefixLists(root)).get(second) ?? [];
      filters.set(area + ' ' + direction, { area, direction, list: second, rules });
    }
  }
  if (!ranges.size && !filters.size && !stubs.size && !redistributeStatic) return undefined;
  return {
    ranges: [...ranges.values()].sort((a, b) => b.prefixLen - a.prefixLen), filters: [...filters.values()],
    ...(redistributeStatic ? { redistributeStatic } : {}),
    ...(stubs.size ? { stubs: [...stubs].map(([area, noSummary]) => ({ area, noSummary, defaultCost: defaultCosts.get(area) ?? 1,
      ...(nssas.has(area) ? { nssa: nssas.get(area)! } : {}) })) } : {}),
  };
}

export interface ActiveRange extends AreaRange {
  readonly metric: number;
  readonly components: number;
  readonly permitted: number;
}

/**
 * The most specific configured range owns each intra-area component. Use its maximum
 * reachable cost unless the operator pins a cost. A source filter evaluates individual
 * routes before compression. The receiving area's filter sees the resulting LSA prefix.
 * A local discard tracks reachability independently of the advertisement policy.
 */
export function applyAreaPolicy(policy: AreaPolicy, candidates: readonly SummaryRoute[]) {
  const groups = new Map<AreaRange, SummaryRoute[]>();
  const exported: SummaryRoute[] = [];
  const permit = (area: OspfAreaId, direction: AreaFilter['direction'], route: Ipv4Prefix) => {
    const filter = policy.filters.find(row => row.area === area && row.direction === direction);
    return !filter || evaluatePrefixList(filter.rules, route).action === 'permit';
  };
  for (const route of candidates) {
    if (route.cost >= OSPF_LS_INFINITY) continue;
    const parent = !route.inter && policy.ranges.find(range => range.area === route.area && prefixCovers(range, route));
    if (parent) {
      const group = groups.get(parent) ?? [];
      group.push(route);
      groups.set(parent, group);
    } else if (permit(route.area, 'out', route)) exported.push(route);
  }
  const active: ActiveRange[] = [];
  for (const [range, members] of groups) {
    const allowed = members.filter(member => permit(range.area, 'out', member));
    const metric = range.cost ?? members.reduce((max, row) => Math.max(max, row.cost), 0);
    active.push({ ...range, metric, components: members.length, permitted: allowed.length });
    if (!range.advertise || allowed.length === 0) continue;
    exported.push({
      network: range.network, prefixLen: range.prefixLen, area: range.area, inter: false, cost: metric,
      hopAreas: allowed[0]!.hopAreas.filter(area => allowed.every(member => member.hopAreas.includes(area))),
    });
  }
  return { active, exported, into: (target: OspfAreaId, route: SummaryRoute) => permit(target, 'in', route) };
}
