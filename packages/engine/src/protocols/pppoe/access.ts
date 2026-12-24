import type { Action, ProcessCtx } from '../../contracts/process.js';
import type { LayerSpec, Pdu } from '../../contracts/pdu.js';
import type { PppoeSessionRow } from '../../contracts/tables.js';
import { SEC } from '../../contracts/time.js';
import { PPPOE_MTU } from '../../core/pppoe.js';
import { configTextLinesOf } from '../../cli/config-text.js';
import { adjustWanMss } from '../wan-mss.js';
import { accessConfig, type AccessConfig, type CircuitConfig } from './config.js';
import { AccessDiscovery, DialerDiscovery, type Binding, type DiscoveryAction } from './discovery.js';

export interface EthernetCarrier extends Binding {
  readonly config: CircuitConfig;
  readonly physical: string;
  readonly mac: string;
}

interface Callbacks {
  open(ctx: ProcessCtx, carrier: EthernetCarrier, out: Action[]): void;
  close(ctx: ProcessCtx, iface: string, out: Action[]): void;
}

interface Network {
  cfg: AccessConfig;
  client?: DialerDiscovery;
  server?: AccessDiscovery;
}
const RETRY = 'pppoe-discovery:';
const DEADLINE = 'pppoe-establish:';
export const isAccessTimer = (key: string) => key.startsWith(RETRY) || key.startsWith(DEADLINE);
export function sessionHeaders(c: EthernetCarrier): LayerSpec[] {
  return [{proto:'ethernet', fields:{src:c.mac,dst:c.peerMac}}, {proto:'pppoe-session', fields:{sessionId:c.sessionId}}];
}

/** Map discovery messages on physical ports to PPP circuits. No sockets or
 * external adapters are used. All deadlines run on the simulation clock. */
export class Broadband {
  private readonly networks = new Map<string, Network>();
  private readonly connections = new Map<string, EthernetCarrier>();
  private readonly mss = new Map<string, number>();
  private unique = 0;
  private session = 0;

  constructor(private readonly lines: Callbacks) {}

  private change(ctx: ProcessCtx, net: Network, steps: DiscoveryAction[], out: Action[]) {
    const {cfg} = net;
    const timer = RETRY + cfg.port;
    for (const step of steps) {
      if (step.kind === 'cancel') out.push({type:'cancelTimer',key:timer});
      if (step.kind === 'retry') out.push({type:'timer',key:timer,delay:step.delay});
      if (step.kind === 'send') {
        const pdu = ctx.newPdu([{proto:'ethernet',fields:{src:cfg.mac,dst:step.dst}},
          {proto:'pppoe-discovery',fields:step.fields}],{tag:'pppoe-discovery'});
        out.push({type:'send',port:cfg.port,pdu});
      }
      if (step.kind === 'open') {
        const {iface} = step.binding;
        const config = cfg.circuits.find(c => c.iface === iface)!;
        const carrier = {...step.binding,config,physical:cfg.port,mac:cfg.mac};
        this.connections.set(iface,carrier);
        out.push({type:'timer',key:DEADLINE+iface,delay:45*SEC});
        this.lines.open(ctx,carrier,out);
      }
      if (step.kind === 'close') {
        const {iface} = step.binding;
        this.connections.delete(iface);
        out.push({type:'cancelTimer',key:DEADLINE+iface});
        this.lines.close(ctx,iface,out);
      }
    }
    this.publish(ctx,net,out);
  }

