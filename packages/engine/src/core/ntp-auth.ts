/** Symmetric NTP authentication for simulated peers. Verify the received bytes before using timestamps. */
import { cmac } from '@noble/ciphers/aes.js';
import { bytesToHex, equalBytes, hexToBytes } from '@noble/ciphers/utils.js';
import type { ConfigNode } from '../contracts/config.js';
import type { FieldValue, LayerView, PduView } from '../contracts/pdu.js';
import { readRecoverableSecret } from '../cli/secrets.js';
import { md5 } from './md5.js';
import { ntpCodec, NTP_PACKET_BYTES, NTP_SIGNED_BYTES } from '../pdu/codecs/ntp.js';

export const NTP_ALGORITHMS = ['cmac-aes-128', 'md5'] as const;
export interface NtpKey {
  id: number;
  algorithm: typeof NTP_ALGORITHMS[number];
  secret: Uint8Array;
}
export interface NtpTrust {
  required: boolean;
  keys: Map<number, NtpKey>;
  trusted: Set<number>;
}

export function ntpKeyId(s: string | undefined): number | undefined {
  return s && /^\d{1,5}$/.test(s) && +s > 0 && +s <= 65535 ? +s : undefined;
}

export function ntpKey(id: number, algorithm: string | undefined, value: string): NtpKey | undefined {
  const raw = readRecoverableSecret(value);
  if (!raw || !/^[!-~]+$/.test(raw)) return undefined;
  if (algorithm === 'cmac-aes-128') {
    if (/^[a-f\d]{32}$/i.test(raw)) return { id, algorithm, secret: hexToBytes(raw) };
    if (raw.length === 16) return { id, algorithm, secret: new TextEncoder().encode(raw) };
  }
  if (algorithm === 'md5' && raw.length <= 32) return { id, algorithm, secret: new TextEncoder().encode(raw) };
  return undefined;
}

export function readNtpTrust(root: ConfigNode): NtpTrust {
  const policy: NtpTrust = { required: false, keys: new Map(), trusted: new Set() };
  for (const entry of root.children) {
    if (entry.key !== 'ntp') continue;
    const [kind, number, algorithm, ...tokens] = entry.args;
    if (kind === 'authenticate') policy.required = true;
    const id = ntpKeyId(number);
    if (!id) continue;
    if (kind === 'trusted-key') policy.trusted.add(id);
    if (kind === 'authentication-key') {
      const key = ntpKey(id, algorithm, tokens.join(' '));
      if (key) policy.keys.set(id, key);
    }
  }
  return policy;
}

export function sameNtpKey(a: NtpKey | undefined, b: NtpKey | undefined) {
  return a === b || (!!a && !!b && a.id === b.id && a.algorithm === b.algorithm && equalBytes(a.secret, b.secret));
}

/** RFC 8573 CMAC and the legacy RFC 5905 keyed MD5 format. The ID and tag are outside the signed header. */
export function ntpTag(key: NtpKey, header: Uint8Array): Uint8Array {
  if (header.length !== NTP_PACKET_BYTES) throw new Error('Expected the 48-byte NTP header');
  if (key.algorithm === 'cmac-aes-128') return cmac(header, key.secret);
  const input = new Uint8Array(key.secret.length + header.length);
  input.set(key.secret);
  input.set(header, key.secret.length);
  return md5(input);
}

export function signNtp(fields: Record<string, FieldValue>, key: NtpKey): void {
  const header = ntpCodec.encode(fields, new Uint8Array());
  fields.keyId = key.id;
  fields.mac = bytesToHex(ntpTag(key, header));
}

/** No extension-field parser is active. Refuse partial trailers, unknown lengths and untrusted keys. */
export function checkNtp(
  trust: NtpTrust, pdu: Pick<PduView, 'bytes'>, layer: LayerView, expected?: number,
): { error: string } | { key?: NtpKey } {
  const { length, offset, fields } = layer;
  if (layer.error || offset + length > pdu.bytes.length) return { error: 'truncated NTP packet' };
  if (length === NTP_PACKET_BYTES)
    return trust.required || expected !== undefined ? { error: 'unsigned packet' } : {};
  if (length !== NTP_SIGNED_BYTES || typeof fields.keyId !== 'number') return { error: 'invalid authentication trailer' };
  if (expected !== undefined && fields.keyId !== expected) return { error: 'wrong key ID' };
  const key = trust.keys.get(fields.keyId);
  if (!key) return { error: 'unknown key' };
  if (!trust.trusted.has(key.id)) return { error: 'untrusted key' };
  const bytes = pdu.bytes.subarray(offset, offset + length);
  if (!equalBytes(ntpTag(key, bytes.subarray(0, NTP_PACKET_BYTES)), bytes.subarray(52))) return { error: 'invalid message tag' };
  return { key };
}
