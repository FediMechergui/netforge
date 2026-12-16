/** Pure IPv4 prefix selection. A list matches the route and its length, never its next hop. */
import { isIpv4, networkOf, type Ipv4Address } from '../contracts/addr.js';
import type { ConfigNode } from '../contracts/config.js';

export interface Ipv4Prefix {
  readonly network: Ipv4Address;
  readonly prefixLen: number;
}
export interface PrefixRule extends Ipv4Prefix {
  readonly sequence: number;
  readonly action: 'permit' | 'deny';
  readonly ge?: number;
  readonly le?: number;
}

export const validPrefixListName = (value: string) => /^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$/.test(value);
export const validSequence = (value: string) => /^[1-9]\d{0,9}$/.test(value) && Number(value) <= 4294967294;

export function readIpv4Prefix(value: string): Ipv4Prefix | undefined {
  const pair = value.split('/');
  if (pair.length !== 2 || !isIpv4(pair[0]!) || !/^(0|[1-9]\d?)$/.test(pair[1]!)) return undefined;
  const prefixLen = Number(pair[1]);
  if (prefixLen > 32 || networkOf(pair[0]!, prefixLen) !== pair[0]) return undefined;
  return { network: pair[0]!, prefixLen };
}

/** A range always starts below the parent prefix in the tree. Without ge or le require an exact length. */
export function readPrefixRule(tokens: readonly string[], automatic?: number): PrefixRule | undefined {
  let index = 0;
  let sequence = automatic;
  if (tokens[index] === 'seq') {
    if (!validSequence(tokens[++index] ?? '')) return undefined;
    sequence = Number(tokens[index++]);
  }
  if (sequence === undefined || !validSequence(String(sequence))) return undefined;
  const action = tokens[index++];
  if (action !== 'permit' && action !== 'deny') return undefined;
  const prefix = readIpv4Prefix(tokens[index++] ?? '');
  if (!prefix) return undefined;
  const limits: { ge?: number; le?: number } = {};
  while (index < tokens.length) {
    const key = tokens[index++], value = tokens[index++] ?? '';
    if ((key !== 'ge' && key !== 'le') || limits[key] !== undefined || !/^[1-9]\d?$/.test(value)) return undefined;
    if (+value <= prefix.prefixLen || +value > 32) return undefined;
    limits[key] = +value;
  }
  if (limits.ge !== undefined && limits.le !== undefined && limits.ge > limits.le) return undefined;
  return { sequence, action, ...prefix, ...limits };
}

export function prefixRuleTokens(rule: PrefixRule): string[] {
  return ['seq', String(rule.sequence), rule.action, rule.network + '/' + rule.prefixLen,
    ...(rule.ge === undefined ? [] : ['ge', String(rule.ge)]),
    ...(rule.le === undefined ? [] : ['le', String(rule.le)])];
}

export function readPrefixLists(root: ConfigNode): Map<string, PrefixRule[]> {
  const lists = new Map<string, PrefixRule[]>();
  for (const node of root.children) {
    if (node.key !== 'ip') continue;
    for (const child of node.children) {
      if (child.key !== 'prefix-list') continue;
      const [name, ...tokens] = child.args;
      if (name === undefined || !validPrefixListName(name)) continue;
      const rules = lists.get(name) ?? [];
      const rule = readPrefixRule(tokens, (rules.at(-1)?.sequence ?? 0) + 5);
      if (!rule) continue;
      const index = rules.findIndex(old => old.sequence >= rule.sequence);
      if (index === -1) rules.push(rule);
      else rules.splice(index, rules[index]!.sequence === rule.sequence ? 1 : 0, rule);
      lists.set(name, rules);
    }
  }
  return lists;
}

export function prefixCovers(parent: Ipv4Prefix, child: Ipv4Prefix): boolean {
  return child.prefixLen >= parent.prefixLen && networkOf(child.network, parent.prefixLen) === parent.network;
}

/** The same ordered decision and rule trail serve the CLI tester and every routing protocol. */
export function evaluatePrefixList(rules: readonly PrefixRule[] | undefined, route: Ipv4Prefix) {
  const examined: number[] = [];
  for (const rule of rules ?? []) {
    examined.push(rule.sequence);
    if (!prefixCovers(rule, route)) continue;
    const min = rule.ge ?? rule.prefixLen, max = rule.le ?? (rule.ge === undefined ? rule.prefixLen : 32);
    if (route.prefixLen >= min && route.prefixLen <= max) return { action: rule.action, examined, sequence: rule.sequence };
  }
  return { action: 'deny' as const, examined, sequence: undefined };
}
