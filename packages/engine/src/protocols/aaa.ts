/** Remote login policy and RADIUS service owned by the virtual terminal daemon.
 * Datagrams travel through the same UDP sockets, forwarding and ACLs as other applications.
 * Pending challenges, shared keys and typed answers never enter the state view. */
import { configTextLinesOf } from '../cli/config-text.js';
import { AdmissionDirectory } from './dot1x-directory.js';
import { readRecoverableSecret, verifySecret } from '../cli/secrets.js';
import { isIpv4 } from '../contracts/addr.js';
import type { ConfigNode } from '../contracts/config.js';
import type { Action, ProcessCtx, ProcessRequest } from '../contracts/process.js';
import { SEC } from '../contracts/time.js';
import type { ProcessEvent } from '../contracts/transport.js';
import {
  RADIUS_ACCESS, RADIUS_ACCOUNTING, radiusRequest, radiusResponse, readRadiusRequest, readRadiusResponse,
  type RadiusRequest, type RadiusResult,
} from '../pdu/codecs/radius.js';

export type AaaRole = 'admin' | 'operator';
export type AaaSource = 'radius' | 'local' | 'fallback';
export interface AaaSession {
  id: string;
  user: string;
  since: number;
  role: AaaRole;
  source: AaaSource;
  accounting: boolean;
}
interface RecordRow {
  sequence: number;
  at: number;
  user: string;
  operation: 'Login' | 'Logout' | 'Access' | 'Start' | 'Stop' | 'Dot1x';
  peer: string;
  result: string;
  session?: string;
}
export interface AaaView {
  enabled: boolean;
  methods: string[];
  servers: string[];
  clients: string[];
  accounting: boolean;
  timeout: number;
  pending: number;
  discarded: number;
  history: RecordRow[];
}
export type Decision = {session: AaaSession} | {failure: string; source: AaaSource};
type Finish = (ctx: ProcessCtx, result: Decision) => Action[];
interface Waiting {
  data: Uint8Array;
  server: string;
  key: string;
  request: RadiusRequest;
  index: number;
  conn?: string;
  finish?: Finish;
}

const CLIENT = 'vty#radius';
const AUTH = 'vty#1812';
const ACCT = 'vty#1813';
const udp = (req: ProcessRequest): Action => ({type: 'request', to: 'udp', req});
const timer = (id: number) => 'radius:' + id;
const port = (req: RadiusRequest) => req.type === 'Login' ? RADIUS_ACCESS : RADIUS_ACCOUNTING;

export function readAaaPolicy(root: ConfigNode) {
  let enabled = false, accounting = false, timeout = 3, remote = false, local = true;
  const servers = new Map<string, string>(), clients = new Map<string, string>();
  for (const row of configTextLinesOf(root)) {
    if (row.context.length || row.negate) continue;
    const t = row.tokens;
    if (t[0] === 'aaa') {
      if (t[1] === 'new-model') enabled = true;
      if (t[1] === 'accounting' && t.slice(2).join(' ') === 'exec default start-stop group radius') accounting = true;
      if (t[1] === 'authentication' && t[2] === 'login' && t[3] === 'default') {
        remote = t[4] === 'group' && t[5] === 'radius';
        local = t[4] === 'local' || (remote && t[6] === 'local');
      }
    }
    if (t[0] !== 'radius-server') continue;
    if (t[1] === 'timeout') {
      const seconds = Number(t[2]);
      if (Number.isInteger(seconds) && seconds > 0 && seconds <= 30) timeout = seconds;
    } else if (t[2] && isIpv4(t[2]) && t[3] === 'key') {
      const key = readRecoverableSecret(t.slice(4).join(' '));
      if (!key || key.length > 128) continue;
      const list = t[1] === 'host' ? servers : t[1] === 'client' ? clients : undefined;
      if (list && list.size < 16) list.set(t[2], key);
    }
  }
  return {enabled, accounting, timeout, remote, local, servers, clients};
}

function account(ctx: ProcessCtx, user: string, password: string): AaaRole | undefined {
  const node = ctx.config.root.children.find(n => n.key === 'username' && n.args[0] === user);
  if (!node || !password) return;
  const pos = node.args[1] === 'privilege' ? 3 : 1;
  if (!['secret', 'password'].includes(node.args[pos]!)) return;
  if (!verifySecret(ctx.deviceId, node.args.slice(pos + 1).join(' '), password)) return;
  return pos === 3 && node.args[2] === '15' ? 'admin' : 'operator';
}

