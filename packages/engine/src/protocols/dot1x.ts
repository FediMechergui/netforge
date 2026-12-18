/** Single-host, wired 802.1X authenticator. Control traffic travels over
 * the simulated Ethernet ports and a simulated UDP socket. */
import type {ConfigDelta} from '../contracts/config.js';
import type {Action,ProcessCtx,ProcessRequest} from '../contracts/process.js';
import type {Pdu} from '../contracts/pdu.js';
import {SEC} from '../contracts/time.js';
import type {ProcessEvent} from '../contracts/transport.js';
import {eapIdentity,eapRequest,eapResult,readEap} from '../pdu/codecs/eap.js';
import {radiusEapRequest,readRadiusEapReply,RADIUS_ACCESS} from '../pdu/codecs/radius.js';
import {readAaaPolicy} from './aaa.js';
import {paeFrame,paePayload} from './dot1x-supplicant.js';
import {readSwitchport} from './l2/switchport-config.js';

type State = 'disconnected'|'blocked'|'connecting'|'authenticating'|'authorized'|'guest'|'rejected'|'timeout';
export interface AdmissionView {
  port:string;
  user?:string;
  state:State;
  station?:string;
  vlan?:number;
  guestVlan?:number;
  reason:string;
  period:number;
  drops:number;
}
interface Port {
  port:string;
  access:number;
  guest:number;
  period:number;
  state:State;
  reason:string;
  seen:boolean;
  count:number;
  drops:number;
  id:number;
  station?:string;
  user?:string;
  challenge?:Uint8Array;
  serverIndex?:number;
  pending?:{server:string; key:string; data:Uint8Array; id:number};
}
const socket = 'eth-switch#dot1x';
const udp = (req:ProcessRequest):Action => ({type:'request',to:'udp',req});
const timer = (s:Port,seconds:number,periodic = false):Action =>
  ({type:'timer',key:'dot1x:' + s.port,delay:seconds*SEC,periodic});
const cancel = (s:Port):Action => ({type:'cancelTimer',key:'dot1x:' + s.port});
const admitted = (s:Port) => s.state === 'authorized' || s.state === 'guest';

export class WiredAuthenticator {
  private readonly ports = new Map<string,Port>();
  private servers:[string,string][] = [];
  private timeout = 3;
  private active = false;
  private nonce = 0;
  private seq = 0;

  constructor(private readonly flush:(ctx:ProcessCtx,port:string) => void) {}

  private move(ctx:ProcessCtx,s:Port,to:State,cause:string) {
    const from = s.state;
    if (from !== to) {
      if (admitted(s) || to === 'guest') this.flush(ctx,s.port);
      ctx.transition('dot1x',cause,{machine:'dot1x',subject:s.port,port:s.port,from,to,cause});
    }
    s.state = to;
    s.reason = cause;
  }

  configure(ctx:ProcessCtx,delta?:ConfigDelta):Action[] {
    if (delta && !['aaa','radius-server','dot1x','authentication','switchport','channel-group','interface'].includes(delta.line[0] ?? '')) return [];
    const root = ctx.config.root;
    if (!this.ports.size && !root.children.some(n => n.key === 'interface' && n.children.some(l => l.key === 'authentication'))) return [];
    const out:Action[] = [];
    const controlled = new Set<string>();
    for (const n of root.children) {
      const port = n.args[0];
      if (n.key !== 'interface' || !port || ctx.ports.get(port)?.spec.kind !== 'ethernet') continue;
      if (n.children.some(c => c.key === 'authentication' && c.args[0] === 'port-control' && c.args[1] === 'auto')) controlled.add(port);
    }
    const aaa = readAaaPolicy(root);
    const ready = controlled.size > 0 && aaa.enabled && aaa.servers.size > 0 &&
      root.children.some(n => n.key === 'dot1x' && n.args[0] === 'system-auth-control') &&
      root.children.some(n => n.key === 'aaa' && n.args.join(' ') === 'authentication dot1x default group radius');
    if (ready !== this.active) {
      out.push(ready ? udp({kind:'udp.open',owner:'eth-switch',socket,family:4,localAddr:'0.0.0.0',localPort:0})
        : udp({kind:'udp.close',socket}));
    }
    const all = ready !== this.active || !delta?.context[0];
    this.active = ready;
    this.servers = [...aaa.servers];
    this.timeout = aaa.timeout;
    for (const [port,s] of this.ports) if (!controlled.has(port)) {
      this.move(ctx,s,'disconnected','port control disabled');
      out.push(cancel(s));
      this.ports.delete(port);
    }
    for (const port of controlled) {
      const old = this.ports.get(port);
      if (!all && old && delta?.context[0]?.[1] !== port) continue;
      const lines = root.children.find(n => n.key === 'interface' && n.args[0] === port)!.children;
      const cfg = readSwitchport(ctx.config,port,ctx.model);
      const guest = Number(lines.find(n => n.key === 'dot1x' && n.args[0] === 'guest-vlan')?.args[1] ?? 0);
      const period = Number(lines.find(n => n.key === 'dot1x' && n.args[1] === 'reauth-period')?.args[2] ?? 300);
      const s:Port = {port,access:cfg.accessVlan,guest,period,state:old?.state ?? 'disconnected',
        reason:'waiting for link',seen:old?.seen ?? false,count:0,drops:old?.drops ?? 0,id:0};
      this.ports.set(port,s);
      if (!old) this.flush(ctx,port);
      if (!ready || cfg.mode !== 'access' || cfg.privateVlan || cfg.voiceVlan || lines.some(c => c.key === 'channel-group')
        || guest === cfg.accessVlan || !Number.isInteger(guest) || guest < 0 || guest > 4094 || !Number.isInteger(period) || period < 30 || period > 86400) {
        this.move(ctx,s,'blocked',!ready ? 'check AAA, RADIUS and system auth control' : 'requires an individual access port and a separate guest VLAN');
        out.push(cancel(s));
      } else out.push(...this.link(ctx,port,ctx.ports.get(port)?.operUp === true,false));
    }
    return out;
  }

