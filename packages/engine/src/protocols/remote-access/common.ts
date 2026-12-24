import type {ConfigNode} from '../../contracts/config.js';
import type {Action, ProcessRequest} from '../../contracts/process.js';
import type {HttpResultEvent} from '../../contracts/transport.js';
import {isIpv4, ipv4ToU32} from '../../contracts/addr.js';
import {SEC} from '../../contracts/time.js';
import {configTextLinesOf} from '../../cli/config-text.js';

export const VALID_NAME = '^[a-zA-Z0-9_.-]{1,48}$';
export const VALID_PATH = '^/[a-zA-Z0-9_/-]{0,95}$';
export const nameOk = (s:unknown):s is string => typeof s === 'string' && new RegExp(VALID_NAME).test(s);
export const pathOk = (s:unknown):s is string => typeof s === 'string' && new RegExp(VALID_PATH).test(s);
export function hostOk(a:unknown):a is string {
  if (typeof a !== 'string' || !isIpv4(a)) return false;
  const first = ipv4ToU32(a) >>> 24;
  return first > 0 && first < 224 && first !== 127;
}
type Identity = {name:string;issuer:string;status:'valid'|'expired'|'revoked'};
export type Policy = {
  enabled:boolean;
  identity?:Identity;
  users:Map<string,{code:string;active:boolean}>;
  published:Map<string,boolean>;
  trust?:{name:string;issuer:string};
  routes:Map<string,'direct'|'tunnel'>;
};

/** All identities are fixture values. Neither real certificates nor external sockets are involved. */
export function policy(root:ConfigNode):Policy {
  const p:Policy = {enabled:false,users:new Map(),published:new Map(),routes:new Map()};
  for (const {tokens,negate,context} of configTextLinesOf(root)) {
    if (context.length || negate) continue;
    const [cmd,kind,a,b,c] = tokens;
    if (cmd === 'service' && kind === 'vpn') p.enabled = a === 'on';
    if (cmd !== 'vpn') continue;
    if (kind === 'identity' && nameOk(a) && nameOk(b) && (c === 'valid' || c === 'expired' || c === 'revoked')) {
      p.identity = {name:a,issuer:b,status:c};
    }
    if (kind === 'trust' && nameOk(a) && nameOk(b)) p.trust = {name:a,issuer:b};
    if (kind === 'user' && nameOk(a) && nameOk(b) && (p.users.size < 64 || p.users.has(a))) p.users.set(a,{code:b,active:c === 'active'});
    if (kind === 'publish' && hostOk(a) && pathOk(b) && (p.published.size < 64 || p.published.has(a+b))) p.published.set(a+b,c === 'allow');
    if (kind === 'route' && hostOk(a) && (b === 'tunnel' || b === 'direct') && (p.routes.size < 64 || p.routes.has(a))) p.routes.set(a,b);
  }
  return p;
}

export const tcp = (req:Extract<ProcessRequest,{kind:`tcp.${string}`}>):Action => ({type:'request',to:'tcp',req});
export const close = (socket:string) => tcp({kind:'tcp.close',socket});
export const send = (socket:string, message:unknown) => tcp({kind:'tcp.send',socket,
  data:new TextEncoder().encode(JSON.stringify(message)+'\n')});
export const web = (token:string,host:string,path:string,owner:'http-client'|'http-server'):Action =>
  ({type:'request',to:'http-client',req:{kind:'http.request',owner,token,method:'GET',url:'http://'+host+path,timeoutNs:8*SEC}});
export function page(ev:HttpResultEvent) {
  if (ev.error || !ev.status) return {kind:'error',message:'Web service unavailable'};
  if ((ev.body?.length ?? 0) > 4096) return {kind:'error',message:'Page exceeds the lab limit'};
  return {kind:'page',status:ev.status,text:new TextDecoder().decode(ev.body)};
}

export type RecordData = Record<string,unknown>;
/** Reassemble small newline-delimited records across TCP segments, with a bound on unfinished input. */
export class Records {
  private readonly decoder = new TextDecoder('utf-8',{fatal:true});
  private buffer = '';
  read(bytes:Uint8Array): RecordData[] | undefined {
    if (bytes.length > 32768) return;
    try {
      this.buffer += this.decoder.decode(bytes,{stream:true});
      const parts = this.buffer.split('\n');
      this.buffer = parts.pop()!;
      if (parts.length > 8 || this.buffer.length > 28672) return;
      const result:RecordData[] = [];
      for (const part of parts) {
        if (part.length > 28672) return;
        const line:unknown = JSON.parse(part);
        if (!line || typeof line !== 'object' || Array.isArray(line)) return;
        result.push(line as RecordData);
      }
      return result;
    } catch { return; }
  }
}
