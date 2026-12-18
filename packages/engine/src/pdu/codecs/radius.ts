/** RADIUS frames for the virtual network only. Model time and a per-device
 * sequence make request IDs repeatable. No host transport or real credentials. */
import { hmac } from '@noble/hashes/hmac.js';
import { md5 } from '@noble/hashes/legacy.js';
import { concatBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import { readU32, writeU32 } from '../checksum.js';

export const RADIUS_ACCESS = 1812;
export const RADIUS_ACCOUNTING = 1813;
const HEADER = 20;
const LIMIT = 4096;
const zero = new Uint8Array(16);
export type RadiusEvent = 'Start' | 'Stop';
export type RadiusRequest =
  | { type: 'Login'; nas: string; user: string; password: string }
  | { type: RadiusEvent; nas: string; user: string; session: string; seconds: number };
export type RadiusResult = 'admin' | 'operator' | 'reject' | 'ack';
interface Header {
  code: number;
  id: number;
  attrs: Map<number, Uint8Array>;
  authenticator: Uint8Array;
  mac?: number;
}

function same(a: Uint8Array, b: Uint8Array) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i]! ^ b[i]!;
  return diff === 0;
}
function attr(type: number, bytes: Uint8Array) {
  if (bytes.length < 1 || bytes.length > 253) throw new RangeError('Invalid RADIUS attribute size.');
  return concatBytes(Uint8Array.of(type, bytes.length + 2), bytes);
}
function integer(value: number) {
  const bytes = new Uint8Array(4);
  writeU32(bytes, 0, value);
  return bytes;
}

function frame(code: number, id: number, auth: Uint8Array, attributes: Uint8Array[], key: Uint8Array) {
  const access = code <= 3 || code === 11;
  // The Message-Authenticator is first. Sign it with an empty value, then sign the reply.
  const bytes = concatBytes(Uint8Array.of(code, id, 0, 0), auth, ...(access ? [attr(80, zero)] : []), ...attributes);
  if (bytes.length > LIMIT || !Number.isInteger(id) || id < 0 || id > 255) throw new RangeError('Invalid RADIUS frame.');
  bytes[2] = bytes.length >>> 8;
  bytes[3] = bytes.length & 255;
  if (access) bytes.set(hmac(md5, key, bytes), HEADER + 2);
  if (code !== 1) bytes.set(md5(concatBytes(bytes, key)), 4);
  return bytes;
}

function parse(bytes: Uint8Array): Header | undefined {
  if (bytes.length < HEADER || bytes.length > LIMIT || bytes[2]! * 256 + bytes[3]! !== bytes.length) return;
  const packet: Header = {code: bytes[0]!, id: bytes[1]!, attrs: new Map(), authenticator: bytes.slice(4, HEADER)};
  for (let i = HEADER; i < bytes.length;) {
    const type = bytes[i]!, size = bytes[i + 1];
    if (size === undefined || size < 3 || size > bytes.length - i || packet.attrs.has(type)) return;
    if (type === 80) {
      if (size !== 18) return;
      packet.mac = i + 2;
    }
    packet.attrs.set(type, bytes.slice(i + 2, i + size));
    i += size;
  }
  return packet;
}

function verified(bytes: Uint8Array, packet: Header, key: Uint8Array, requestAuth: Uint8Array) {
  const copy = bytes.slice();
  copy.set(requestAuth, 4);
  if (packet.code !== 1 && !same(md5(concatBytes(copy, key)), packet.authenticator)) return false;
  if (packet.code > 3 && packet.code !== 11) return true;
  if (packet.mac === undefined) return false;
  copy.set(zero, packet.mac);
  return same(hmac(md5, key, copy), packet.attrs.get(80)!);
}

// RFC 2865 section 5.2, at most eight blocks in the teaching model.
function transform(input: Uint8Array, key: Uint8Array, auth: Uint8Array, reading: boolean) {
  const output = new Uint8Array(input.length);
  let last = auth;
  for (let i = 0; i < input.length; i += 16) {
    const block = md5(concatBytes(key, last));
    for (let j = 0; j < 16; j++) output[i + j] = input[i + j]! ^ block[j]!;
    last = (reading ? input : output).subarray(i, i + 16);
  }
  return output;
}

function text(bytes: Uint8Array | undefined) {
  if (!bytes?.length) return;
  try {
    const value = new TextDecoder('utf-8', {fatal: true}).decode(bytes);
    if (!/[\u0000-\u001f\u007f]/.test(value)) return value;
  } catch { return; }
}

export function radiusRequest(req: RadiusRequest, id: number, nonce: string, secret: string) {
  const key = utf8ToBytes(secret);
  const attributes = [attr(1, utf8ToBytes(req.user)), attr(32, utf8ToBytes(req.nas))];
  if (req.type === 'Login') {
    const auth = md5(utf8ToBytes(nonce));
    const plain = utf8ToBytes(req.password);
    if (plain.length > 128 || req.password.includes('\0')) throw new RangeError('Unsupported RADIUS password.');
    const padded = new Uint8Array(Math.max(1, Math.ceil(plain.length / 16)) * 16);
    padded.set(plain);
    attributes.push(attr(2, transform(padded, key, auth, false)));
    return frame(1, id, auth, attributes, key);
  }
  attributes.push(attr(40, integer(req.type === 'Start' ? 1 : 2)), attr(44, utf8ToBytes(req.session)));
  if (req.type === 'Stop') attributes.push(attr(46, integer(req.seconds)));
  return frame(4, id, zero, attributes, key);
}