  private publish(ctx: ProcessCtx, net: Network, out: Action[]) {
    const table = ctx.tables.get<PppoeSessionRow>('pppoe-sessions');
    if (!table) return;
    const {cfg,client} = net;
    for (const {iface} of cfg.circuits) {
      const existing = table.get(iface);
      const c = this.connections.get(iface);
      const row: PppoeSessionRow = {
        key:iface,iface,port:cfg.port,role:cfg.role,service:cfg.service,mtu:PPPOE_MTU,attempts:client?.sent ?? 0,
        state:client && client.state !== 'session' ? client.state : 'idle',updatedAt:ctx.now,
      };
      if (cfg.role === 'server') row.acName = cfg.acName;
      if (!cfg.active) row.reason = 'Ethernet link down';
      else if (client?.reason) row.reason = client.reason;
      if (c) {
        if (c.sessionId === existing?.sessionId && c.peerMac === existing.peerMac) continue;
        row.sessionId = c.sessionId;
        row.peerMac = c.peerMac;
        row.acName = c.acName;
        row.state = 'negotiating';
      }
      if (existing && JSON.stringify({...existing,updatedAt:ctx.now}) === JSON.stringify(row)) continue;
      table.set(row);
      if (existing?.state === 'up') out.push({type:'virtualChanged'});
    }
  }

  /** Administrative edits and link loss invalidate only the affected access
   * networks. An unrelated routing or hostname edit must not reset a dialer. */
  sync(ctx: ProcessCtx, out: Action[]) {
    if (!ctx.tables.get('pppoe-sessions')) return;
    this.mss.clear();
    if (this.networks.size === 0 && ![...ctx.ports.values()].some(p => p.spec.role === 'pppoe')) return;
    for (const {context,tokens,negate} of configTextLinesOf(ctx.config.root)) {
      const port = context[0]?.[1];
      if (!port || negate || tokens[0] !== 'ip' || tokens[1] !== 'tcp' || tokens[2] !== 'adjust-mss') continue;
      const limit = Number(tokens[3]);
      if (Number.isInteger(limit) && limit >= 500 && limit <= 1460) this.mss.set(port,limit);
    }
    const next = new Map(accessConfig(ctx).map(c => [c.port,c]));
    for (const [port,net] of this.networks) {
      if (JSON.stringify(net.cfg) === JSON.stringify(next.get(port))) continue;
      const notify = !!ctx.ports.get(port)?.operUp;
      this.change(ctx,net,net.client?.stop(notify) ?? net.server!.stop(notify),out);
      for (const {iface} of net.cfg.circuits) ctx.tables.get('pppoe-sessions')?.delete(iface,'cleared');
      this.networks.delete(port);
    }
    for (const [port,cfg] of next) {
      if (this.networks.has(port)) continue;
      const net: Network = {cfg};
      this.networks.set(port,net);
      if (cfg.role === 'client') {
        net.client = new DialerDiscovery(cfg.circuits[0]!.iface,cfg.mac,cfg.service,() => ++this.unique);
      } else {
        net.server = new AccessDiscovery(cfg.mac,cfg.acName,cfg.service,cfg.circuits.map(c => c.iface),() => this.session = this.session % 65534 + 1);
      }
      this.change(ctx,net,cfg.active && net.client ? net.client.start() : [],out);
    }
  }

  reset(ctx: ProcessCtx, iface: string, out: Action[]) {
    const net = [...this.networks.values()].find(n => n.cfg.circuits.some(c => c.iface === iface));
    if (!net?.cfg.active) return;
    if (net.client) {
      this.change(ctx,net,net.client.stop(true),out);
      this.change(ctx,net,net.client.start(),out);
    } else {
      const c = this.connections.get(iface);
      if (c) this.change(ctx,net,net.server!.close(c.peerMac,true),out);
    }
  }

  timer(ctx: ProcessCtx, key: string, out: Action[]) {
    if (key.startsWith(RETRY)) {
      const net = this.networks.get(key.slice(RETRY.length));
      if (net?.client && net.cfg.active) this.change(ctx,net,net.client.timeout(),out);
    } else {
      const c = this.connections.get(key.slice(DEADLINE.length));
      if (!c) return;
      const net = this.networks.get(c.physical)!;
      this.change(ctx,net,net.client?.stop(true,'PPP negotiation timed out') ?? net.server!.close(c.peerMac,true),out);
    }
  }

