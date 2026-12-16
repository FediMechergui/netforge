import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { parseConfigText } from '../src/cli/config-ast.js';
import { ntpTimestamp } from '../src/contracts/clock.js';
import { labDocumentOf } from '../src/contracts/lab-document.js';
import type { FieldValue } from '../src/contracts/pdu.js';
import type { ProcessCtx } from '../src/contracts/process.js';
import type { ClockRow, NtpPeerRow, NtpStateView } from '../src/contracts/tables.js';
import { SEC } from '../src/contracts/time.js';
import type { ProcessEvent } from '../src/contracts/transport.js';
import { ntpKey, ntpTag, signNtp } from '../src/core/ntp-auth.js';
import { parseLabDocument } from '../src/io/lab-schema.js';
import { ntpCodec } from '../src/pdu/codecs/ntp.js';
import { createNtp, NTP_POLL_NS, NTP_SOCKET } from '../src/protocols/ntp.js';
import { evaluateLab } from '../src/sim/lab-checks.js';
import { ASSURANCE_ACTIVITY, encorAssurance as lab } from '../src/sim/scenarios/encor-assurance.js';
import { createSimulation } from '../src/sim/simulation.js';
import type { IpfixCollectedFlow } from '../src/telemetry/ipfix.js';

const secret = 'ClassTimeLab2026';
const keyLine = 'ntp authentication-key 17 cmac-aes-128 ' + secret;
const key = ntpKey(17, 'cmac-aes-128', secret)!;
const peer = 'ntp server 10.0.12.2 key 17';
const policy = ['ntp authenticate', keyLine, 'ntp trusted-key 17'];
const bytes = (fields: Record<string, FieldValue>) => ntpCodec.encode(fields, new Uint8Array());

function daemon(master = false) {
  const proc = createNtp();
  const config = parseConfigText([...policy, master ? 'ntp master 2' : peer, 'end', ''].join('\n'));
  const ctx = {
    now: 0, config, tables: { get: () => undefined }, debug: () => {}, ownAddress: () => undefined,
    clock: () => ({ source: 'unset', unixMs: 1_700_000_000_000, subMsNs: 0 }),
  } as unknown as ProcessCtx;
  proc.init!(ctx);
  function deliver(data: Uint8Array, fromPort = 123) {
    const layer = { proto: 'ntp', offset: 0, ...ntpCodec.decode(data, 0, data.length) };
    return proc.onEvent!(ctx, {
      kind: 'sock.datagram', socket: NTP_SOCKET, from: '10.0.12.2', fromPort, to: '10.0.12.1', data,
      pdu: { id: 1, layers: [layer], layer: () => layer, bytes: data },
    } as unknown as ProcessEvent);
  }
  const state = () => proc.stateSnapshot().state as unknown as NtpStateView;
  return { deliver, state, timestamp: ntpTimestamp(ctx.clock()) };
}

