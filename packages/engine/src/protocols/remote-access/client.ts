import type {Action, PortalCommand, ProcessCtx, ProcessRequest} from '../../contracts/process.js';
import type {ProcessEvent} from '../../contracts/transport.js';
import {SEC} from '../../contracts/time.js';
import {close,hostOk,nameOk,page,pathOk,policy,Records,send,tcp,web,type Policy,type RecordData} from './common.js';

type Request = Extract<ProcessRequest,{kind:'vpn.command'}>;
type Result = {token:string;op:string;ok:boolean;message:string;route?:'direct'|'tunnel';status?:number;text?:string};
type Channel = {socket:string;user:string;gateway:string;inbox:Records;state:'checking'|'signing-in'|'connected'};
export function commandProblem(command:PortalCommand):string | undefined {
  if (command.op === 'disconnect') return;
  if (command.op === 'connect' && hostOk(command.gateway) && nameOk(command.user) && nameOk(command.code)) return;
  if (command.op === 'get' && hostOk(command.host) && pathOk(command.path)) return;
  return 'Use a valid simulated IPv4 address, account and page.';
}

export class RemoteBrowser {
  private policy?:Policy;
  private serial = 0;
  private channel?:Channel;
  private job?:Request;
  private pending?:string;
  private route?:'direct'|'tunnel';
  private lastReason?:string;
  private history:Result[] = [];

  sync(ctx:ProcessCtx):Action[] {
    const cfg = policy(ctx.config.root);
    const before = this.policy;
    this.policy = cfg;
    if (this.channel && (cfg.trust?.name !== before?.trust?.name || cfg.trust?.issuer !== before?.trust?.issuer)) {
      return this.drop('Gateway trust changed');
    }
    if (this.job?.op === 'get' && cfg.routes.get(this.job.host) !== this.route) return this.drop('Route changed');
    return [];
  }

  private reply(req:Request,ok:boolean,message:string,extra:Partial<Result> = {}):Action[] {
    this.history.push({token:req.token,op:req.op,ok,message,...extra});
    if (this.history.length > 16) this.history.shift();
    if (!req.session) return [];
    const summary = (ok ? '' : '% ')+message+(extra.text ? '\n'+extra.text : '');
    return [{type:'cliOutput',session:req.session,text:'\n'+summary+'\n'},{type:'cliDone',session:req.session}];
  }
  private finish(ok:boolean,message:string,extra:Partial<Result> = {}):Action[] {
    const req = this.job;
    if (!req) return [];
    const route = this.route;
    delete this.job;
    delete this.pending;
    delete this.route;
    return [{type:'cancelTimer',key:'vpn:command'},...this.reply(req,ok,message,{...(route && {route}),...extra})];
  }
  private drop(reason:string,notify = true):Action[] {
    const old = this.channel;
    delete this.channel;
    this.lastReason = reason;
    const out = this.route === 'direct' && old ? [] : this.finish(false,reason);
    if (old && notify) out.push(close(old.socket));
    return out;
  }
  private begin(req:Request):Action {
    this.job = req;
    return {type:'timer',key:'vpn:command',delay:15*SEC};
  }

  request(req:ProcessRequest):Action[] | undefined {
    if (req.kind === 'job.abort' && this.job?.session === req.session) return this.timeout('Cancelled');
    if (req.kind !== 'vpn.command') return;
    if (this.job) return this.reply(req,false,'Finish the current request first');
    const problem = commandProblem(req);
    if (problem) return this.reply(req,false,problem);
    if (req.op === 'disconnect') {
      const old = this.channel;
      delete this.channel;
      this.lastReason = 'Disconnected';
      return [...(old ? [send(old.socket,{kind:'logout'}),close(old.socket)] : []),...this.reply(req,true,'Disconnected')];
    }
    if (req.op === 'connect') {
      if (this.channel) return this.reply(req,false,'Disconnect the current session first');
      if (!this.policy?.trust) return this.reply(req,false,'Set the trusted portal name and issuer first');
      const socket = 'vpn-client#'+(++this.serial);
      this.channel = {socket,user:req.user,gateway:req.gateway,inbox:new Records(),state:'checking'};
      delete this.lastReason;
      return [this.begin(req),tcp({kind:'tcp.connect',owner:'http-client',socket,dst:req.gateway,dstPort:443,tls:true,timeoutNs:8*SEC})];
    }
    const route = this.policy?.routes.get(req.host);
    if (!route) return this.reply(req,false,'No route assigned for this page');
    if (route === 'tunnel' && this.channel?.state !== 'connected') {
      return this.reply(req,false,'Private route closed. Connect first',{route});
    }
    this.route = route;
    if (route === 'direct') {
      this.pending = 'vpn-direct-'+(++this.serial);
      return [this.begin(req),web(this.pending,req.host,req.path,'http-client')];
    }
    return [this.begin(req),send(this.channel!.socket,{kind:'get',host:req.host,path:req.path})];
  }