export class AaaManager {
  private config?: ReturnType<typeof readAaaPolicy>;
  private readonly directory = new AdmissionDirectory();
  private readonly pending = new Map<number, Waiting>();
  private readonly history: RecordRow[] = [];
  private readonly listening = new Set<string>();
  private sequence = 0;
  private nonce = 0;
  private session = 0;
  private discarded = 0;

  get enabled() { return this.config?.enabled === true; }

  sync(ctx: ProcessCtx): Action[] {
    const out: Action[] = [];
    const active = ctx.config.root.children.some(n => n.key === 'aaa' || n.key === 'radius-server');
    if (!this.config && !active) return out;
    // Never accept a delayed reply under a newly configured trust relationship.
    for (const [id, w] of this.pending) {
      out.push({type: 'cancelTimer', key: timer(id)});
      if (w.finish) out.push(...w.finish(ctx, {failure: 'AAA configuration changed', source: 'radius'}));
    }
    this.pending.clear();
    this.directory.reset();
    const c = readAaaPolicy(ctx.config.root);
    this.config = active ? c : undefined;
    const bind = (socket: string, wanted: boolean, localPort: number) => {
      if (wanted === this.listening.has(socket)) return;
      if (wanted) {
        this.listening.add(socket);
        out.push(udp({kind: 'udp.open', owner: 'vty', socket, family: 4, localAddr: '0.0.0.0', localPort}));
      } else {
        this.listening.delete(socket);
        out.push(udp({kind: 'udp.close', socket}));
      }
    };
    bind(CLIENT, c.enabled && c.servers.size > 0, 0);
    bind(AUTH, c.clients.size > 0, RADIUS_ACCESS);
    bind(ACCT, c.clients.size > 0, RADIUS_ACCOUNTING);
    return out;
  }

  private record(ctx: ProcessCtx, user: string, operation: RecordRow['operation'], peer: string, result: string, session?: string) {
    if (this.history.length >= 128) this.history.shift();
    this.history.push({sequence: ++this.sequence, at: ctx.now, user, operation, peer, result, ...(session && {session})});
  }

  view(): AaaView | undefined {
    const c = this.config;
    if (!c && !this.history.length) return;
    return {enabled: this.enabled, servers: [...(c?.servers.keys() ?? [])], clients: [...(c?.clients.keys() ?? [])],
      methods: [...(c?.remote ? ['radius'] : []), ...(c?.local ? ['local'] : [])],
      accounting: !!c?.accounting, timeout: c?.timeout ?? 3, pending: this.pending.size, discarded: this.discarded,
      history: this.history.map(r => ({...r}))};
  }

  login(ctx: ProcessCtx, conn: string, user: string, password: string, finish: Finish): Action[] {
    if (!user || user.length > 64 || /[\u0000-\u001f\u007f]/.test(user) || password.length > 128) {
      return finish(ctx, {failure: 'invalid account input', source: this.config?.remote ? 'radius' : 'local'});
    }
    const request = {type: 'Login', nas: ctx.deviceId, user, password} as const;
    if (this.config?.remote) return this.issue(ctx, request, 0, {conn, finish});
    return this.local(ctx, request, 'local', finish);
  }

  private local(ctx: ProcessCtx, req: Extract<RadiusRequest, {type: 'Login'}>, source: AaaSource, finish: Finish) {
    const role = this.config?.local && account(ctx, req.user, req.password);
    if (role) return this.admit(ctx, req.user, role, source, finish);
    this.record(ctx, req.user, 'Login', source, 'denied');
    return finish(ctx, {failure: 'local credentials rejected', source});
  }

  private admit(ctx: ProcessCtx, user: string, role: AaaRole, source: AaaSource, finish: Finish) {
    const id = ctx.deviceId + '-' + (++this.session) + '-' + ctx.now;
    const session = {id, user, role, source, since: ctx.now, accounting: !!this.config?.accounting};
    this.record(ctx, user, 'Login', source, role, id);
    const out = finish(ctx, {session});
    if (session.accounting) out.push(...this.issue(ctx, {type: 'Start', user, session: id, seconds: 0, nas: ctx.deviceId}, 0));
    return out;
  }

  logout(ctx: ProcessCtx, session: AaaSession, reason: string) {
    this.record(ctx, session.user, 'Logout', session.source, reason, session.id);
    if (!session.accounting) return [];
    return this.issue(ctx, {type: 'Stop', user: session.user, session: session.id,
      seconds: Math.floor((ctx.now - session.since) / SEC), nas: ctx.deviceId}, 0);
  }

  cancel(conn: string): Action[] {
    const out: Action[] = [];
    for (const [id, w] of this.pending) if (w.conn === conn) {
      this.pending.delete(id);
      out.push({type: 'cancelTimer', key: timer(id)});
    }
    return out;
  }