  link(ctx:ProcessCtx,port:string,up:boolean,reset = true):Action[] {
    const s = this.ports.get(port);
    // A switched management interface may acquire carrier after the access
    // ports at boot. Retry timed-out clients after the route has been installed.
    if (!s && up && this.active) return [...this.ports.values()]
      .filter(p => p.state === 'timeout' && p.seen).map(p => timer(p,1));
    if (!s || (reset && s.state === 'blocked')) return [];
    if (reset) s.seen = false;
    if (up) return this.begin(ctx,s);
    this.move(ctx,s,'disconnected','link down');
    this.forget(s);
    return [cancel(s)];
  }

  private forget(s:Port) {
    delete s.pending;
    delete s.user;
    delete s.station;
    delete s.challenge;
  }

  private begin(ctx:ProcessCtx,s:Port):Action[] {
    this.move(ctx,s,'connecting','requesting identity');
    this.forget(s);
    s.id = ++this.seq & 255;
    s.count = 0;
    return [cancel(s),...this.ask(ctx,s)];
  }

  private ask(ctx:ProcessCtx,s:Port):Action[] {
    ++s.count;
    return [paeFrame(ctx,s.port,0,'eap-request',eapRequest(s.id)),timer(s,2)];
  }

  tick(ctx:ProcessCtx,port:string):Action[] {
    const s = this.ports.get(port);
    if (!s) return [];
    if (s.state === 'authorized' || s.state === 'timeout' || s.state === 'rejected') return this.begin(ctx,s);
    if (s.state === 'connecting' && s.count < 3) return this.ask(ctx,s);
    if (s.state === 'connecting' && s.guest && !s.seen) {
      this.move(ctx,s,'guest','no EAPOL response');
      return [];
    }
    if (s.state !== 'connecting' && s.state !== 'authenticating') return [];
    const pending = s.pending;
    if (pending) {
      const index = this.servers.findIndex(([ip]) => ip === pending.server);
      // A State token belongs to one server. Restart identity on failover.
      if (index >= 0 && this.servers[index+1] && s.user && s.station) {
        delete s.challenge;
        return this.issue(ctx,s,eapIdentity(s.id,s.user),index+1);
      }
    }
    delete s.pending;
    this.move(ctx,s,'timeout',pending ? 'RADIUS timeout' : 'no response from endpoint');
    return [paeFrame(ctx,s.port,0,'eap-failure',eapResult(s.id,false)),timer(s,30,true)];
  }

  receive(ctx:ProcessCtx,pdu:Pdu,port:string):Action[] {
    const s = this.ports.get(port), payload = paePayload(pdu);
    const mac = pdu.layers[0]?.fields.src;
    const out:Action[] = [{type:'consume',pdu}];
    if (!s || !payload || typeof mac !== 'string' || s.state === 'blocked' || !ctx.ports.get(port)?.operUp) return out;
    if (s.station && s.station !== mac && (s.state === 'authorized' || s.state === 'authenticating')) return out;
    // Guest access is reserved for stations that have never spoken EAPOL
    // on this link, even if their response was malformed or late.
    s.seen = true;
    if (payload.type === 1 || s.state === 'guest') {
      if (s.state !== 'connecting') out.push(...this.begin(ctx,s));
      return out;
    }
    if (payload.type === 2 && s.station === mac) {
      this.move(ctx,s,'disconnected','endpoint logged off');
      this.forget(s);
      return [...out,cancel(s)];
    }
    const eap = payload.eap;
    if (payload.type !== 0 || !(payload.bytes instanceof Uint8Array) || !eap || eap.id !== s.id || s.pending) return out;
    if (s.state === 'connecting' && eap.kind === 'identity') {
      s.station = mac;
      s.user = eap.user;
      this.move(ctx,s,'authenticating','checking identity with RADIUS');
      out.push(...this.issue(ctx,s,payload.bytes,0,pdu.id));
    } else if (s.state === 'authenticating' && eap.kind === 'proof' && s.challenge && s.station === mac) {
      out.push(...this.issue(ctx,s,payload.bytes,s.serverIndex ?? 0,pdu.id));
    }
    return out;
  }