  update(ctx: ProcessCtx, c: EthernetCarrier, address: string | undefined, peer: string | undefined, out: Action[]) {
    const table = ctx.tables.get<PppoeSessionRow>('pppoe-sessions');
    const old = table?.get(c.iface);
    if (!table || !old || old.sessionId !== c.sessionId) return;
    const up = !!address && !!peer && address !== '0.0.0.0';
    const state = up ? 'up' : 'negotiating';
    if (old.state === state && (!up || (old.localAddress === address && old.peerAddress === peer))) return;
    const row: PppoeSessionRow = {...old,state,updatedAt:ctx.now};
    if (up) {
      row.localAddress = address;
      row.peerAddress = peer;
      out.push({type:'cancelTimer', key:DEADLINE+c.iface});
    } else {
      delete row.localAddress;
      delete row.peerAddress;
      out.push({type:'timer', key:DEADLINE+c.iface,delay:45*SEC});
    }
    table.set(row);
    if (c.config.negotiated) out.push({type:'request', to:'ipv4', req:{kind:'ipv4.ipcp',iface:c.iface,...(up && {address})}});
    out.push({type:'virtualChanged'});
  }

  /** Returns a logical ingress only for a control frame on a live circuit. */
  receive(ctx: ProcessCtx, pdu: Pdu, port: string, out: Action[]): string | undefined {
    const net = this.networks.get(port);
    const envelope = pdu.layers[1], {src,dst} = pdu.layers[0]!.fields;
    const reject = (detail: string) => {out.push({type:'drop', pdu, port, reason:'other',detail});return undefined;};
    if (!net?.cfg.active || typeof src !== 'string' || typeof dst !== 'string' || !envelope || envelope.error) {
      return reject('No active PPPoE service or malformed frame');
    }
    if (envelope.proto === 'pppoe-discovery') {
      const frame = {src,dst,fields:envelope.fields};
      const actions = net.client?.receive(frame) ?? net.server!.receive(frame);
      if (actions.length) this.change(ctx,net,actions,out);
      return;
    }
    const binding = net.client?.binding ?? net.server?.sessions.get(src);
    if (envelope.proto !== 'pppoe-session' || dst !== net.cfg.mac || !binding || src !== binding.peerMac ||
        binding.sessionId !== envelope.fields.sessionId) return reject('Unknown PPPoE circuit');
    const inner = pdu.layers[2];
    if (!inner || inner.error) return reject('Invalid PPP payload');
    if (inner.proto === 'ipv4') {
      if (ctx.tables.get<PppoeSessionRow>('pppoe-sessions')?.get(binding.iface)?.state !== 'up') return reject('IPCP is not open');
      // Preserve the outer frame in the packet viewer after local delivery.
      const packet = ctx.clone(pdu);
      ctx.rewrap(packet,{strip:2,push:[]},'Remove PPPoE on '+binding.iface);
      adjustWanMss(ctx,packet,binding.iface,this.mss.get(binding.iface));
      out.push({type:'ingress',port:binding.iface,pdu:packet,layer:'ipv4'});
      return;
    }
    if (!['lcp','pap','chap','ipcp'].includes(inner.proto)) return reject('Unsupported protocol on this PPPoE circuit');
    return binding.iface;
  }

  egress(ctx: ProcessCtx,pdu: Pdu,iface: string): Action[] {
    const c = this.connections.get(iface);
    const strip = pdu.layers.findIndex(l => l.proto === 'ipv4');
    if (!c || strip < 0 || ctx.tables.get<PppoeSessionRow>('pppoe-sessions')?.get(iface)?.state !== 'up') {
      return [{type:'drop',pdu,port:iface,reason:'link-down',detail:'No open PPPoE circuit for IPv4'}];
    }
    if (pdu.layers[strip]!.length > PPPOE_MTU) return [{type:'drop',pdu,port:iface,reason:'mtu-exceeded',detail:'PPPoE MTU is 1492 bytes'}];
    adjustWanMss(ctx,pdu,iface,this.mss.get(iface));
    ctx.rewrap(pdu,{strip,push:sessionHeaders(c)},'Add PPPoE on '+iface);
    return [{type:'send',port:c.physical,pdu}];
  }
}
