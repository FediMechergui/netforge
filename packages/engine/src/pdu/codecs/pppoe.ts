/** RFC 2516 discovery and session frames inside Ethernet II. Only the PPP protocol
 * field crosses this carrier. Address, control and FCS belong to serial PPP.
 */
import type { Codec, DecodedLayer, FieldValue } from '../../contracts/pdu.js';
import { bytesField, numField, readU16, strField, writeU16 } from '../checksum.js';
import { nextProto } from './dispatch.js';
import { PPPOE_CODE, PPPOE_MTU, PPPOE_HEADER, PPPOE_PADI_MAX, pppoeCodeName } from '../../core/pppoe.js';

const discovery = 'pppoe-discovery';
const session = 'pppoe-session';
const utf8 = new TextEncoder();
const decodeText = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});
type Fields = Record<string, FieldValue>;
const tags = [
  [0x0101, 'serviceName', 'text'],
  [0x0102, 'acName', 'text'],
  [0x0103, 'hostUniq', 'bytes'],
  [0x0104, 'acCookie', 'bytes'],
  [0x0110, 'relayId', 'bytes'],
  [0x0201, 'serviceError', 'text'],
  [0x0202, 'systemError', 'text'],
  [0x0203, 'genericError', 'text'],
] as const;
const {PADI, PADO, PADR, PADS, PADT} = PPPOE_CODE;

function discoveryError(f: Fields, size: number): string | undefined {
  const {code, sessionId: id} = f;
  if (typeof code !== 'number' || !pppoeCodeName(code)) return 'Unrecognized discovery code';
  if (typeof id !== 'number' || id < 0 || id >= 0xffff) return 'Invalid session ID';
  if (size > (code === PADI ? PPPOE_PADI_MAX : 1500)) return 'Discovery frame too large';
  if (code === PADT) return id === 0 ? 'PADT needs an active session ID' : undefined;
  if (code === PADS) {
    const failed = f.serviceError !== undefined || f.systemError !== undefined || f.genericError !== undefined;
    if (failed) return id === 0 ? undefined : 'A rejected session must have ID zero';
    if (id === 0) return 'PADS needs a session ID or an error tag';
  } else if (id !== 0) return 'Discovery must start with session ID zero';
  if (typeof f.serviceName !== 'string') return 'Missing Service-Name tag';
  if (code === PADO && !f.acName) return 'Missing AC-Name tag';
  return undefined;
}

function header(code: number, id: number, length: number): Uint8Array {
  const out = new Uint8Array(PPPOE_HEADER + length);
  out[0] = 0x11;
  out[1] = code;
  writeU16(out, 2, id);
  writeU16(out, 4, length);
  return out;
}

function readHeader(bytes: Uint8Array, off: number, length: number): DecodedLayer {
  const available = Math.max(0, Math.min(length, bytes.length - off));
  if (available < PPPOE_HEADER) return {fields:{}, fieldRanges:{}, headerLength:available, length:available, error:'partial'};
  const n = readU16(bytes, off + 4);
  const fields = {version: bytes[off]! >>> 4, type: bytes[off]! & 15, code: bytes[off+1]!, sessionId: readU16(bytes, off+2), length: n};
  const result: DecodedLayer = {
    fields, headerLength: PPPOE_HEADER, length: Math.min(available, PPPOE_HEADER + n),
    fieldRanges: {version:[off,1], type:[off,1], code:[off+1,1], sessionId:[off+2,2], length:[off+4,2]},
  };
  if (bytes[off] !== 0x11) result.error = 'Unsupported PPPoE version or type';
  else if (PPPOE_HEADER + n > available) result.error = 'partial';
  return result;
}

function encodeDiscovery(f: Fields, payload: Uint8Array): Uint8Array {
  if (payload.length) throw new Error('Discovery carries tags only');
  const code = numField(discovery, f, 'code', null), id = numField(discovery, f, 'sessionId', 0);
  let size = 0;
  const parts: [number, Uint8Array][] = [];
  for (const [type, key, kind] of tags) {
    if (f[key] == null) continue;
    const value = kind === 'text' ? utf8.encode(strField(discovery, f, key, null)) : bytesField(discovery, f, key);
    size += 4 + value.length;
    parts.push([type, value]);
  }
  const problem = discoveryError({...f, code, sessionId:id}, PPPOE_HEADER + size);
  if (problem) throw new Error(problem);
  const out = header(code, id, size);
  let at = PPPOE_HEADER;
  for (const [type, value] of parts) {
    writeU16(out, at, type);
    writeU16(out, at+2, value.length);
    out.set(value, at+4);
    at += 4 + value.length;
  }
  return out;
}

