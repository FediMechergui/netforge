/** OSPFv3 configuration. Common timer/cost/passive rules are the v2 helpers; enablement is interface-only. */
import { isIpv4 } from '../../contracts/addr.js';
import type { ConfigAst, ConfigNode } from '../../contracts/config.js';
import type { OspfConfig, OspfInterfaceConfig, OspfProcessConfig } from './config.js';
import { parseOspfArea } from './config.js';

export function ospf6Section(root: ConfigNode): ConfigNode | undefined {
  return root.children.find((n) => n.key === 'ipv6' && n.args[0] === 'router' && n.args[1] === 'ospf');
}

export function ipv6RoutingEnabled(root: ConfigNode): boolean {
  return root.children.some((n) => n.key === 'ipv6' && (n.args[0] === 'unicast-routing' || n.args.length === 0 && n.children.some((c) => c.key === 'unicast-routing')));
}

function lines(node: ConfigNode): string[][] {
  return node.children.flatMap((n) => n.key === 'ipv6' && n.args.length === 0
    ? n.children.map((c) => ['ipv6', c.key, ...c.args]) : [[n.key, ...n.args]]);
}

function integer(value: string | undefined, min: number, max: number): number | undefined {
  if (value === undefined || !/^\d+$/.test(value)) return undefined;
  const n = Number(value);
  return Number.isSafeInteger(n) && n >= min && n <= max ? n : undefined;
}

export function readOspf6Config(config: Pick<ConfigAst, 'root'>): OspfConfig {
  const node = ospf6Section(config.root);
  const pid = integer(node?.args[2], 1, 65535);
  let process: OspfProcessConfig | undefined;
  if (node !== undefined && pid !== undefined) {
    let routerId: string | undefined, passiveDefault = false, referenceBandwidthMbps = 100, maximumPaths = 4;
    const passive: string[] = [], notPassive: string[] = [];
    for (const t of lines(node)) {
      if (t[0] === 'router-id' && t[1] !== undefined && t[1] !== '0.0.0.0' && isIpv4(t[1])) routerId = t[1];
      else if (t[0] === 'passive-interface' && t[1] === 'default') passiveDefault = true;
      else if (t[0] === 'passive-interface' && t[1] !== undefined) passive.push(t[1]);
      else if (t[0] === 'no' && t[1] === 'passive-interface' && t[2] !== undefined) notPassive.push(t[2]);
      else if (t[0] === 'auto-cost' && t[1] === 'reference-bandwidth') referenceBandwidthMbps = integer(t[2], 1, 4_294_967) ?? referenceBandwidthMbps;
      else if (t[0] === 'maximum-paths') maximumPaths = integer(t[1], 1, 4) ?? maximumPaths;
    }
    process = { pid, networks: [], passiveDefault, passive, notPassive, referenceBandwidthMbps, maximumPaths, ...(routerId === undefined ? {} : { routerId }) };
  }
  const interfaces = new Map<string, OspfInterfaceConfig>();
  for (const n of config.root.children) {
    if (n.key !== 'interface' || n.args[0] === undefined) continue;
    const c: { -readonly [P in keyof OspfInterfaceConfig]: OspfInterfaceConfig[P] } = { port: n.args[0] };
    for (const t of lines(n)) {
      if (t[0] === 'bandwidth') { const v = integer(t[1], 1, 10_000_000_000); if (v !== undefined) c.bandwidthKbps = v; continue; }
      if (t[0] !== 'ipv6' || t[1] !== 'ospf') continue;
      const [setting, value, area] = t.slice(2);
      if (value === 'area') {
        const p = integer(setting, 1, 65535), a = parseOspfArea(area);
        if (p !== undefined && a !== undefined) c.area = { pid: p, area: a };
      } else if (setting === 'network' && (value === 'broadcast' || value === 'point-to-point')) c.networkType = value;
      else {
        const v = integer(value, setting === 'priority' ? 0 : 1, setting === 'priority' ? 255 : 65535);
        if (v === undefined) continue;
        if (setting === 'cost') c.cost = v;
        else if (setting === 'priority') c.priority = v;
        else if (setting === 'hello-interval') c.helloS = v;
        else if (setting === 'dead-interval') c.deadS = v;
      }
    }
    if (Object.keys(c).length > 1) interfaces.set(c.port, c);
  }
  return { interfaces, ...(process === undefined ? {} : { process }) };
}
