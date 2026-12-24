import type {Action, ProcessCtx} from '../../contracts/process.js';
import type {ProcessEvent} from '../../contracts/transport.js';
import {SEC} from '../../contracts/time.js';
import {close,hostOk,nameOk,page,pathOk,policy,Records,send,tcp,web,type Policy,type RecordData} from './common.js';

const LISTENER = 'portal#443';
type Peer = {socket:string;remote:string;inbox:Records;user?:string;pending?:string};

/** Persistent simulated TLS connection. Authorize each GET separately and relay only published pages. */
export class Portal {
  private config?:Policy;
  private listening = false;
  private sessions = new Map<string,Peer>();
  private next = 0;
  private log:{peer:string;user?:string;event:string;resource?:string}[] = [];

  private record(peer:Peer,event:string,resource?:string) {
    this.log.push({peer:peer.remote,...(peer.user && {user:peer.user}),event,...(resource && {resource})});
    if (this.log.length > 32) this.log.shift();
  }

  private remove(p:Peer,reason:string,reply = true):Action[] {
    this.sessions.delete(p.socket);
    this.record(p,reason);
    const out:Action[] = [{type:'cancelTimer',key:'vpn:'+p.socket}];
    if (reply) out.push(send(p.socket,{kind:'closed',message:reason}),close(p.socket));
    return out;
  }

  sync(ctx:ProcessCtx):Action[] {
    // Only the combined server/host device can relay a page using its HTTP client.
    const old = this.config;
    const cfg = this.config = policy(ctx.config.root);
    const enabled = cfg.enabled && !!cfg.identity && !!ctx.hasFileStore?.('files');
    const out:Action[] = [];
    for (const peer of this.sessions.values()) {
      const name = peer.user;
      if (!enabled || JSON.stringify(old?.identity) !== JSON.stringify(cfg.identity)) {
        out.push(...this.remove(peer,'Portal identity changed'));
      } else if (name && (!cfg.users.get(name)?.active || cfg.users.get(name)?.code !== old?.users.get(name)?.code)) {
        out.push(...this.remove(peer,'Account revoked'));
      } else if (peer.pending && JSON.stringify([...(old?.published ?? [])]) !== JSON.stringify([...cfg.published])) {
        out.push(...this.remove(peer,'Access policy changed'));
      }
    }
    if (!enabled && this.listening) out.push(close(LISTENER));
    if (enabled && !this.listening) out.push(tcp({kind:'tcp.listen',owner:'http-server',socket:LISTENER,family:4,localPort:443,tls:true}));
    this.listening = enabled;
    return out;
  }

  timer(key:string):Action[] {
    const peer = this.sessions.get(key.slice(4));
    return peer ? this.remove(peer,peer.user ? 'Session expired' : 'Sign-in expired') : [];
  }

  private input(p:Peer,record:RecordData):Action[] {
    const cfg = this.config!;
    if (!p.user) {
      const {user,code} = record;
      if (record.kind !== 'login' || !nameOk(user) || !nameOk(code)) return this.remove(p,'Invalid login');
      p.user = user;
      const account = cfg.users.get(user);
      if (!account || account.code !== code) return this.remove(p,'Sign-in refused');
      if (!account.active) return this.remove(p,'Account revoked');
      this.record(p,'Signed in');
      return [send(p.socket,{kind:'ready'}),{type:'timer',key:'vpn:'+p.socket,delay:600*SEC,periodic:true}];
    }
    if (record.kind === 'logout') return this.remove(p,'Disconnected');
    const {host,path} = record;
    if (p.pending || record.kind !== 'get' || !hostOk(host) || !pathOk(path)) return this.remove(p,'Invalid request');
    if (!cfg.users.get(p.user)?.active) return this.remove(p,'Account revoked');
    if (!cfg.published.get(host+path)) {
      this.record(p,'Denied',host+path);
      return [send(p.socket,{kind:'page',status:403,text:'Access denied'})];
    }
    this.record(p,'Forwarded',host+path);
    p.pending = 'vpn-relay-'+(++this.next);
    return [web(p.pending,host,path,'http-server')];
  }

  event(ev:ProcessEvent):Action[] | undefined {
    if (ev.kind === 'sock.accepted' && ev.listener === LISTENER) {
      if (!this.listening || !this.config?.identity || this.sessions.size >= 16) return [close(ev.socket)];
      const peer = {socket:ev.socket,remote:ev.remoteAddr,inbox:new Records()};
      this.sessions.set(ev.socket,peer);
      return [send(ev.socket,{kind:'identity',...this.config.identity}),{type:'timer',key:'vpn:'+ev.socket,delay:15*SEC}];
    }
    if (ev.kind === 'http.result' && ev.token.startsWith('vpn-relay-')) {
      const peer = [...this.sessions.values()].find(s => s.pending === ev.token);
      if (!peer) return [];
      delete peer.pending;
      return [send(peer.socket,page(ev))];
    }
    if (!('socket' in ev) || typeof ev.socket !== 'string') return;
    if (ev.socket === LISTENER) {
      if (ev.kind === 'sock.error') this.listening = false;
      return [];
    }
    const peer = this.sessions.get(ev.socket);
    if (!peer) return;
    if (ev.kind === 'sock.peerClosed') return [...this.remove(peer,'Disconnected',false),close(ev.socket)];
    if (ev.kind === 'sock.error' || ev.kind === 'sock.closed') return this.remove(peer,'Connection lost',false);
    if (ev.kind !== 'sock.data') return [];
    if (ev.pdu.meta.protectedBy !== 'tls') return this.remove(peer,'TLS required');
    const records = peer.inbox.read(ev.data);
    if (!records) return this.remove(peer,'Invalid record');
    const actions:Action[] = [];
    for (const record of records) {
      if (!this.sessions.has(ev.socket)) break;
      actions.push(...this.input(peer,record));
    }
    return actions;
  }

  snapshot() {
    const cfg = this.config;
    if (!cfg || (!cfg.identity && !cfg.enabled && !cfg.users.size && !cfg.published.size)) return {};
    return {portal:{listening:this.listening,identity:cfg.identity && {...cfg.identity},
      users:[...cfg.users].map(([user,entry])=>({user,active:entry.active})),
      resources:[...cfg.published].map(([page,allow])=>({page,allow})),
      connections:[...this.sessions.values()].map(p=>({peer:p.remote,user:p.user ?? ''})),
      history:this.log.map(e=>({...e}))}};
  }
}
