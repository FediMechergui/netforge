import { isMulticastMac, MAC_BROADCAST, MAC_ZERO, normalizeMac } from '../../contracts/addr.js';
import type { FieldValue } from '../../contracts/pdu.js';
import { SEC, type SimTime } from '../../contracts/time.js';
import { PPPOE_CODE } from '../../core/pppoe.js';

const {PADI, PADO, PADR, PADS, PADT} = PPPOE_CODE;
const MAX_REQUESTS = 3;
type Fields = Record<string, FieldValue>;
export interface DiscoveryFrame {
  readonly src: string;
  readonly dst: string;
  readonly fields: Readonly<Fields>;
}
export interface Binding {
  readonly iface: string;
  readonly peerMac: string;
  readonly sessionId: number;
  readonly acName: string;
  readonly service: string;
}
export type DiscoveryAction =
  | {kind: 'send'; dst: string; fields: Fields}
  | {kind: 'retry'; delay: SimTime}
  | {kind: 'cancel'}
  | {kind: 'open' | 'close'; binding: Binding};

export function isAccessPeer(mac: string): boolean {
  return !!normalizeMac(mac) && mac !== MAC_ZERO && !isMulticastMac(mac);
}

function sameBytes(a: FieldValue | undefined, b: Uint8Array | undefined): boolean {
  if (b === undefined) return a === undefined;
  return a instanceof Uint8Array && a.length === b.length && a.every((v, i) => b[i] === v);
}

function echo(f: Readonly<Fields>): Fields {
  const fields: Fields = {};
  for (const k of ['hostUniq','relayId']) {
    const bytes = f[k];
    if (bytes instanceof Uint8Array) fields[k] = bytes.slice();
  }
  return fields;
}

function terminate(binding: Binding, notify: boolean): DiscoveryAction[] {
  const actions: DiscoveryAction[] = [];
  if (notify) actions.push({kind:'send', dst:binding.peerMac, fields:{code:PADT, sessionId:binding.sessionId}});
  actions.push({kind:'close', binding});
  return actions;
}

type State = 'idle' | 'waiting-offer' | 'waiting-session' | 'session' | 'failed';

/** One dialer. Each new attempt has its own correlation tag. A delayed offer
 * cannot open a line from a previous attempt or from a different access port. */
export class DialerDiscovery {
  state: State = 'idle';
  binding: Binding | undefined;
  reason = '';
  sent = 0;
  private requests = 0;
  private restarted = false;
  private offer: {peer: string; acName: string; cookie?: Uint8Array} | undefined;
  private tag = new Uint8Array(0);

  constructor(readonly iface: string, readonly local: string, readonly service: string, private readonly nextId: () => number) {}

  start(): DiscoveryAction[] {
    if (this.state !== 'idle' && this.state !== 'failed') return [];
    this.reason = '';
    this.sent = 0;
    this.restarted = false;
    return this.search();
  }

  private search(): DiscoveryAction[] {
    this.state = 'waiting-offer';
    this.offer = undefined;
    this.requests = 0;
    this.tag = new Uint8Array(4);
    new DataView(this.tag.buffer).setUint32(0, this.nextId());
    return this.request();
  }

  private request(): DiscoveryAction[] {
    const offer = this.offer;
    const fields: Fields = {code:offer ? PADR : PADI, serviceName:this.service, hostUniq:this.tag.slice()};
    if (offer?.cookie) fields.acCookie = offer.cookie.slice();
    const delay = SEC * (2 ** this.requests);
    this.requests++;
    this.sent++;
    return [{kind:'send', dst:offer?.peer ?? MAC_BROADCAST, fields}, {kind:'retry', delay}];
  }

  private failed(reason: string): DiscoveryAction[] {
    this.state = 'failed';
    this.reason = reason;
    this.offer = undefined;
    return [{kind:'cancel'}];
  }

  timeout(): DiscoveryAction[] {
    if (this.state !== 'waiting-offer' && this.state !== 'waiting-session') return [];
    if (this.requests < MAX_REQUESTS) return this.request();
    if (this.state === 'waiting-session' && !this.restarted) {
      this.restarted = true;
      return this.search();
    }
    return this.failed(this.offer ? 'No session confirmation' : 'No matching access concentrator');
  }