export function readRadiusRequest(bytes: Uint8Array, secret: string): RadiusRequest | undefined {
  const p = parse(bytes);
  if (!p || (p.code !== 1 && p.code !== 4)) return;
  const key = utf8ToBytes(secret);
  if (!verified(bytes, p, key, p.code === 1 ? p.authenticator : zero)) return;
  const user = text(p.attrs.get(1)), nas = text(p.attrs.get(32));
  if (!user || !nas) return;
  if (p.code === 1) {
    const value = p.attrs.get(2);
    if (!value || value.length > 128 || value.length % 16) return;
    const plain = transform(value, key, p.authenticator, true);
    let end = plain.length;
    while (end && plain[end - 1] === 0) end--;
    const password = end === 0 ? '' : text(plain.subarray(0, end));
    return password === undefined ? undefined : {type: 'Login', nas, user, password};
  }
  const session = text(p.attrs.get(44)), kind = p.attrs.get(40), seconds = p.attrs.get(46);
  if (!session || kind?.length !== 4 || (seconds && seconds.length !== 4)) return;
  const status = readU32(kind, 0);
  if (status !== 1 && status !== 2) return;
  return {type: status === 1 ? 'Start' : 'Stop', nas, user, session, seconds: seconds ? readU32(seconds, 0) : 0};
}

export function radiusResponse(request: Uint8Array, result: RadiusResult, secret: string) {
  const code = result === 'ack' ? 5 : result === 'reject' ? 3 : 2;
  const attrs = code === 2 ? [attr(6, integer(result === 'admin' ? 6 : 7))] : [];
  return frame(code, request[1]!, request.slice(4, HEADER), attrs, utf8ToBytes(secret));
}

export function readRadiusResponse(bytes: Uint8Array, request: Uint8Array, secret: string): RadiusResult | undefined {
  const p = parse(bytes);
  if (!p || p.id !== request[1] || request.length < HEADER || !verified(bytes, p, utf8ToBytes(secret), request.slice(4, HEADER))) return;
  if (request[0] === 4) return p.code === 5 ? 'ack' : undefined;
  if (request[0] !== 1) return;
  if (p.code === 3) return 'reject';
  const level = p.attrs.get(6);
  if (p.code !== 2 || level?.length !== 4) return;
  const role = readU32(level, 0);
  return role === 6 ? 'admin' : role === 7 ? 'operator' : undefined;
}

/** One short EAP message per authenticated RADIUS datagram (RFC 3579).
 * The pass-through switch never needs an endpoint key. */
export interface RadiusEap {
  user: string;
  nas: string;
  station: string;
  port: string;
  eap: Uint8Array;
  state?: Uint8Array;
}
export function radiusEapRequest(r: RadiusEap, id: number, nonce: string, secret: string) {
  return frame(1, id, md5(utf8ToBytes(nonce)), [
    attr(1, utf8ToBytes(r.user)), attr(32, utf8ToBytes(r.nas)), attr(87, utf8ToBytes(r.port)),
    attr(31, utf8ToBytes(r.station)), attr(61, integer(15)), attr(79, r.eap),
    ...(r.state ? [attr(24, r.state)] : []),
  ], utf8ToBytes(secret));
}

export function readRadiusEapRequest(bytes: Uint8Array, secret: string): RadiusEap | undefined {
  const p = parse(bytes);
  if (!p || p.code !== 1 || p.attrs.has(2) || !p.attrs.has(79) || !verified(bytes,p,utf8ToBytes(secret),p.authenticator)) return;
  const user = text(p.attrs.get(1)), nas = text(p.attrs.get(32)), port = text(p.attrs.get(87)), station = text(p.attrs.get(31));
  const eap = p.attrs.get(79), state = p.attrs.get(24);
  if (!user || !nas || !port || !station || !eap || (state && state.length !== 16)) return;
  return {user,nas,port,station,eap,...(state && {state})};
}

export function radiusEapReply(request: Uint8Array, code: 2 | 3 | 11, eap: Uint8Array, secret: string, state?: Uint8Array) {
  return frame(code,request[1]!,request.slice(4,HEADER),[attr(79,eap),...(state ? [attr(24,state)] : [])],utf8ToBytes(secret));
}

export function readRadiusEapReply(bytes: Uint8Array, request: Uint8Array, secret: string) {
  const p = parse(bytes);
  if (!p || p.id !== request[1] || request[0] !== 1 || request.length < HEADER || ![2,3,11].includes(p.code)
    || !verified(bytes,p,utf8ToBytes(secret),request.slice(4,HEADER))) return;
  const eap = p.attrs.get(79), state = p.attrs.get(24);
  if (!eap || (p.code === 11 ? state?.length !== 16 : state !== undefined)) return;
  return {code:p.code,eap,state};
}

/** Only public metadata is inspectable in the packet view. This does not authenticate the frame. */
export function radiusSummary(bytes: Uint8Array) {
  const p = parse(bytes);
  if (!p) return;
  const name = p.code === 11 ? 'Access-Challenge' : (['', 'Access-Request', 'Access-Accept', 'Access-Reject', 'Accounting-Request', 'Accounting-Response'])[p.code];
  if (!name) return;
  const status = p.attrs.get(40), type = status?.length === 4 ? readU32(status, 0) : undefined;
  return {name, id: p.id, user: text(p.attrs.get(1)), nas: text(p.attrs.get(32)), session: text(p.attrs.get(44)),
    event: type === 1 ? 'Start' : type === 2 ? 'Stop' : undefined, signed: p.mac !== undefined};
}