  private issue(ctx:ProcessCtx,s:Port,eap:Uint8Array,index:number,triggeredBy?:number):Action[] {
    const server = this.servers[index];
    if (!server || !s.user || !s.station) return [];
    const [ip,key] = server;
    const id = ++this.nonce & 255;
    const data = radiusEapRequest({user:s.user,port:s.port,nas:ctx.deviceId.slice(0,48),
      station:s.station.replaceAll(':','-').toUpperCase(),eap,...(s.challenge && {state:s.challenge})},
      id,JSON.stringify([ctx.deviceId,ctx.now,this.nonce]),key);
    s.pending = {server:ip,key,data,id};
    s.serverIndex = index;
    return [udp({kind:'udp.send',socket,dst:ip,dstPort:RADIUS_ACCESS,data,tag:'radius-eap-request',
      ...(triggeredBy !== undefined && {triggeredBy})}),timer(s,this.timeout)];
  }

  reply(ctx:ProcessCtx,ev:Extract<ProcessEvent,{kind:'sock.datagram'}>):Action[] {
    if (ev.socket !== socket || ev.fromPort !== RADIUS_ACCESS) return [];
    for (const s of this.ports.values()) {
      const p = s.pending;
      if (!p || s.state !== 'authenticating' || p.server !== ev.from || p.id !== ev.data[1]) continue;
      const reply = readRadiusEapReply(ev.data,p.data,p.key);
      if (!reply) continue;
      const packet = readEap(reply.eap);
      if (reply.code === 11 && reply.state && !s.challenge && packet?.kind === 'challenge' && packet.id === ((s.id + 1) & 255)) {
        delete s.pending;
        s.id = packet.id;
        s.challenge = reply.state;
        return [paeFrame(ctx,s.port,0,'eap-challenge',reply.eap,ev.pdu.id),timer(s,6)];
      }
      const ok = reply.code === 2 && packet?.kind === 'success';
      if (!s.challenge || packet?.id !== s.id || (!ok && !(reply.code === 3 && packet.kind === 'failure'))) continue;
      delete s.pending;
      delete s.challenge;
      this.move(ctx,s,ok ? 'authorized' : 'rejected',ok ? 'RADIUS Access-Accept' : 'RADIUS Access-Reject');
      return [paeFrame(ctx,s.port,0,ok ? 'eap-success' : 'eap-failure',reply.eap,ev.pdu.id),timer(s,ok ? s.period : 30,true)];
    }
    return [];
  }

  controls(port:string):boolean {
    return this.ports.has(port);
  }

  permits(port:string,vlan:number):boolean {
    const s = this.ports.get(port);
    return !s || (s.state === 'authorized' && s.access === vlan) || (s.state === 'guest' && s.guest === vlan);
  }

  ingress(port:string,pdu:Pdu):Action | undefined {
    const s = this.ports.get(port);
    if (!s) return;
    if (admitted(s) && pdu.layers[1]?.proto !== 'dot1q' && (s.state === 'guest' || s.station === pdu.layers[0]?.fields.src)) return;
    ++s.drops;
    return {type:'drop',pdu,port,reason:'vlan-filtered',detail:'802.1X ' + s.state + ' on ' + port};
  }

  guestVlan(port:string) {
    const s = this.ports.get(port);
    return s?.state === 'guest' ? s.guest : undefined;
  }

  // This single-host edge keeps its physical STP gate during guest VLAN assignment.
  spanningTreeVlan(port:string,vlan:number) {
    const s = this.ports.get(port);
    return s?.state === 'guest' && vlan === s.guest ? s.access : vlan;
  }

  snapshot(): {dot1x?:AdmissionView[]} {
    if (!this.ports.size) return {};
    return {dot1x:[...this.ports.values()].map(s => ({port:s.port,state:s.state,reason:s.reason,
      drops:s.drops,period:s.period,...(s.guest && {guestVlan:s.guest}),...(s.user && {user:s.user}),...(s.station && {station:s.station}),
      ...(admitted(s) && {vlan:s.state === 'guest' ? s.guest : s.access})}))};
  }
}
