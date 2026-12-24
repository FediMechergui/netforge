import type { ProcessCtx } from '../../contracts/process.js';
import { isIpv4, ipv4ToU32, u32ToIpv4 } from '../../contracts/addr.js';
import { configTextLinesOf } from '../../cli/config-text.js';
import { readPppPortConfig, type PppPortConfig } from '../ppp/config.js';

export interface CircuitConfig {
  iface: string;
  ppp: PppPortConfig;
  negotiated: boolean;
  assign?: string;
}

export interface AccessConfig {
  port: string;
  mac: string;
  service: string;
  role: 'client' | 'server';
  circuits: CircuitConfig[];
  active: boolean;
  acName: string;
}

export function accessAddress(ip: string): boolean {
  if (!isIpv4(ip)) return false;
  const first = ipv4ToU32(ip) >>> 24;
  return first > 0 && first < 224 && first !== 127;
}

export function poolRange(start: string, end: string): number[] | undefined {
  if (!accessAddress(start) || !accessAddress(end)) return;
  const a = ipv4ToU32(start), b = ipv4ToU32(end);
  if (b < a || b - a >= 256) return;
  return Array.from({length:b-a+1}, (_, i) => a+i);
}

/** Stable circuit to address allocation in configuration order. An address
 * reserved for another circuit or assigned to the router cannot be leased. */
export function accessConfig(ctx: ProcessCtx): AccessConfig[] {
  const pools = new Map<string,number[]>(), peerPool = new Map<string,string>();
  const client = new Map<string,string>(), dialers = new Map<string,string>();
  const server = new Map<string,string[]>(), services = new Map<string,string>();
  const negotiated = new Set<string>(), taken = new Set<number>();
  for (const {tokens:t,context,negate} of configTextLinesOf(ctx.config.root)) {
    if (negate) continue;
    const [a,b,c,d,e] = t;
    if (!context.length && a === 'ip' && b === 'local' && c === 'pool' && d && e) {
      const range = poolRange(e,t[5] ?? e);
      if (range) pools.set(d,range);
    }
    const port = context[0]?.[1];
    if (!port || context.length !== 1 || context[0]?.[0] !== 'interface') continue;
    if (a === 'pppoe-client' && b === 'dial-pool-number' && c) client.set(port,c);
    if (a === 'pppoe-server' && b === 'bind' && c) server.set(port,[...(server.get(port) ?? []),c]);
    if (a === 'pppoe' && b === 'service-name' && c) services.set(port,c);
    if (a === 'dialer' && b === 'pool' && c && port.startsWith('Dialer')) dialers.set(c,port);
    if (a === 'peer' && b === 'default' && c === 'ip' && d === 'address' && e === 'pool' && t[5]) peerPool.set(port,t[5]);
    if (a === 'ip' && b === 'address' && c === 'negotiated') negotiated.add(port);
    if (a === 'ip' && b === 'address' && c && isIpv4(c)) taken.add(ipv4ToU32(c));
  }
  const used = new Set<string>();
  const result: AccessConfig[] = [];
  for (const [port, view] of ctx.ports) {
    if (!client.has(port) && !server.has(port)) continue;
    if (view.spec.kind !== 'ethernet' || (view.role ?? view.spec.role) !== 'routed') continue;
    const role = client.has(port) ? 'client' : 'server';
    const ifaces = role === 'client' ? [dialers.get(client.get(port)!)] : server.get(port)!;
    const circuits: CircuitConfig[] = [];
    for (const iface of ifaces) {
      if (!iface || used.has(iface) || !ctx.ports.get(iface)?.adminUp) continue;
      if (role === 'server' && !/^Virtual-Access[0-9]+$/.test(iface)) continue;
      const ppp = readPppPortConfig(ctx.config,iface);
      const dynamic = role === 'client' && negotiated.has(iface);
      if (!ppp.ipv4 && !dynamic) continue;
      const circuit: CircuitConfig = {iface, ppp:{...ppp,ipv6:false}, negotiated:dynamic};
      if (role === 'server') {
        const address = pools.get(peerPool.get(iface) ?? '')?.find(ip => !taken.has(ip));
        if (address === undefined) continue;
        taken.add(address);
        circuit.assign = u32ToIpv4(address);
      }
      used.add(iface);
      circuits.push(circuit);
    }
    if (circuits.length) result.push({role,port,circuits,service:services.get(port) ?? '',mac:ctx.macOf(port),active:view.operUp,acName:ctx.hostname});
  }
  return result;
}
