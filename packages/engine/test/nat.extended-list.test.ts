/**
 * P3c W2b nat [S12] (ARCHITECTURE-P3C §7 W2b, ruling A-5, RC5 (c)): a `source list` rule may name an extended list,
 * numbered or named, and NAT judges the packet with `evaluateAcl` over the full tuple (protocol, addresses, ports,
 * ICMP type, DSCP) — PAT with list 101 translates only TCP 80; a deny entry leaves a host untranslated; a `dscp ef`
 * term matches EF only; a named extended section is read and re-read on its own deltas; a missing list still permits
 * nothing; a standard list keeps its P2 decision. `readNatConfig` keys extended numbers as readAcls does, and
 * `isNatDelta` takes the extended section lines. The CLI accepts extended numbers (1-199, 1300-2699).
 */
import { describe, expect, it } from 'vitest';
import { isAclReference, MSG_BAD_ACL_REF } from '../src/cli/handlers/nat.js';
import { readStandardAcls } from '../src/core/acl.js';
import { natKey } from '../src/contracts/tables.js';
import { isNatDelta, readNatConfig } from '../src/protocols/nat.js';
import { ACL_LINE, GI0, GI1, MAC_PC2, PC1, PC2, R1_OUT, SRV, echo, natFake, tcp, udp } from './nat.harness.js';
import type { LayerSpec } from '../src/contracts/pdu.js';

const PAT_101 = `ip nat inside source list 101 interface ${GI1} overload`;
const WEB_ONLY = 'access-list 101 permit tcp 192.168.1.0 0.0.0.255 any eq www';

function patRouter(lines: readonly string[]) {
  const h = natFake();
  h.iface(GI0, 'ip nat inside');
  h.iface(GI1, 'ip nat outside');
  for (const l of lines) h.global(l);
  return h;
}

/** A packet with its IPv4 DSCP set. */
function withDscp(packet: LayerSpec[], dscp: number): LayerSpec[] {
  const [ip, ...rest] = packet;
  return [{ ...ip!, fields: { ...ip!.fields, dscp } }, ...rest];
}

describe('nat [S12]: an extended numbered list (the full tuple)', () => {
  it('PAT with list 101 translates only TCP 80 from the inside network', () => {
    const h = patRouter([WEB_ONLY, PAT_101]);
    const web = h.outbound(tcp(PC1, 40000, SRV, 80, 'S')).pdu;
    expect(web.get('ipv4.src')).toBe(R1_OUT);
    expect(h.rows().map((r) => [r.key, r.proto, r.insideLocal, r.insideLocalPort, r.kind, r.rule])).toEqual([
      [natKey('tcp', R1_OUT, 40000), 'tcp', PC1, 40000, 'overload', PAT_101],
    ]);
    // the same host to another port, UDP, and ICMP: the list denies them, so they leave untranslated
    expect(h.outbound(tcp(PC1, 40001, SRV, 22, 'S')).pdu.get('ipv4.src')).toBe(PC1);
    expect(h.outbound(udp(PC1, 5000, SRV, 80)).pdu.get('ipv4.src')).toBe(PC1);
    expect(h.outbound(echo(PC1, SRV, 1, 1)).pdu.get('ipv4.src')).toBe(PC1);
    expect(h.rows()).toHaveLength(1);
    expect(h.natDebug().filter((m) => m.includes('left untranslated'))).toEqual([
      `out ${PC1} -> ${SRV} (tcp) left untranslated: no matching translation`,
      `out ${PC1} -> ${SRV} (udp) left untranslated: no matching translation`,
      `out ${PC1} -> ${SRV} (icmp) left untranslated: no matching translation`,
    ]);
    expect(h.drops()).toEqual([]);
  });

  it('a deny entry before a permit leaves that host untranslated (first match wins)', () => {
    const h = patRouter([`access-list 102 deny ip host ${PC2} any`, 'access-list 102 permit ip 192.168.1.0 0.0.0.255 any', `ip nat inside source list 102 interface ${GI1} overload`]);
    expect(h.outbound(echo(PC1, SRV, 7, 1)).pdu.get('ipv4.src')).toBe(R1_OUT);
    expect(h.outbound(echo(PC2, SRV, 8, 1), MAC_PC2).pdu.get('ipv4.src')).toBe(PC2);
    expect(h.rows().map((r) => r.insideLocal)).toEqual([PC1]);
  });

  it('a dscp ef term matches EF only (the tuple carries the DSCP, RC5 (c))', () => {
    const h = patRouter(['access-list 110 permit ip any any dscp ef', `ip nat inside source list 110 interface ${GI1} overload`]);
    expect(h.outbound(withDscp(udp(PC1, 6000, SRV, 5060), 46)).pdu.get('ipv4.src')).toBe(R1_OUT);
    expect(h.outbound(udp(PC1, 6001, SRV, 5060)).pdu.get('ipv4.src')).toBe(PC1);
    expect(h.outbound(withDscp(udp(PC1, 6002, SRV, 5060), 26)).pdu.get('ipv4.src')).toBe(PC1);
    expect(h.rows().map((r) => r.insideLocalPort)).toEqual([6000]);
  });

  it('a missing extended list permits nothing; adding it later takes effect at once', () => {
    const h = patRouter([PAT_101]);
    expect(h.outbound(tcp(PC1, 40000, SRV, 80, 'S')).pdu.get('ipv4.src')).toBe(PC1);
    expect(h.rows()).toEqual([]);
    h.global(WEB_ONLY);
    expect(h.outbound(tcp(PC1, 40002, SRV, 80, 'S')).pdu.get('ipv4.src')).toBe(R1_OUT);
  });
});

