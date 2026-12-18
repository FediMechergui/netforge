import {hmac} from '@noble/hashes/hmac.js';
import {sha256} from '@noble/hashes/sha2.js';
import {bytesToHex, utf8ToBytes} from '@noble/hashes/utils.js';
import {readRecoverableSecret} from '../cli/secrets.js';
import type {ProcessCtx} from '../contracts/process.js';
import {SEC} from '../contracts/time.js';
import {eapChallenge,eapProof,eapResult,readEap} from '../pdu/codecs/eap.js';
import {readRadiusEapRequest,radiusEapReply} from '../pdu/codecs/radius.js';

interface Challenge { binding:string; deadline:number; nonce:Uint8Array; id:number }

/** A separate identity store prevents a device identity granting a management shell. */
export class AdmissionDirectory {
  private readonly pending = new Map<string, Challenge>();
  private seq = 0;

  reset() { this.pending.clear(); }

  answer(ctx:ProcessCtx, request:Uint8Array, peer:string, secret:string) {
    const r = readRadiusEapRequest(request,secret);
    if (!r) return;
    const packet = readEap(r.eap);
    if (!packet) return;
    for (const [id,c] of this.pending) if (ctx.now >= c.deadline) this.pending.delete(id);
    const binding = JSON.stringify([peer,r.nas,r.port,r.station,r.user]);
    if (packet.kind === 'identity' && packet.user === r.user && !r.state) {
      const id = (packet.id + 1) & 255;
      const seed = utf8ToBytes(JSON.stringify([ctx.deviceId,ctx.now,++this.seq,binding]));
      const bytes = hmac(sha256,utf8ToBytes(secret),seed);
      const state = bytes.slice(0,16), nonce = bytes.slice(16);
      if (this.pending.size >= 128) this.pending.delete(this.pending.keys().next().value!);
      this.pending.set(bytesToHex(state),{binding,deadline:ctx.now + 30*SEC,nonce,id});
      return {user:r.user,result:'challenge',data:radiusEapReply(request,11,eapChallenge(id,nonce),secret,state)};
    }
    if (packet.kind !== 'proof' || !r.state) return;
    const token = bytesToHex(r.state), c = this.pending.get(token);
    if (!c || c.binding !== binding || c.id !== packet.id) return;
    this.pending.delete(token);
    const node = ctx.config.root.children.find(n => n.key === 'nac' && n.args[0] === 'user' && n.args[1] === r.user && n.args[2] === 'key');
    const key = node && readRecoverableSecret(node.args.slice(3).join(' '));
    let match = false;
    if (key) {
      const expected = eapProof(packet.id,c.nonce,r.user,key,packet.compliant);
      let diff = 0;
      for (let i = 0; i < expected.length; ++i) diff |= expected[i]! ^ r.eap[i]!;
      match = diff === 0;
    }
    const accept = match && packet.compliant;
    const result = accept ? 'admitted' : match ? 'posture denied' : 'identity denied';
    return {user:r.user,result,data:radiusEapReply(request,accept ? 2 : 3,eapResult(c.id,accept),secret)};
  }
}