  timeout(reason = 'Request timed out'):Action[] {
    return this.route === 'direct' ? this.finish(false,reason) : this.drop(reason);
  }

  private page(record:RecordData):Action[] {
    if (record.kind === 'error') return this.finish(false,'Web service unavailable');
    if (record.kind !== 'page' || !Number.isInteger(record.status) || typeof record.status !== 'number' ||
        record.status < 100 || record.status > 599 || typeof record.text !== 'string' || record.text.length > 4096) {
      return this.drop('Invalid page reply');
    }
    const label = this.route === 'tunnel' ? 'VPN' : 'Direct';
    const text = record.text.replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g,'');
    return this.finish(record.status === 200,label+' HTTP '+record.status,{status:record.status,text});
  }

  private input(c:Channel,record:RecordData):Action[] {
    if (record.kind === 'closed') {
      const reason = typeof record.message === 'string' && /^[a-zA-Z -]{1,64}$/.test(record.message) ? record.message : 'Session ended';
      return this.drop(reason);
    }
    if (c.state === 'checking' && this.job?.op === 'connect' && record.kind === 'identity') {
      const trust = this.policy?.trust;
      if (!trust || record.name !== trust.name || record.issuer !== trust.issuer) return this.drop('Untrusted portal identity');
      if (record.status !== 'valid') return this.drop('Certificate is not valid');
      c.state = 'signing-in';
      return [send(c.socket,{kind:'login',user:c.user,code:this.job.code})];
    }
    if (c.state === 'signing-in' && record.kind === 'ready') {
      c.state = 'connected';
      return this.finish(true,'Connected as '+c.user+' via simulated TLS');
    }
    if (c.state === 'connected' && this.job?.op === 'get' && this.route === 'tunnel') return this.page(record);
    return this.drop('Unexpected portal reply');
  }
  event(ev:ProcessEvent):Action[] | undefined {
    if (ev.kind === 'http.result' && ev.token.startsWith('vpn-direct-')) {
      return ev.token === this.pending && this.route === 'direct' ? this.page(page(ev)) : [];
    }
    const c = this.channel;
    if (!c || !('socket' in ev) || ev.socket !== c.socket) return;
    if (ev.kind === 'sock.error' || ev.kind === 'sock.closed') return this.drop('Portal unreachable',false);
    if (ev.kind === 'sock.peerClosed') return this.drop('Portal closed the connection');
    if (ev.kind !== 'sock.data') return [];
    if (ev.pdu.meta.protectedBy !== 'tls') return this.drop('TLS required');
    const records = c.inbox.read(ev.data);
    if (!records) return this.drop('Invalid portal reply');
    const out:Action[] = [];
    for (const record of records) {
      if (this.channel !== c) break;
      out.push(...this.input(c,record));
    }
    return out;
  }

  snapshot() {
    const p = this.policy;
    if (!this.channel && !this.job && !this.history.length && !p?.trust && !p?.routes.size) return {};
    const c = this.channel;
    return {vpn:{state:c?.state ?? 'offline',...(c && {gateway:c.gateway,user:c.user}),...(this.lastReason && {reason:this.lastReason}),
      trust:p?.trust && {...p.trust},routes:[...(p?.routes ?? [])].map(([host,route])=>({host,route})),
      busy:!!this.job,history:this.history.map(r=>({...r}))}};
  }
}