  receive({src, dst, fields:f}: DiscoveryFrame): DiscoveryAction[] {
    if (dst !== this.local || src === this.local || !isAccessPeer(src)) return [];
    if (f.code === PADT && this.binding?.peerMac === src && this.binding.sessionId === f.sessionId) {
      return this.stop(false, 'Peer terminated the session');
    }
    if (!sameBytes(f.hostUniq, this.tag)) return [];
    if (this.state === 'waiting-offer' && f.code === PADO && f.sessionId === 0 &&
        f.serviceName === this.service && typeof f.acName === 'string' && f.acName) {
      this.offer = {peer:src, acName:f.acName};
      if (f.acCookie instanceof Uint8Array) this.offer.cookie = f.acCookie.slice();
      this.requests = 0;
      this.state = 'waiting-session';
      return [{kind:'cancel'}, ...this.request()];
    }
    if (this.state !== 'waiting-session' || f.code !== PADS || src !== this.offer?.peer) return [];
    if (f.sessionId === 0) return this.failed(String(f.serviceError ?? f.systemError ?? f.genericError ?? 'Session refused'));
    if (f.serviceName !== this.service || typeof f.sessionId !== 'number' || f.sessionId <= 0 || f.sessionId >= 65535) return [];
    this.binding = {iface:this.iface, sessionId:f.sessionId, peerMac:src, acName:this.offer.acName, service:this.service};
    this.state = 'session';
    return [{kind:'cancel'}, {kind:'open', binding:this.binding}];
  }

  stop(notify: boolean, reason = ''): DiscoveryAction[] {
    const actions: DiscoveryAction[] = [{kind:'cancel'}];
    if (this.binding) actions.push(...terminate(this.binding, notify));
    this.binding = this.offer = undefined;
    this.state = 'idle';
    this.reason = reason;
    return actions;
  }
}

/** One access concentrator per physical port. Only configured Virtual-Access
 * slots allocate state. A repeated request returns the original session ID. */
export class AccessDiscovery {
  readonly sessions = new Map<string, Binding>();
  private readonly tags = new Map<string, Uint8Array>();

  constructor(readonly local: string, readonly acName: string, readonly service: string,
    readonly slots: readonly string[], private readonly nextId: () => number) {}

  receive({src, dst, fields:f}: DiscoveryFrame): DiscoveryAction[] {
    if (src === this.local || !isAccessPeer(src)) return [];
    const fits = typeof f.serviceName === 'string' && (!f.serviceName || f.serviceName === this.service);
    if (f.code === PADI) {
      if (dst !== MAC_BROADCAST || f.sessionId !== 0 || !fits) return [];
      return [{kind:'send', dst:src, fields:{code:PADO, serviceName:f.serviceName!, acName:this.acName, ...echo(f)}}];
    }
    if (dst !== this.local) return [];
    const existing = this.sessions.get(src);
    if (f.code === PADT && existing && f.sessionId === existing.sessionId) return this.close(src, false);
    if (f.code !== PADR || f.sessionId !== 0) return [];
    const respond = (fields: Fields): DiscoveryAction => ({kind:'send', dst:src, fields:{code:PADS, ...fields, ...echo(f)}});
    if (!fits) return [respond({serviceError:'Service unavailable'})];
    if (existing) {
      if (!sameBytes(f.hostUniq, this.tags.get(src)) || existing.service !== f.serviceName) {
        return [respond({systemError:'This peer already has a session'})];
      }
      return [respond({sessionId:existing.sessionId, serviceName:existing.service})];
    }
    const active = [...this.sessions.values()];
    const iface = this.slots.find(slot => !active.some(s => s.iface === slot));
    if (!iface) return [respond({systemError:'No free access circuit'})];
    let id = 0;
    for (let i = 0; i <= active.length; i++) {
      const n = this.nextId();
      if (n > 0 && n < 65535 && !active.some(s => s.sessionId === n)) { id = n; break; }
    }
    if (!id) return [respond({systemError:'No session ID available'})];
    const binding = {iface, peerMac:src, acName:this.acName, sessionId:id, service:String(f.serviceName)};
    this.sessions.set(src, binding);
    if (f.hostUniq instanceof Uint8Array) this.tags.set(src, f.hostUniq.slice());
    return [respond({sessionId:id, serviceName:binding.service}), {kind:'open', binding}];
  }

  close(peer: string, notify: boolean): DiscoveryAction[] {
    const binding = this.sessions.get(peer);
    if (!binding) return [];
    this.sessions.delete(peer);
    this.tags.delete(peer);
    return terminate(binding, notify);
  }

  stop(notify: boolean): DiscoveryAction[] {
    return [...this.sessions.keys()].flatMap(peer => this.close(peer, notify));
  }
}