describe('NTP symmetric authentication', () => {
  it('checks the 48-byte header using independent CMAC and legacy digest results', () => {
    const header = bytes({ mode: 3 });
    expect(header).toHaveLength(48);
    // Three complete blocks, first bytes 23 00 06, remaining bytes zero. AES-ECB reference using K1 from RFC 4493.
    const vector = ntpKey(17, 'cmac-aes-128', '2b7e151628aed2a6abf7158809cf4f3c')!;
    expect(Buffer.from(ntpTag(vector, header)).toString('hex')).toBe('bf0cc0a869981ef1beaf59ca52e3bd9b');
    const md5 = ntpKey(17, 'md5', 'demo')!;
    expect(Buffer.from(ntpTag(md5, header))).toEqual(createHash('md5').update('demo').update(header).digest());
    expect(() => ntpTag(key, header.subarray(0, 47))).toThrow(/48-byte/);
    expect(() => bytes({ mode: 3, keyId: 17 })).toThrow(/tag/);
  });

  it('rejects malformed, altered, unsigned or stale replies without consuming the matching request', () => {
    const { deliver, state, timestamp } = daemon();
    const fields: Record<string, FieldValue> = { mode: 4, stratum: 2, refId: '127.127.1.1',
      originTimestamp: timestamp, receiveTimestamp: timestamp, transmitTimestamp: timestamp };
    const stale = { ...fields, originTimestamp: '100.000000000' };
    signNtp(stale, key);
    expect(deliver(bytes(stale))).toEqual([]);
    expect(deliver(bytes(fields))).toEqual([]);
    signNtp(fields, key);
    const good = bytes(fields);
    expect(good).toHaveLength(68);
    const layer = ntpCodec.decode(good, 0, 68);
    expect(layer.fieldRanges).toMatchObject({ keyId: [48, 4], mac: [52, 16] });
    expect(layer.fields.keyId).toBe(17);
    for (const i of [1, 51, 67]) {
      const altered = good.slice();
      altered[i] = altered[i]! ^ 1;
      expect(deliver(altered)).toEqual([]);
    }
    expect(deliver(good.slice(0, 67))).toEqual([]);
    expect(deliver(good, 321)).toEqual([]);
    expect(state().auth).toMatchObject({ rejected: 7, replays: 1, acceptedReplies: 0 });
    expect(deliver(good)).toContainEqual(expect.objectContaining({ type: 'clock', source: 'ntp', stratum: 3 }));
    expect(deliver(good)).toEqual([]);
    expect(state().auth).toMatchObject({ rejected: 8, replays: 2, acceptedReplies: 1 });
  });

  it('answers a signed request only once and refuses unsigned or unknown keys at the master', () => {
    const { deliver, timestamp, state } = daemon(true);
    const fields: Record<string, FieldValue> = { mode: 3, transmitTimestamp: timestamp };
    expect(deliver(bytes(fields))).toEqual([]);
    signNtp(fields, key);
    expect(deliver(bytes({ ...fields, keyId: 99 }))).toEqual([]);
    expect(deliver(bytes(fields))).toContainEqual(expect.objectContaining({ type: 'request', to: 'udp' }));
    expect(deliver(bytes(fields))).toEqual([]);
    expect(state().auth).toMatchObject({ rejected: 3, replays: 1, acceptedRequests: 1 });
  });
});

function start() {
  const { topology } = parseLabDocument(labDocumentOf(lab));
  const sim = createSimulation({ seed: topology.seed });
  sim.loadTopology(topology);
  const idle = () => expect(sim.runToIdle(30000).stopped).toBeUndefined();
  idle();
  function configure(id: string, ...commands: string[]) {
    expect(sim.configure(id, commands).lines.filter(l => !l.ok)).toEqual([]);
    idle();
  }
  function command(id: string, line: string) {
    const session = sim.cli.open(id, 'console');
    if (id !== 'desk') sim.cli.exec(session, 'enable');
    const result = sim.cli.exec(session, line);
    sim.cli.close(session);
    expect(result.error).toBeUndefined();
    return result.output;
  }
  const solve = () => {
    for (const [id, lines] of Object.entries(lab.solution!)) configure(id.toLowerCase(), ...lines);
  };
  function sendBurst(count = 12) {
    command('desk', ASSURANCE_ACTIVITY[0].lines[0].replace('count 12', 'count ' + count));
  }
  const flow = () => (sim.device('clock')!.processes.get('ipfix')!.stateSnapshot().state.records as IpfixCollectedFlow[]).at(-1);
  const state = (id = 'edge') => sim.device(id)!.processes.get('ntp')!.stateSnapshot().state as unknown as NtpStateView;
  const clock = () => sim.device('edge')!.tables.get<ClockRow>('clock')?.get('clock');
  return { sim, idle, configure, command, solve, sendBurst, flow, clock, state, grade: () => evaluateLab(sim, lab) };
}