function decodeDiscovery(bytes: Uint8Array, off: number, length: number): DecodedLayer {
  const layer = readHeader(bytes, off, length);
  if (layer.error) return layer;
  const n = layer.length!;
  layer.headerLength = n;
  if (n > 1500) return {...layer, error:'Discovery frame too large'};
  const end = off + n;
  let at = off + PPPOE_HEADER;
  while (at < end) {
    if (end - at < 4) return {...layer, error:'Truncated discovery tag'};
    const type = readU16(bytes, at), count = readU16(bytes, at + 2);
    at += 4;
    if (at + count > end) return {...layer, error:'Invalid discovery tag length'};
    if (type === 0) {
      if (count) return {...layer, error:'Invalid End-Of-List tag'};
      break;
    }
    const tag = tags.find(t => t[0] === type);
    if (tag) {
      const [, key, kind] = tag;
      if (layer.fields[key] !== undefined) {
        // An offer may advertise additional services after echoing the requested one.
        if (key !== 'serviceName' || layer.fields.code !== PADO) return {...layer, error:'Duplicate ' + key + ' tag'};
      } else {
        const value = bytes.subarray(at, at+count);
        try { layer.fields[key] = kind === 'text' ? decodeText.decode(value) : value.slice(); }
        catch { return {...layer, error:'Invalid UTF-8 in ' + key}; }
        layer.fieldRanges[key] = [at, count];
      }
    }
    at += count;
  }
  const problem = discoveryError(layer.fields, n);
  if (problem) layer.error = problem;
  return layer;
}

function encodeSession(f: Fields, payload: Uint8Array): Uint8Array {
  const id = numField(session, f, 'sessionId', null), protocol = numField(session, f, 'protocol', null);
  if (id <= 0 || id >= 0xffff || numField(session, f, 'code', 0) !== 0) throw new Error('Invalid PPPoE session header');
  if (protocol < 0 || protocol > 0xffff || (protocol & 0x101) !== 1) throw new Error('Invalid PPP protocol');
  if (payload.length > PPPOE_MTU) throw new Error('PPPoE MTU exceeded');
  const out = header(0, id, 2 + payload.length);
  writeU16(out, PPPOE_HEADER, protocol);
  out.set(payload, PPPOE_HEADER + 2);
  return out;
}

function decodeSession(bytes: Uint8Array, off: number, length: number): DecodedLayer {
  const layer = readHeader(bytes, off, length);
  if (layer.error) return layer;
  const {code, sessionId} = layer.fields;
  if (code !== 0 || sessionId === 0 || sessionId === 0xffff) return {...layer, error:'Invalid PPPoE session header'};
  const n = layer.length! - PPPOE_HEADER - 2;
  if (n < 0 || n > PPPOE_MTU) return {...layer, error:'Invalid PPPoE session length'};
  const protocol = readU16(bytes, off+PPPOE_HEADER);
  if ((protocol & 0x101) !== 1) return {...layer, error:'Invalid PPP protocol'};
  layer.headerLength += 2;
  layer.fields.protocol = protocol;
  layer.fieldRanges.protocol = [off+PPPOE_HEADER, 2];
  if (n) layer.next = {proto:nextProto('ppp.proto',protocol), offset:off+layer.headerLength, length:n};
  return layer;
}

const derived = Object.freeze({length: 'Other'} as const);
export const pppoeDiscoveryCodec: Codec = {
  proto: discovery, defaults:Object.freeze({sessionId:0}), derived,
  encode:encodeDiscovery, decode:decodeDiscovery,
  summarize(f) {
    const code = pppoeCodeName(Number(f.code)) ?? 'Discovery';
    const note = f.serviceError ?? f.systemError ?? f.genericError ?? f.acName ?? f.serviceName;
    return ('PPPoE ' + code + (f.sessionId ? ' #' + f.sessionId : '') + (note ? ' ' + note : '')).slice(0, 90);
  },
};
export const pppoeSessionCodec: Codec = {
  proto:session, defaults:Object.freeze({code:0}), derived, encode:encodeSession, decode:decodeSession,
  summarize(f) { return 'PPPoE #' + f.sessionId + ' ' + nextProto('ppp.proto', Number(f.protocol)); },
};