describe('nat [S12]: a named extended list', () => {
  it('is read from its section and re-read on its own entry deltas', () => {
    const SEC_HEAD = ['ip', 'access-list', 'extended', 'NAT-WEB'];
    const rule = `ip nat inside source list NAT-WEB interface ${GI1} overload`;
    const h = patRouter([rule]);
    h.configure([SEC_HEAD], ['permit', 'tcp', 'any', 'any', 'eq', '443']);
    expect(h.outbound(tcp(PC1, 41000, SRV, 443, 'S')).pdu.get('ipv4.src')).toBe(R1_OUT);
    expect(h.outbound(tcp(PC1, 41001, SRV, 80, 'S')).pdu.get('ipv4.src')).toBe(PC1);
    h.configure([SEC_HEAD], ['permit', 'tcp', 'any', 'any', 'eq', 'www']);
    expect(h.outbound(tcp(PC1, 41002, SRV, 80, 'S')).pdu.get('ipv4.src')).toBe(R1_OUT);
    expect(h.rows().map((r) => r.insideLocalPort)).toEqual([41000, 41002]);
  });
});

describe('nat [S12]: standard lists keep their P2 decision', () => {
  it('list 1 still translates every protocol from the permitted source (source only)', () => {
    const h = patRouter([ACL_LINE, `ip nat inside source list 1 interface ${GI1} overload`]);
    expect(h.outbound(tcp(PC1, 40000, SRV, 22, 'S')).pdu.get('ipv4.src')).toBe(R1_OUT);
    expect(h.outbound(udp(PC1, 5000, SRV, 53)).pdu.get('ipv4.src')).toBe(R1_OUT);
    expect(h.outbound(echo(PC1, SRV, 1, 1)).pdu.get('ipv4.src')).toBe(R1_OUT);
    expect(h.outbound(echo('10.9.9.9', SRV, 2, 1)).pdu.get('ipv4.src')).toBe('10.9.9.9');
    expect(h.rows()).toHaveLength(3);
  });

  it('readStandardAcls stays exported and unchanged (it never reads an extended list)', () => {
    const h = patRouter([ACL_LINE, WEB_ONLY]);
    expect([...readStandardAcls(h.ctx.config).keys()]).toEqual(['1']);
  });
});

describe('nat [S12]: configuration readers', () => {
  it('readNatConfig keys an extended number as readAcls does; isNatDelta takes the extended section lines', () => {
    const h = patRouter([PAT_101, `ip nat inside source list 2001 interface ${GI1} overload`]);
    expect(readNatConfig(h.ctx.config).dynamics.map((d) => d.acl)).toEqual(['101', '2001']);
    expect(isNatDelta({ context: [], line: ['ip', 'access-list', 'extended', 'WEB'] })).toBe(true);
    expect(isNatDelta({ context: [['ip', 'access-list', 'extended', 'WEB']], line: ['permit', 'ip', 'any', 'any'] })).toBe(true);
    expect(isNatDelta({ context: [], line: ['access-list', '101', 'permit', 'ip', 'any', 'any'] })).toBe(true);
    expect(isNatDelta({ context: [], line: ['ipv6', 'access-list', 'WEB6'] })).toBe(false);
    expect(isNatDelta({ context: [['ip', 'access-list', 'resequence']], line: ['x'] })).toBe(false);
  });

  it('the CLI accepts an extended list and refuses a number outside the four ranges, in the new wording', () => {
    expect(MSG_BAD_ACL_REF).toBe('% Give the access list by name, or by a number from 1-199 or 1300-2699.');
    expect(['1', '99', '100', '199', '1300', '1999', '2000', '2699', 'NAT-WEB'].map(isAclReference)).toEqual([true, true, true, true, true, true, true, true, true]);
    expect(['0', '200', '1299', '2700', ''].map(isAclReference)).toEqual([false, false, false, false, false]);
  });
});
