/** RFC 3748 packet envelope. Method 255 is a NetForge classroom exercise.
 * A recorded proof binds an identity and posture to one simulator challenge.
 * It is never a credential or client for a real authentication service. */
import {hmac} from '@noble/hashes/hmac.js';
import {sha256} from '@noble/hashes/sha2.js';
import {concatBytes, utf8ToBytes} from '@noble/hashes/utils.js';

export const PAE_GROUP = '01:80:c2:00:00:03';
export const validIdentity = (s:string) => /^[A-Za-z0-9_.@-]{1,48}$/.test(s);
type Packet = {id:number} & (
  | {kind:'request'}
  | {kind:'identity'; user:string}
  | {kind:'challenge'; nonce:Uint8Array}
  | {kind:'proof'; compliant:boolean; proof:Uint8Array}
  | {kind:'success' | 'failure'}
);

function packet(code:number,id:number,type:number,payload:Uint8Array) {
  return concatBytes(Uint8Array.of(code,id,0,payload.length + 5,type),payload);
}
export const eapRequest = (id:number) => packet(1,id,1,new Uint8Array());
export const eapIdentity = (id:number,user:string) => packet(2,id,1,utf8ToBytes(user));
export const eapChallenge = (id:number,nonce:Uint8Array) => packet(1,id,255,nonce);
export const eapResult = (id:number,success:boolean) => Uint8Array.of(success ? 3 : 4,id,0,4);
export function eapProof(id:number,nonce:Uint8Array,user:string,key:string,compliant:boolean) {
  const posture = Uint8Array.of(Number(compliant));
  const input = concatBytes(utf8ToBytes('NF-DOT1X/1'),Uint8Array.of(id),nonce,posture,utf8ToBytes(user));
  return packet(2,id,255,concatBytes(posture,hmac(sha256,utf8ToBytes(key),input)));
}

export function readEap(bytes:unknown): Packet | undefined {
  if (!(bytes instanceof Uint8Array) || bytes.length < 4 || bytes[2] !== 0 || bytes[3] !== bytes.length) return;
  const code = bytes[0], id = bytes[1]!, type = bytes[4];
  if (bytes.length === 4 && (code === 3 || code === 4)) return {id,kind:code === 3 ? 'success' : 'failure'};
  if (type === 1) {
    if (code === 1 && bytes.length === 5) return {id,kind:'request'};
    const user = new TextDecoder().decode(bytes.subarray(5));
    if (code === 2 && validIdentity(user)) return {id,kind:'identity',user};
  }
  if (type === 255 && code === 1 && bytes.length === 21) return {id,kind:'challenge',nonce:bytes.slice(5)};
  if (type === 255 && code === 2 && bytes.length === 38 && bytes[5]! < 2)
    return {id,kind:'proof',compliant:bytes[5] === 1,proof:bytes.slice(6)};
  return;
}