  private issue(ctx: ProcessCtx, request: RadiusRequest, index: number, owner?: {conn: string; finish: Finish}): Action[] {
    const cfg = this.config;
    const next = cfg && [...cfg.servers.entries()][index];
    if (!next || !cfg) {
      if (request.type === 'Login' && owner) {
        if (cfg?.local && index > 0) return this.local(ctx, request, 'fallback', owner.finish);
        this.record(ctx, request.user, 'Login', 'radius', 'unavailable');
        return owner.finish(ctx, {failure: 'RADIUS unavailable', source: 'radius'});
      }
      if (request.type !== 'Login') this.record(ctx, request.user, request.type, 'radius', 'undelivered', request.session);
      return [];
    }
    const [server, key] = next;
    if (this.pending.size >= 128) {
      this.discarded++;
      return owner ? owner.finish(ctx, {failure: 'AAA busy', source: 'radius'}) : [];
    }
    let id: number;
    do { id = ++this.nonce & 255; } while (this.pending.has(id));
    let data: Uint8Array;
    try {
      data = radiusRequest(request, id, ctx.deviceId + '/' + this.nonce + '/' + ctx.now, key);
    } catch {
      this.discarded++;
      return owner ? owner.finish(ctx, {failure: 'invalid RADIUS request', source: 'radius'}) : [];
    }
    this.pending.set(id, {server, key, request, index, data, ...owner});
    return [
      udp({kind: 'udp.send', socket: CLIENT, dst: server, dstPort: port(request), data, tag: 'radius-' + request.type.toLowerCase()}),
      {type: 'timer', key: timer(id), delay: cfg.timeout * SEC},
    ];
  }

  timeout(ctx: ProcessCtx, id: number): Action[] {
    const job = this.pending.get(id);
    if (!job) return [];
    this.pending.delete(id);
    const r = job.request;
    this.record(ctx, r.user, r.type === 'Login' ? 'Access' : r.type, job.server, 'timeout', r.type === 'Login' ? undefined : r.session);
    return this.issue(ctx, r, job.index + 1, job.conn && job.finish ? {conn: job.conn, finish: job.finish} : undefined);
  }

  receive(ctx: ProcessCtx, ev: Extract<ProcessEvent, {kind: 'sock.datagram'}>): Action[] {
    const drop = (): Action[] => { this.discarded++; return []; };
    if (ev.socket === CLIENT) {
      const id = ev.data[1];
      if (id === undefined) return drop();
      const job = this.pending.get(id);
      if (!job || job.server !== ev.from || ev.fromPort !== port(job.request)) return drop();
      const result = readRadiusResponse(ev.data, job.data, job.key);
      if (!result) return drop();
      this.pending.delete(id);
      const r = job.request;
      const out: Action[] = [{type: 'cancelTimer', key: timer(id)}];
      if (r.type === 'Login' && job.finish) {
        this.record(ctx, r.user, 'Access', ev.from, result);
        if (result === 'operator' || result === 'admin') out.push(...this.admit(ctx, r.user, result, 'radius', job.finish));
        else {
          this.record(ctx, r.user, 'Login', 'radius', 'denied');
          out.push(...job.finish(ctx, {failure: 'RADIUS rejected the login', source: 'radius'}));
        }
      } else if (r.type !== 'Login') this.record(ctx, r.user, r.type, ev.from, 'acknowledged', r.session);
      return out;
    }
    const key = this.config?.clients.get(ev.from);
    if (!key) return drop();
    if (ev.socket === AUTH) {
      const reply = this.directory.answer(ctx,ev.data,ev.from,key);
      if (reply) {
        this.record(ctx,reply.user,'Dot1x',ev.from,reply.result);
        return [udp({kind:'udp.send',socket:AUTH,dst:ev.from,dstPort:ev.fromPort,src:ev.to,
          triggeredBy:ev.pdu.id,data:reply.data,tag:'radius-eap-' + reply.result.split(' ')[0]})];
      }
    }
    const request = readRadiusRequest(ev.data, key);
    if (!request || (request.type === 'Login' ? AUTH : ACCT) !== ev.socket) return drop();
    let result: RadiusResult;
    if (request.type === 'Login') {
      result = account(ctx, request.user, request.password) ?? 'reject';
      this.record(ctx, request.user, 'Access', ev.from, result);
    } else {
      result = 'ack';
      this.record(ctx, request.user, request.type, ev.from, 'recorded', request.session);
    }
    return [udp({kind: 'udp.send', socket: ev.socket, dst: ev.from, dstPort: ev.fromPort, src: ev.to,
      triggeredBy: ev.pdu.id, data: radiusResponse(ev.data, result, key), tag: 'radius-' + result})];
  }
}
