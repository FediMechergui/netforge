/** OSPFv3 family: IPv6 packets and configuration around the shared adjacency/flooding engine (RFC 5340). */
import type { PortRole } from '../../contracts/catalog.js';
import { CLI_MESSAGES } from '../../contracts/cli.js';
import { OSPF6_ALL_ROUTERS, OSPF6_ALL_DROUTERS, type LayerSpec } from '../../contracts/pdu.js';
import type { Action, ProcessCtx } from '../../contracts/process.js';
import type { Ospf6InterfaceRow, Ospf6NeighborRow, Route6Row } from '../../contracts/tables.js';
import { ipv6NetworkOf, ipv6Scope } from '../../core/addr6.js';
import type { Ospf6LsaBody, Ospf6LsaWire } from '../../core/ospf6-lsa.js';
import { compareOspf6Addresses } from '../../core/ospf6-spf.js';
import { ifIndexOf } from '../../device/if-index.js';
import { OSPF6_DEFAULT_OPTIONS, ospf6PacketText } from '../../pdu/codecs/ospf6.js';
import { isOspfPassive, ospfIfaceTimers, ospfNetworkType, selectOspfRouterId } from './config.js';
import { ipv6RoutingEnabled, ospf6Section, readOspf6Config } from './config-v6.js';
import { ospfInterfaceCost, routingBandwidthKbps } from './cost.js';
import { num, str, type IfaceWant, type OspfFamily } from './engine.js';
import { ospfNeighborRole } from './nsm.js';
import { OSPF_V6_LSA, ospf6TableRow } from './lsdb-v6.js';
import { desiredOspf6Self } from './originate-v6.js';
import { computeOspf6Routes } from './routes-v6.js';

export const OSPF6_DEBUG = Object.freeze({ adj: 'ipv6 ospf adj', hello: 'ipv6 ospf hello', flood: 'ipv6 ospf flood', spf: 'ipv6 ospf spf', packet: 'ipv6 ospf packet' });
const ROLES: readonly PortRole[] = ['routed', 'wan', 'svi', 'virtual', 'subif', 'tunnel'];

