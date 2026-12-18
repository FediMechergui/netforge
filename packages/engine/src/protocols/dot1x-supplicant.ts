/** Wired supplicant. The host daemon owns its lifetime and configuration. */
import {readRecoverableSecret} from '../cli/secrets.js';
import type {Action,ProcessCtx} from '../contracts/process.js';
import {ETHERTYPE_EAPOL,type Pdu} from '../contracts/pdu.js';
import {SEC} from '../contracts/time.js';
import {eapIdentity,eapProof,PAE_GROUP,readEap,validIdentity} from '../pdu/codecs/eap.js';

export function paeFrame(ctx:ProcessCtx,port:string,packetType:0|1|2,tag:string,eap?:Uint8Array,triggeredBy?:number):Action {
  const pdu = ctx.newPdu([
    {proto:'ethernet',fields:{dst:PAE_GROUP,src:ctx.macOf(port),type:ETHERTYPE_EAPOL}},
    {proto:'eapol',fields:{version:2,packetType,...(eap && {eap})}},
  ], {tag,...(triggeredBy !== undefined && {triggeredBy})});
  return {type:'send',port,pdu};
}

export function paePayload(pdu:Pdu) {
  if (pdu.layers[1]?.proto !== 'eapol' || pdu.layers[0]?.fields.dst !== PAE_GROUP) return;
  const f = pdu.layers[1].fields;
  if (f.version !== 1 && f.version !== 2) return;
  return {type:f.packetType,eap:readEap(f.eap),bytes:f.eap};
}

interface Adapter {
  user:string;
  key:string;
  compliant:boolean;
  state:string;
  id?:number;
  peer?:string;
  starts:number;
  proofSent:boolean;
}
const timer = (port:string,seconds:number):Action => ({type:'timer',key:'dot1x:' + port,delay:seconds*SEC});
const cancel = (port:string):Action => ({type:'cancelTimer',key:'dot1x:' + port});
export class WiredSupplicant {
  private readonly clients = new Map<string,Adapter>();

  sync(ctx:ProcessCtx,port:string,up = ctx.ports.get(port)?.operUp):Action[] {
    const old = this.clients.get(port);
    const section = ctx.config.root.children.find(n => n.key === 'interface' && n.args[0] === port);
    const profile = section?.children.find(n => n.key === 'dot1x' && n.args[0] === 'credentials');
    const user = profile?.args[1];
    const key = profile?.args[2] === 'key' && readRecoverableSecret(profile.args.slice(3).join(' '));
    if (ctx.ports.get(port)?.spec.kind !== 'ethernet' || !user || !validIdentity(user) || !key) {
      this.clients.delete(port);
      if (!old) return [];
      return up ? [cancel(port),paeFrame(ctx,port,2,'eapol-logoff')] : [cancel(port)];
    }
    const compliant = section?.children.some(n => n.key === 'dot1x' && n.args[0] === 'posture' && n.args[1] === 'compliant') === true;
    const next:Adapter = {user,key,compliant,state:old?.state ?? 'disconnected',starts:0,proofSent:false};
    this.clients.set(port,next);
    this.move(ctx,port,next,up ? 'connecting' : 'disconnected',up ? 'request admission' : 'link down');
    return up ? this.tick(ctx,port) : [cancel(port)];
  }

  tick(ctx:ProcessCtx,port:string):Action[] {
    const client = this.clients.get(port);
    if (!client) return [];
    if (client.state === 'connecting' && client.starts < 3) {
      ++client.starts;
      return [paeFrame(ctx,port,1,'eapol-start'),timer(port,3)];
    }
    if (client.state === 'connecting' || client.state === 'authenticating')
      this.move(ctx,port,client,'timeout','no response from authenticator');
    return [];
  }

  private move(ctx:ProcessCtx,port:string,client:Adapter,to:string,cause:string) {
    const from = client.state;
    if (from !== to) ctx.transition('dot1x',cause,{machine:'dot1x',subject:port,port,from,to,cause});
    client.state = to;
  }

  receive(ctx:ProcessCtx,pdu:Pdu,port:string):Action[] {
    const out:Action[] = [{type:'consume',pdu}];
    const client = this.clients.get(port), eap = paePayload(pdu)?.eap;
    const peer = pdu.layers[0]?.fields.src;
    if (!client || !eap || typeof peer !== 'string') return out;
    if (eap.kind === 'request') {
      client.peer = peer;
      client.id = eap.id;
      client.proofSent = false;
      this.move(ctx,port,client,'authenticating','identity requested');
      out.push(paeFrame(ctx,port,0,'eap-identity',eapIdentity(eap.id,client.user),pdu.id),timer(port,60));
    } else if (client.peer === peer && client.state === 'authenticating' && client.id !== undefined) {
      if (eap.kind === 'challenge' && eap.id === ((client.id + 1) & 255)) {
        client.id = eap.id;
        client.proofSent = true;
        out.push(paeFrame(ctx,port,0,'eap-posture',eapProof(eap.id,eap.nonce,client.user,client.key,client.compliant),pdu.id),timer(port,60));
      } else if (eap.id === client.id && ((eap.kind === 'success' && client.proofSent) || eap.kind === 'failure')) {
        out.push(cancel(port));
        this.move(ctx,port,client,eap.kind === 'success' ? 'authorized' : 'rejected','EAP ' + eap.kind);
      }
    }
    return out;
  }

  snapshot() {
    return [...this.clients].map(([port,c]) => ({port,user:c.user,compliant:c.compliant,state:c.state}));
  }
}