describe('Enterprise Core assurance', () => {
  it('requires the measured activity, matches both observations, and tests refusal without changing the live clock', () => {
    const { grade, solve, sendBurst, idle, configure, command, flow, state, clock } = start();
    expect(grade().score).toBe(0);
    solve();
    expect(grade().score).toBe(60);
    const initial = clock();
    expect(initial).toMatchObject({ source: 'ntp', authenticationKeyId: 17, stratum: 3 });
    sendBurst();
    idle();
    expect(grade().score).toBe(100);
    expect(flow()).toMatchObject({ observationDomainId: 524, templateId: 264, exporterAddress: '10.0.12.1', packets: 12,
      ipOctets: 1920, protocol: 17, destinationPort: 17001, startStamp: 'Jan  1 00:00:00.000' });
    expect(flow()!.flowEndMilliseconds! - flow()!.flowStartMilliseconds!).toBe(1100);
    expect(command('clock', 'show ipfix collector')).toContain('10.0.12.1');
    expect(command('edge', 'show ntp associations detail')).toContain('Authentication verified, key 17');
    expect(command('edge', 'show ntp authentication')).not.toContain(secret);
    expect(JSON.stringify(state())).not.toContain(secret);
    expect(clock()).toEqual(initial);
    configure('edge', 'no ntp authenticate');
    expect(grade().score).toBe(80);
    expect(clock()).toEqual(initial);
    configure('edge', 'ntp authenticate');
    expect(grade().score).toBe(100);
  });

  it('does not combine a permit for an earlier short burst with a later unlogged one', () => {
    const { grade, solve, sendBurst, idle, configure, flow } = start();
    solve();
    sendBurst(8);
    idle();
    const previous = flow();
    configure('edge', 'logging trap warnings');
    sendBurst();
    idle();
    expect(flow()!.sourcePort).not.toBe(previous!.sourcePort);
    configure('edge', 'logging trap informational');
    expect(grade().score).toBe(75);
    sendBurst();
    idle();
    expect(grade().score).toBe(100);
  });

  it('never backfills absolute times if the clock changes during the burst', () => {
    const { sim, solve, sendBurst, idle, clock, flow, grade } = start();
    solve();
    sendBurst();
    sim.runFor(SEC / 2);
    sim.configure('edge', ['no ntp trusted-key 17', 'ntp trusted-key 17']);
    idle();
    expect(clock()?.authenticationKeyId).toBe(17);
    expect(flow()?.packets).toBe(12);
    expect(flow()?.flowStartMilliseconds).toBeUndefined();
    expect(grade().score).toBe(75);
  });

  it('withdraws a revoked key immediately, refuses unsigned fallback and discards old evidence after recovery', () => {
    const { configure, clock, solve, sendBurst, idle, state, grade } = start();
    solve();
    sendBurst();
    idle();
    configure('edge', 'no ntp trusted-key 17', 'ntp server 10.0.23.20');
    expect(clock()?.authenticationKeyId).toBeUndefined();
    expect(state().peers[0]).toMatchObject({ authenticated: false, trusted: false });
    expect(state().peers[1]?.lastReject).toBe('no key assigned');
    configure('edge', 'ntp trusted-key 17');
    expect(clock()?.authenticationKeyId).toBe(17);
    expect(grade().score).toBe(75);
    configure('edge', 'no ntp authentication-key 17');
    expect(clock()?.authenticationKeyId).toBeUndefined();
    expect(state().peers.find(p => p.keyId === 17)?.lastReject).toBe('undefined key');
  });

  it('rejects mismatched key material, restores from a protected classroom value, and ages out a silent master', () => {
    const { configure, state, clock, sim, command } = start();
    configure('edge', ...policy, peer, keyLine.replace(secret, 'ClassTimeLab2027'));
    expect(clock()?.authenticationKeyId).toBeUndefined();
    expect(state('clock').auth?.lastReject).toMatch(/invalid message tag/);
    configure('edge', 'service password-encryption', keyLine);
    expect(command('edge', 'show running-config')).not.toContain(secret);
    expect(clock()?.authenticationKeyId).toBe(17);
    configure('clock', 'no ntp trusted-key 17');
    sim.runFor(10 * NTP_POLL_NS);
    expect(clock()?.authenticationKeyId).toBeUndefined();
    expect(state().peers[0]?.authenticated).toBe(false);
    expect(sim.device('edge')!.tables.get<NtpPeerRow>('ntp-peers')?.get('10.0.12.2')?.reach).toBe(0);
  });

  it('rejects invalid console key IDs and lengths before applying configuration', () => {
    const { sim, command } = start();
    for (const line of ['ntp trusted-key 0', 'ntp trusted-key 65536', 'ntp server 10.0.12.2 key 0',
      'ntp authentication-key 17 cmac-aes-128 short', 'ntp authentication-key 1 md5 ' + 'x'.repeat(33)]) {
      expect(sim.configure('edge', [line]).lines[0]?.ok, line).toBe(false);
    }
    expect(command('edge', 'show running-config')).not.toMatch(/^ntp /m);
  });
});