export function createOspfFamilyV6(): OspfFamily<Ospf6LsaBody, Ospf6LsaWire> {
  let noRoutingLogged = false;
  const summaryIds = new Map<string, number>();
  const summaryId = (key: string): number => {
    let id = summaryIds.get(key);
    if (id === undefined) { id = summaryIds.size + 1; summaryIds.set(key, id); }
    return id;
  };
  const hasSection = (ctx: ProcessCtx): boolean => ospf6Section(ctx.config.root) !== undefined;
  return {
    name: 'ospfv3', version: 3, machines: { iface: 'ospf6-if', nbr: 'ospf6-nbr' },
    tables: { interfaces: 'ospf6-interfaces', neighbors: 'ospf6-neighbors', lsdb: 'ospf6-lsdb' },
    allRouters: OSPF6_ALL_ROUTERS, allDRouters: OSPF6_ALL_DROUTERS, dbdOptions: OSPF6_DEFAULT_OPTIONS,
    electionId: (rid) => rid, debug: OSPF6_DEBUG, lsa: OSPF_V6_LSA,
    originatesAfter: (r) => r.type === 8,
    packetLayers: (p, i, dst, type, fields): LayerSpec[] => [
      { proto: 'ipv6', fields: { src: i.address!, dst, nextHeader: 89, hopLimit: 1, trafficClass: 192 } },
      { proto: 'ospf6', fields: { version: 3, type, routerId: p.routerId, areaId: i.area, instanceId: 0, ...fields } },
    ],
    flowOf: (i, dst) => `ipv6:${i.address}>${dst}:ospf6`,
    sendAction: (p, i, dst, type, pdu) => ({ type: 'request', to: 'ipv6', req: { kind: 'ipv6.send', pdu, iface: i.port, nextHop: dst, cause: `ospfv3 ${p.pid} ${ospf6PacketText(type)} on ${i.port}` } }),
    helloFields: (i, heard) => i.ifaceId === undefined ? undefined : ({ interfaceId: i.ifaceId, priority: i.priority, options: OSPF6_DEFAULT_OPTIONS, helloInterval: i.helloS, deadInterval: i.deadS, dr: i.dr, bdr: i.bdr, neighbors: heard.join(',') }),
    checkHello(p, i, f) {
      if (str(f.areaId) !== i.area) return { ok: false, reason: 'area', text: `area ${str(f.areaId)} does not match ${i.area}` };
      if (num(f.helloInterval) !== i.helloS) return { ok: false, reason: 'hello', text: `hello interval ${num(f.helloInterval)} s does not match ${i.helloS} s` };
      if (num(f.deadInterval) !== i.deadS) return { ok: false, reason: 'dead', text: `dead interval ${num(f.deadInterval)} s does not match ${i.deadS} s` };
      if (num(f.instanceId) !== 0) return { ok: false, reason: 'instance-id', text: `instance ${num(f.instanceId)} does not match instance 0` };
      if ((num(f.options) & 2) === 0) return { ok: false, reason: 'e-bit', text: 'the neighbour does not accept external routes (E bit clear)' };
      if (str(f.routerId) === p.routerId) return { ok: false, reason: 'router-id', text: `the neighbour uses this router's own router ID ${p.routerId}` };
      return { ok: true };
    },
    authenticate(_ctx, _i, pdu, p) {
      if (ipv6Scope(p.src) !== 'link-local') return { ok: false, text: 'OSPFv3 requires a link-local source address' };
      if (num(pdu.layer('ipv6')?.fields.hopLimit) !== 1) return { ok: false, text: 'OSPFv3 requires hop limit 1 on this link' };
      if (p.type !== 1 && num(p.fields.instanceId) !== 0) return { ok: false, text: 'OSPFv3 instance must be 0' };
      return { ok: true };
    },
    groupAction: (op, port, group) => ({ type: 'request', to: 'ipv6', req: { kind: 'ipv6.group', op, iface: port, group, owner: 'ospfv3' } }),
    decode(pdu) {
      const ip = pdu.layer('ipv6'), o = pdu.layer('ospf6');
      if (ip === undefined || o === undefined) return undefined;
      return { src: str(ip.fields.src), dst: str(ip.fields.dst), version: num(o.fields.version), type: num(o.fields.type), routerId: str(o.fields.routerId), area: str(o.fields.areaId), checksumValid: o.fields.checksumValid, ...(o.error === undefined ? {} : { error: o.error }), fields: o.fields, lsas: pdu.layers.filter((l) => l.proto === 'ospf6-lsa') };
    },
    desiredSelf: desiredOspf6Self,
    isSelf: (_ctx, p, _ifaces, w) => w.advRouter === p.routerId,
    computeRoutes: (lsdb, rid, _areas, opts) => computeOspf6Routes(lsdb, rid, opts.ifaces, opts.now, opts.maximumPaths, summaryId),
    routesAction: (rows) => ({ type: 'request', to: 'ipv6', req: { kind: 'ipv6.routes', owner: 'ospfv3', rows: rows as readonly Route6Row[] } }),
    routeText(row) {
      const r = row as Route6Row;
      return `${r.routeType ?? 'O'} ${r.network}/${r.prefixLen} [110/${r.metric}] via ${r.nextHop ?? r.iface}`;
    },
    ifRow(ctx, p, i): Ospf6InterfaceRow {
      return { key: i.port, port: i.port, routerId: p.routerId, area: i.area, ifaceId: i.ifaceId ?? 0, type: i.networkType, state: i.state, cost: i.cost, priority: i.priority, dr: i.dr, bdr: i.bdr, hello: i.helloS, dead: i.deadS, linkLocal: i.address ?? '::', updatedAt: ctx.now, ...(i.passive ? { passive: true } : {}), ...(i.rejected === undefined ? {} : { rejected: i.rejected.reason }) };
    },
    nbrRow(ctx, i, n): Ospf6NeighborRow {
      const roles = { none: '-', dr: 'DR', bdr: 'BDR', drother: 'DROTHER' } as const;
      return { key: `${i.port}|${n.routerId}`, port: i.port, routerId: n.routerId, ifaceId: n.ifaceId ?? 0, priority: n.priority, state: n.state, role: roles[ospfNeighborRole(i.networkType, n.routerId, i.dr, i.bdr)], linkLocal: n.address, deadAt: n.deadAt, updatedAt: ctx.now };
    },
    lsdbRow: ospf6TableRow,
    hasSection,
    removesOwnSection: (d, pid) => d.op === 'unset' && d.context.length === 0 && d.line[0] === 'ipv6' && d.line[1] === 'router' && d.line[2] === 'ospf' && Number(d.line[3]) === pid,
    clearKind: 'ospfv3.clear',
    resync(eng, ctx, out) {
      const c = readOspf6Config(ctx.config), previousMaximumPaths = eng.cfg?.process?.maximumPaths;
      eng.cfg = c;
      const p = c.process;
      if (p === undefined || !ipv6RoutingEnabled(ctx.config.root)) {
        eng.stop(ctx, out, p === undefined ? 'no ipv6 router ospf' : 'IPv6 unicast routing is disabled');
        if (p !== undefined && !noRoutingLogged) {
          noRoutingLogged = true;
          eng.debug(ctx, OSPF6_DEBUG.adj, CLI_MESSAGES.ospf6NeedsUnicastRouting);
          out.actions.push({ type: 'log', severity: 4, facility: 'OSPFv3', message: CLI_MESSAGES.ospf6NeedsUnicastRouting });
        }
        if (p === undefined) { noRoutingLogged = false; eng.noRidLogged = false; }
        return;
      }
      noRoutingLogged = false;
      if (eng.proc !== undefined && eng.proc.pid !== p.pid) eng.stop(ctx, out, 'OSPFv3 process replaced');
      if (eng.proc === undefined) {
        const pick = selectOspfRouterId(p.routerId, [...ctx.ports.values()].map((v) => ({ role: v.role, operUp: v.operUp, ...(v.l3.ipv4 === undefined ? {} : { address: v.l3.ipv4.address }) })));
        if (pick === undefined) {
          if (!eng.noRidLogged) {
            eng.noRidLogged = true;
            eng.debug(ctx, OSPF6_DEBUG.adj, CLI_MESSAGES.ospf6NeedsRouterId);
            out.actions.push({ type: 'log', severity: 4, facility: 'OSPFv3', message: CLI_MESSAGES.ospf6NeedsRouterId });
          }
          return;
        }
        eng.start(ctx, p, pick.routerId, pick.source);
      } else if (eng.lastSpfAt !== undefined && p.maximumPaths !== previousMaximumPaths) eng.scheduleSpf(ctx, out, 'OSPFv3 maximum-paths changed');
      const source = ctx.ifIndexSource?.() ?? { physical: [...ctx.ports.keys()], virtual: [] };
      const wants: IfaceWant[] = [];
      for (const [port, view] of ctx.ports) {
        const ic = c.interfaces.get(port);
        if (!ROLES.includes(view.role) || ic?.area?.pid !== p.pid) continue;
        const ll = view.l3.ipv6?.find((a) => a.scope === 'link-local' && a.state === 'preferred');
        const parent = view.spec.parent === undefined ? undefined : ctx.ports.get(view.spec.parent);
        const speed = view.role === 'subif' ? parent?.speedBps ?? parent?.spec.speedBps : view.speedBps ?? view.spec.speedBps;
        const cost = ospfInterfaceCost({ referenceMbps: p.referenceBandwidthMbps, bandwidthKbps: routingBandwidthKbps({ role: view.role, ...(speed === undefined ? {} : { speedBps: speed }), ...(ic.bandwidthKbps === undefined ? {} : { configuredKbps: ic.bandwidthKbps }) }), ...(ic.cost === undefined ? {} : { configuredCost: ic.cost }) });
        const passive = isOspfPassive(p, port), ifaceId = ifIndexOf(source, port);
        const prefixes = (view.l3.ipv6 ?? []).filter((a) => a.state === 'preferred' && a.scope !== 'link-local').map((a) => ({ prefix: ipv6NetworkOf(a.address, view.role === 'virtual' ? 128 : a.prefixLen), prefixLen: view.role === 'virtual' ? 128 : a.prefixLen, metric: cost.cost })).sort((a, b) => compareOspf6Addresses(a.prefix, b.prefix) || a.prefixLen - b.prefixLen);
        const timers = ospfIfaceTimers(ic);
        // Unlike v2, the v3 hello carries a 16-bit dead interval. Keep every legal configured hello representable.
        const deadS = Math.min(65535, timers.deadS);
        wants.push({ port, area: ic.area.area, role: view.role, networkType: ospfNetworkType(view.role, ic.networkType), ...cost, priority: ic.priority ?? 1, helloS: timers.helloS, deadS, passive, silent: passive || view.role === 'virtual', up: view.operUp && ll !== undefined && ifaceId !== undefined, prefixes, ...(ll === undefined ? {} : { address: ll.address }), ...(ifaceId === undefined ? {} : { ifaceId }) });
      }
      eng.reconcile(ctx, out, wants);
    },
    onEvent: (eng, ctx, ev): Action[] => ev.kind === 'ext.ospf6.addressesChanged' && hasSection(ctx) ? eng.armResync() : [],
  };
}
