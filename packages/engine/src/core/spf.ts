/** The common Dijkstra traversal for both OSPF address families. Pure, with family-owned topology and next hops. */
import type { SpfTree, SpfVertex } from '../contracts/tables.js';
import type { SpfCandidate, SpfNextHop, SpfRelaxOutcome, SpfStep } from './ospf-spf.js';

export interface SpfNode {
  readonly key: string;
  readonly kind: 'router' | 'network';
  readonly id: string;
}

export interface SpfEdge {
  readonly to: string;
  readonly metric: number;
}

export interface SpfTopology<N extends SpfNode, E extends SpfEdge> {
  node(key: string): N | undefined;
  edges(node: N): readonly E[];
  reciprocal(from: N, to: N, edge: E): boolean;
  nextHops(from: N, to: N, edge: E, inherited: readonly SpfNextHop[]): readonly SpfNextHop[];
  compareNodes(a: N, b: N): number;
  compareHops(a: SpfNextHop, b: SpfNextHop): number;
}

interface Work<N extends SpfNode> {
  readonly node: N;
  cost: number;
  parents: string[];
  hops: SpfNextHop[];
}

function mergeHops(a: readonly SpfNextHop[], b: readonly SpfNextHop[], order: SpfTopology<SpfNode, SpfEdge>['compareHops']): SpfNextHop[] {
  const out = a.slice();
  for (const h of b) if (!out.some((x) => x.iface === h.iface && x.nextHop === h.nextHop)) out.push(h);
  return out.sort(order);
}

/**
 * Settle by cost, network before router, then the family's numeric vertex identity. Preserve edge order and merge
 * equal-cost paths before settling a router behind a transit network. The optional frames use this same traversal.
 */
export function runSpfTopology<N extends SpfNode, E extends SpfEdge>(
  topology: SpfTopology<N, E>, rootRid: string, steps?: SpfStep[],
): SpfTree {
  const rootKey = `R:${rootRid}`;
  const rootNode = topology.node(rootKey);
  if (rootNode === undefined) {
    const root: SpfVertex = { key: rootKey, kind: 'router', id: rootRid, cost: 0, nextHops: [] };
    steps?.push({ settled: root, candidates: [], relaxed: [] });
    return { root: rootRid, vertices: [root] };
  }
  const order = (a: Work<N>, b: Work<N>): number => a.cost - b.cost
    || (a.node.kind === b.node.kind ? 0 : a.node.kind === 'network' ? -1 : 1)
    || topology.compareNodes(a.node, b.node);
  const settled = new Map<string, SpfVertex>();
  const candidates = new Map<string, Work<N>>();
  let v: Work<N> = { node: rootNode, cost: 0, parents: [], hops: [] };
  for (;;) {
    const vertex: SpfVertex = {
      key: v.node.key, kind: v.node.kind, id: v.node.id, cost: v.cost,
      nextHops: v.hops.map((h) => ({ ...h })),
      ...(v.parents[0] === undefined ? {} : { parent: v.parents[0] }),
    };
    settled.set(v.node.key, vertex);
    const relaxed: { from: string; to: string; cost: number; outcome: SpfRelaxOutcome }[] = [];
    for (const edge of topology.edges(v.node)) {
      const key = edge.to;
      const cost = v.cost + edge.metric;
      const record = (outcome: SpfRelaxOutcome): void => { relaxed.push({ from: v.node.key, to: key, cost, outcome }); };
      if (key === rootKey || settled.has(key)) { record('settled'); continue; }
      const node = topology.node(key);
      if (node === undefined) { record('missing'); continue; }
      const existing = candidates.get(key);
      const w: Work<N> = existing ?? { node, cost, parents: [], hops: [] };
      if (!topology.reciprocal(v.node, node, edge)) { record('one-way'); continue; }
      const via = topology.nextHops(v.node, node, edge, v.hops);
      if (existing === undefined) {
        w.hops = mergeHops([], via, topology.compareHops);
        w.parents = [v.node.key];
        candidates.set(key, w);
        record('new');
      } else if (cost < existing.cost) {
        existing.cost = cost;
        existing.hops = mergeHops([], via, topology.compareHops);
        existing.parents = [v.node.key];
        record('better');
      } else if (cost === existing.cost) {
        existing.hops = mergeHops(existing.hops, via, topology.compareHops);
        if (!existing.parents.includes(v.node.key)) existing.parents.push(v.node.key);
        record('equal');
      } else record('worse');
    }
    let next: Work<N> | undefined;
    for (const c of candidates.values()) if (next === undefined || order(c, next) < 0) next = c;
    if (steps !== undefined) {
      const list: SpfCandidate[] = [...candidates.values()].sort(order).map((c) => ({
        key: c.node.key, kind: c.node.kind, id: c.node.id, cost: c.cost,
        ...(c.parents[0] === undefined ? {} : { parent: c.parents[0] }),
      }));
      steps.push({ settled: vertex, candidates: list, relaxed });
    }
    if (next === undefined) break;
    candidates.delete(next.node.key);
    v = next;
  }
  return { root: rootRid, vertices: [...settled.values()] };
}
