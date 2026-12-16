/** Shared, side-effect-free IPv4 policy routing decision. No RIB writes or ACL counters. */
import type { PortView } from '../contracts/port.js';
import type { PacketTuple } from '../contracts/process.js';
import type { ConfigAst } from '../contracts/config.js';
import type { DeviceClockView } from '../contracts/clock.js';
import { broadcastOf, inSubnet, networkOf, isIpv4, isIpv4Broadcast, isIpv4Multicast, type Ipv4Address } from '../contracts/addr.js';
import { evaluateAcl, readAcls, type AclList } from './acl.js';
import { readTimeRanges, type TimeRange } from './time-range.js';

export interface NextHopChoice { address: Ipv4Address; order: number; track?: number }
export interface PolicyClause {
  sequence: number;
  action: 'permit' | 'deny';
  lists: string[];
  choices: NextHopChoice[];
}
export interface PolicySet {
  maps: Map<string, PolicyClause[]>;
  acls: Map<string, AclList>;
  times: Map<string, TimeRange>;
}
export interface HopState { iface?: string; up?: boolean }
export interface PolicyStep {
  sequence: number;
  action: PolicyClause['action'];
  matched: boolean;
  lists: { name: string; result: 'permit' | 'deny' | 'missing'; entry?: number }[];
  choices: (NextHopChoice & { status: 'selected' | 'down' | 'unreachable' })[];
}
export interface PathDecision {
  name: string;
  trail: PolicyStep[];
  sequence?: number;
  reason: 'missing map' | 'no match' | 'deny' | 'no next hop' | 'no usable next hop' | 'policy';
  nextHop?: string;
  iface?: string;
}

type PolicyPort = Pick<PortView, 'operUp' | 'l3'>;
/** A PBR next hop must be an adjacent unicast address. A default route cannot make it eligible. */
export function adjacentPort(ports: ReadonlyMap<string, PolicyPort>, address: string): string | undefined {
  let selected: string | undefined, longest = -1;
  for (const [id, p] of ports) {
    const here = p.l3.ipv4;
    if (!here) continue;
    if (here.address === address) return undefined;
    if (!p.operUp || here.prefixLen <= longest || !inSubnet(address, here.address, here.prefixLen)) continue;
    if (here.prefixLen < 31 && (address === broadcastOf(here.address, here.prefixLen) || address === networkOf(here.address, here.prefixLen))) continue;
    selected = id;
    longest = here.prefixLen;
  }
  return selected;
}

export function hopStatus(ports: ReadonlyMap<string, PolicyPort>, hop: NextHopChoice, track: (id: number) => boolean) {
  const iface = adjacentPort(ports, hop.address);
  return { ...(iface ? { iface } : {}), ...(hop.track ? { up: track(hop.track) } : {}) };
}

export function policyName(s: string | undefined): s is string {
  return !!s && /^[a-zA-Z0-9_.-]{1,63}$/.test(s);
}
export function policyAddress(s: string | undefined): s is string {
  return !!s && isIpv4(s) && s !== '0.0.0.0' && !isIpv4Multicast(s) && !isIpv4Broadcast(s);
}
export function inRange(raw: string | undefined, min: number, max: number): raw is string {
  return !!raw && /^\d{1,10}$/.test(raw) && +raw >= min && +raw <= max;
}

export function readPolicies(config: Pick<ConfigAst, 'root'>): PolicySet {
  const maps = new Map<string, PolicyClause[]>();
  for (const node of config.root.children) {
    if (node.key !== 'route-map') continue;
    const [name, action, seq] = node.args;
    if (!policyName(name) || (action !== 'permit' && action !== 'deny') || !inRange(seq, 1, 65535)) continue;
    const lists: string[] = [];
    const choices: NextHopChoice[] = [];
    let invalid = false;
    for (const child of node.children) {
      const [ip, sub, first, ...rest] = child.args;
      if (ip !== 'ip') { invalid = true; break; }
      if (child.key === 'match' && sub === 'address' && policyName(first) && first.toLowerCase() !== 'prefix-list' && rest.every(policyName)) {
        lists.push(first, ...rest);
      } else if (child.key === 'set' && sub === 'next-hop' && first === 'verify-availability'
          && rest.length === 4 && policyAddress(rest[0]) && inRange(rest[1], 1, 65535)
          && rest[2] === 'track' && inRange(rest[3], 1, 500)) {
        choices.push({ address: rest[0], order: +rest[1], track: +rest[3] });
      } else if (child.key === 'set' && sub === 'next-hop' && policyAddress(first) && rest.every(policyAddress)) {
        for (const address of [first, ...rest]) choices.push({ address, order: choices.length + 1 });
      } else invalid = true; // An unsupported match must never become a catch-all.
    }
    if (invalid) continue;
    const clauses = maps.get(name) ?? [];
    clauses.push({ sequence: +seq, action, lists, choices: choices.sort((a, b) => a.order - b.order) });
    maps.set(name, clauses);
  }
  for (const clauses of maps.values()) clauses.sort((a, b) => a.sequence - b.sequence);
  return { maps, acls: readAcls(config), times: readTimeRanges(config) };
}

export function evaluatePath(
  policies: PolicySet, name: string, packet: PacketTuple, clock: DeviceClockView | undefined,
  status: (hop: NextHopChoice) => HopState,
): PathDecision {
  const trail: PolicyStep[] = [];
  const clauses = policies.maps.get(name);
  if (!clauses) return { name, trail, reason: 'missing map' };
  for (const clause of clauses) {
    const { sequence, action } = clause;
    const step: PolicyStep = { sequence, action, matched: clause.lists.length === 0, lists: [], choices: [] };
    trail.push(step);
    for (const id of clause.lists) {
      const acl = policies.acls.get(id);
      if (!acl) { step.lists.push({ name: id, result: 'missing' }); continue; }
      const result = evaluateAcl(acl, packet, { timeRanges: policies.times, ...(clock ? { clock } : {}) });
      step.lists.push({ name: id, result: result.action, ...(result.seq === null ? {} : { entry: result.seq }) });
      if (result.action === 'permit') { step.matched = true; break; }
    }
    if (!step.matched) continue;
    // PBR deny and an exhausted next-hop list both mean ordinary unicast routing.
    if (action === 'deny') return { name, trail, sequence, reason: 'deny' };
    for (const hop of clause.choices) {
      const state = status(hop);
      if (hop.track !== undefined && !state.up) step.choices.push({ ...hop, status: 'down' });
      else if (!state.iface) step.choices.push({ ...hop, status: 'unreachable' });
      else {
        step.choices.push({ ...hop, status: 'selected' });
        return { name, trail, sequence, reason: 'policy', nextHop: hop.address, iface: state.iface };
      }
    }
    return { name, trail, sequence, reason: clause.choices.length ? 'no usable next hop' : 'no next hop' };
  }
  return { name, trail, reason: 'no match' };
}
