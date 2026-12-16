import type { ConfigDelta } from '../contracts/config.js';
import type { PacketTuple, ProcessCtx } from '../contracts/process.js';
import type { Pdu } from '../contracts/pdu.js';
import { tupleOf } from '../core/acl.js';
import { evaluatePath, hopStatus, policyName, readPolicies, type PathDecision, type PolicySet } from '../core/path-policy.js';
import { configTextLinesOf } from '../cli/config-text.js';
import type { IpSla } from './ip-sla.js';

export function policyChanged(delta: ConfigDelta): boolean {
  const top = delta.context[0] ?? delta.line;
  if (top[0] === 'interface') return !delta.context.length || (delta.line[0] === 'ip' && delta.line[1] === 'policy');
  return top[0] === 'access-list' || top[0] === 'time-range' || top[0] === 'route-map' || (top[0] === 'ip' && top[1] === 'access-list');
}

export function monitorChanged(delta: ConfigDelta): boolean {
  const top = delta.context[0] ?? delta.line;
  return top[0] === 'track' || (top[0] === 'ip' && top[1] === 'sla');
}

export interface PolicyBinding {
  port: string;
  name: string;
  steered: number;
  fallback: number;
  last?: PathDecision;
  packet?: PacketTuple;
}

export class IngressPolicy {
  private policies?: PolicySet;
  private bindings = new Map<string, PolicyBinding>();

  configure(ctx: ProcessCtx): void {
    if (!this.bindings.size && !ctx.config.root.children.some(n => n.key === 'route-map' ||
        (n.key === 'interface' && n.children.some(c => c.key === 'ip' && c.children.some(ip => ip.key === 'policy'))))) return;
    const next = new Map<string, PolicyBinding>();
    for (const line of configTextLinesOf(ctx.config.root)) {
      const [head, port] = line.context[0] ?? [];
      const [ip, policy, kind, name] = line.tokens;
      if (line.negate || head !== 'interface' || !port || ip !== 'ip' || policy !== 'policy' || kind !== 'route-map' || !policyName(name)) continue;
      const prev = this.bindings.get(port);
      next.set(port, prev?.name === name ? prev : { name, port, steered: 0, fallback: 0 });
    }
    this.bindings = next;
    this.policies = readPolicies(ctx.config);
  }

  route(ctx: ProcessCtx, port: string, pdu: Pdu, tracks: IpSla) {
    const binding = this.bindings.get(port);
    if (!binding || !this.policies) return undefined;
    const packet = tupleOf(pdu, { dscp: true });
    if (!packet) return undefined;
    const decision = evaluatePath(this.policies, binding.name, packet, ctx.clock(),
      hop => hopStatus(ctx.ports, hop, id => tracks.isUp(ctx, id)));
    binding.packet = packet;
    binding.last = decision;
    const cause = 'PBR ' + binding.name + (decision.sequence ? ' sequence ' + decision.sequence : '');
    if (decision.nextHop && decision.iface) {
      binding.steered++;
      ctx.debug('ip packet', cause + ' to ' + decision.nextHop, { port, pdu: pdu.id, ...decision });
      return { cause, egress: { nextHop: decision.nextHop, iface: decision.iface } };
    }
    binding.fallback++;
    ctx.debug('ip packet', cause + ' uses normal routing (' + decision.reason + ')', { port, pdu: pdu.id, ...decision });
    return undefined;
  }

  snapshot() {
    return this.bindings.size ? [...this.bindings.values()].map(binding => ({ ...binding })) : undefined;
  }
}
