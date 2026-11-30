/**
 * SNMPv3 USM wire protection. MD5 key localization and HMAC-MD5-96 follow RFC 3414.
 * Per P3c M-18, SHA is a domain-separated simulated tag. Privacy is a deterministic
 * simulated cipher over the real BER ScopedPDU, not AES. Neither simulated primitive
 * is suitable for protecting real data. No key or decrypted payload enters the wire view.
 */
import type { FieldValue } from '../contracts/pdu.js';
import type { SnmpV3User } from '../contracts/process.js';
import { md5, md5Hex, md5HexOf } from '../core/md5.js';
import { decodeSnmpScopedPdu, encodeSnmpScopedPdu, snmpCodec, SNMP_VERSION } from '../pdu/codecs/snmp.js';

type Fields = Record<string, FieldValue>;
export interface SnmpEngineClock { id: Uint8Array; boots: number; time: number }
export const USM_ERRORS = {
  unsupportedSecurityLevel: '1.3.6.1.6.3.15.1.1.1.0',
  notInTimeWindow: '1.3.6.1.6.3.15.1.1.2.0',
  unknownUserName: '1.3.6.1.6.3.15.1.1.3.0',
  unknownEngineId: '1.3.6.1.6.3.15.1.1.4.0',
  wrongDigest: '1.3.6.1.6.3.15.1.1.5.0',
  decryptionError: '1.3.6.1.6.3.15.1.1.6.0',
} as const;
export type UsmError = keyof typeof USM_ERRORS;
const EMPTY = new Uint8Array(0), utf8 = new TextEncoder();
function concat(...parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0; for (const part of parts) { out.set(part, at); at += part.length; }
  return out;
}
export function sameSnmpBytes(a: FieldValue | undefined, b: Uint8Array): boolean {
  if (!(a instanceof Uint8Array) || a.length !== b.length) return false;
  let mismatch = 0; for (let n = 0; n < b.length; n++) mismatch |= a[n]! ^ b[n]!;
  return mismatch === 0;
}
/** Simulator-private engine ID, stable across reload and independent of names/addresses. */
export function snmpEngineId(deviceId: string): Uint8Array {
  return concat(Uint8Array.of(0x80, 0x00, 0x7e, 0xd9, 0x80), md5(utf8.encode(deviceId)));
}
export function snmpUserProblem(user: SnmpV3User | undefined): string | undefined {
  if (user === undefined || user.name.length < 1 || user.name.length > 32 || /[^\x20-\xff]/.test(user.name)) return 'a v3 user needs a name of 1–32 Latin-1 characters';
  if (!['noAuthNoPriv', 'authNoPriv', 'authPriv'].includes(user.level)) return 'invalid SNMP security level';
  const keyValid = (key: string | undefined): boolean => key !== undefined && utf8.encode(key).length >= 8 && utf8.encode(key).length <= 64;
  if (user.level !== 'noAuthNoPriv' && ((user.authProto !== 'md5' && user.authProto !== 'sha') || !keyValid(user.authKey))) return 'authentication requires md5 or sha and a key of 8–64 bytes';
  if (user.level === 'authPriv' && !keyValid(user.privKey)) return 'privacy requires a key of 8–64 bytes';
  return undefined;
}
export const snmpSecurityRank = (level: SnmpV3User['level']): number => level === 'authPriv' ? 3 : level === 'authNoPriv' ? 1 : 0;
/** RFC 3414 A.2/A.3: hash one mebibyte of repeated password, then localize to engine. */
export function localizeSnmpMd5(password: string, engineId: Uint8Array): Uint8Array {
  const source = utf8.encode(password);
  if (source.length === 0 || source.length > 1020 || engineId.length > 32) throw new Error('invalid USM key material');
  const repeated = new Uint8Array(1_048_576);
  for (let at = 0; at < repeated.length; at += source.length) repeated.set(source.subarray(0, Math.min(source.length, repeated.length - at)), at);
  const key = md5(repeated);
  return md5(concat(key, engineId, key));
}
export function snmpHmacMd5(key: Uint8Array, message: Uint8Array): Uint8Array {
  const k = key.length > 64 ? md5(key) : key, inner = new Uint8Array(64).fill(0x36), outer = new Uint8Array(64).fill(0x5c);
  for (let n = 0; n < k.length; n++) { inner[n] = inner[n]! ^ k[n]!; outer[n] = outer[n]! ^ k[n]!; }
  return md5(concat(outer, md5(concat(inner, message))));
}
function saltBytes(serial: number): Uint8Array {
  const salt = new Uint8Array(8), view = new DataView(salt.buffer);
  view.setUint32(0, Math.floor(serial / 0x100000000)); view.setUint32(4, serial >>> 0);
  return salt;
}
function simulatedPrivacy(bytes: Uint8Array, key: Uint8Array, clock: SnmpEngineClock, salt: Uint8Array): Uint8Array {
  const prefix = concat(utf8.encode('NetForge SNMP privacy simulation'), key, clock.id, saltBytes(clock.boots), saltBytes(clock.time), salt);
  const out = new Uint8Array(bytes.length);
  for (let at = 0; at < bytes.length; at += 16) {
    const mask = md5(concat(prefix, saltBytes(at / 16)));
    for (let n = 0; n < Math.min(16, bytes.length - at); n++) out[at + n] = bytes[at + n]! ^ mask[n]!;
  }
  return out;
}
export function snmpClockOf(fields: Fields): SnmpEngineClock | undefined {
  const { engineId: id, engineBoots: boots, engineTime: time } = fields;
  return id instanceof Uint8Array && id.length >= 5 && id.length <= 32 && typeof boots === 'number' && Number.isInteger(boots) && boots >= 0 && typeof time === 'number' && Number.isInteger(time) && time >= 0 ? { id, boots, time } : undefined;
}

/** Each daemon owns a bounded cache. It never retains plaintext passwords as cache keys. */
export function createSnmpUsm() {
  const keys = new Map<string, Uint8Array>();
  function keyOf(password: string, engineId: Uint8Array): Uint8Array {
    const name = `${md5Hex(password)}:${md5HexOf(engineId)}`;
    const existing = keys.get(name);
    if (existing !== undefined) { keys.delete(name); keys.set(name, existing); return existing; }
    const key = localizeSnmpMd5(password, engineId);
    if (keys.size >= 32) keys.delete(keys.keys().next().value!);
    keys.set(name, key); return key;
  }
  function digest(user: SnmpV3User, clock: SnmpEngineClock, bytes: Uint8Array): Uint8Array {
    const message = user.authProto === 'sha' ? concat(utf8.encode('NetForge simulated SHA tag'), bytes) : bytes;
    return snmpHmacMd5(keyOf(user.authKey!, clock.id), message).slice(0, 12);
  }
  function protect(pdu: Fields, user: SnmpV3User, clock: SnmpEngineClock, serial: number, reportable = false): Fields {
    const problem = snmpUserProblem(user); if (problem !== undefined) throw new Error(problem);
    const rank = snmpSecurityRank(user.level);
    const fields: Fields = { ...pdu, version: SNMP_VERSION.v3, msgFlags: rank | (reportable ? 4 : 0), securityModel: 3, engineId: clock.id, engineBoots: clock.boots, engineTime: clock.time, userName: user.name, authParams: rank ? new Uint8Array(12) : EMPTY, privParams: EMPTY, contextEngineId: clock.id, contextName: '' };
    if (rank === 3) {
      const salt = saltBytes(serial);
      fields.privParams = salt;
      fields.encrypted = simulatedPrivacy(encodeSnmpScopedPdu(fields), keyOf(user.privKey!, clock.id), clock, salt);
    }
    if (rank !== 0) fields.authParams = digest(user, clock, snmpCodec.encode(fields, EMPTY));
    // Decode the wire image so authPriv does not accidentally expose plaintext fields in app builders.
    const bytes = snmpCodec.encode(fields, EMPTY);
    return snmpCodec.decode(bytes, 0, bytes.length).fields;
  }
  function open(bytes: Uint8Array, fields: Fields, user: SnmpV3User): { ok: true; fields: Fields } | { ok: false; error: UsmError } {
    const clock = snmpClockOf(fields), flags = typeof fields.msgFlags === 'number' ? fields.msgFlags : 0, rank = flags & 3;
    if (clock === undefined || fields.securityModel !== 3) return { ok: false, error: 'unknownEngineId' };
    if (fields.userName !== user.name) return { ok: false, error: 'unknownUserName' };
    if (rank === 2 || flags > 7 || rank > snmpSecurityRank(user.level) || snmpUserProblem(user) !== undefined) return { ok: false, error: 'unsupportedSecurityLevel' };
    if (rank !== 0) {
      const layer = snmpCodec.decode(bytes, 0, bytes.length), range = layer.fieldRanges?.authParams;
      if (bytes.length > 65507 || range === undefined || range[1] !== 12) return { ok: false, error: 'wrongDigest' };
      const zeroed = bytes.slice(); zeroed.fill(0, range[0], range[0] + 12);
      if (!sameSnmpBytes(fields.authParams, digest(user, clock, zeroed))) return { ok: false, error: 'wrongDigest' };
    }
    let scoped = fields;
    if (rank === 3) {
      if (!(fields.encrypted instanceof Uint8Array) || fields.encrypted.length > 65507 || !(fields.privParams instanceof Uint8Array) || fields.privParams.length !== 8 || user.privKey === undefined) return { ok: false, error: 'decryptionError' };
      const decoded = decodeSnmpScopedPdu(simulatedPrivacy(fields.encrypted, keyOf(user.privKey, clock.id), clock, fields.privParams));
      if (decoded === undefined) return { ok: false, error: 'decryptionError' };
      scoped = { ...fields, ...decoded };
    }
    if (!sameSnmpBytes(scoped.contextEngineId, clock.id) || scoped.contextName !== '') return { ok: false, error: 'decryptionError' };
    return { ok: true, fields: scoped };
  }
  return { protect, open };
}
