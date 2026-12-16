import { createHash, createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { NF_WORLD_EPOCH_UNIX_MS, type DeviceClockView } from '../src/contracts/clock.js';
import { labDocumentOf } from '../src/contracts/lab-document.js';
import { SEC } from '../src/contracts/time.js';
import { parseKeyLifetime, selectKeys, withinLifetime } from '../src/core/key-chain.js';
import { parseLabDocument } from '../src/io/lab-schema.js';
import { OSPF_PACKET } from '../src/pdu/codecs/ospf.js';
import { decodeLayers, encodeLayers } from '../src/pdu/codecs/registry.js';
import { ospfAuthCheck, ospfSealLayers } from '../src/protocols/ospf/auth.js';
import { evaluateLab } from '../src/sim/lab-checks.js';
import { enarsiOspfAuth as lab } from '../src/sim/scenarios/enarsi-auth.js';
import { createSimulation } from '../src/sim/simulation.js';
import { GI0, ifRow, nbrRows } from './ospf.harness.js';

const clock: DeviceClockView = { source: 'user', authoritative: true, unixMs: NF_WORLD_EPOCH_UNIX_MS,
  subMsNs: 0, tz: { name: 'UTC', offsetMin: 0 } };
const layers = [{ proto: 'ospf' as const, fields: { type: OSPF_PACKET.hello, routerId: '1.1.1.1', area: '0.0.0.0', mask: '255.255.255.252' } }];

describe('OSPFv2 timed authentication', () => {
  for (const [algorithm, hash, length] of [
    ['hmac-sha-1', 'sha1', 20], ['hmac-sha-256', 'sha256', 32],
    ['hmac-sha-384', 'sha384', 48], ['hmac-sha-512', 'sha512', 64],
  ] as const) {
    it(algorithm + ' has an independently verifiable trailer and rejects bad packets and expired keys', () => {
      for (const secret of ['brief-test-key', 'k'.repeat(length + 7)]) {
        const signer = { id: 7, algorithm, secret };
        const auth = { mode: 'key-chain' as const, name: 'EDGE', keys: [signer] };
        const bytes = Buffer.from(encodeLayers(ospfSealLayers(layers, auth, 5 * SEC, signer)));
        const declared = bytes.readUInt16BE(2);
        expect(declared + length).toBe(bytes.length);
        expect(bytes.readUInt16BE(12)).toBe(0);
        expect(bytes.readUInt16BE(14)).toBe(2);
        expect(bytes[18]).toBe(7);
        expect(bytes[19]).toBe(length);
        expect(bytes.includes(secret)).toBe(false);
        const pad = Buffer.alloc(length);
        for (let i = 0; i < length; i += 4) pad.writeUInt32BE(0x878fe1f3, i);
        const raw = Buffer.from(secret);
        const key = raw.length > length ? createHash(hash).update(raw).digest() : raw;
        const expected = createHmac(hash, key).update(bytes.subarray(0, declared)).update(pad).digest('hex');
        const fields = decodeLayers(bytes, 'ospf')[0]!.fields;
        expect(ospfAuthCheck(auth, fields, bytes, 4, clock)).toEqual({ ok: true, seq: 5 });
        expect(bytes.subarray(declared).toString('hex')).toBe(expected);
        expect(ospfAuthCheck(auth, fields, bytes, 6, clock)).toMatchObject({ ok: false, reason: 'sequence' });
        expect(ospfAuthCheck(auth, fields, bytes, 4)).toMatchObject({ ok: false, reason: 'key-id' });
        const accept = parseKeyLifetime('07:59:00 Jan 6 2025 duration 60')!;
        const expired = { ...auth, keys: [{ ...signer, accept }] };
        expect(ospfAuthCheck(expired, fields, bytes, 4, clock)).toMatchObject({ ok: false, reason: 'key-id' });
        expect(ospfAuthCheck(auth, fields, bytes.subarray(0, -1), 4, clock).ok).toBe(false);
        const changed = Buffer.from(bytes);
        changed[declared] = changed[declared]! ^ 1;
        expect(ospfAuthCheck(auth, decodeLayers(changed, 'ospf')[0]!.fields, changed, 4, clock)).toMatchObject({ ok: false, reason: 'digest' });
        changed.writeUInt16BE(1, 2);
        expect(ospfAuthCheck(auth, fields, changed, 4, clock).ok).toBe(false);
        expect(() => ospfSealLayers(layers, auth, 0)).toThrow();
      }
    });
  }

  it('evaluates civil dates, time zones, activation ties, and exclusive end boundaries', () => {
    for (const value of ['08:00:00 29 Feb 2025 infinite', '25:00:00 Jan 6 2025 infinite', '08:00:00 6 Foobar 2025 duration 30',
      '08:00:00 6 Jan 2025 duration 0', '08:00:00 6 Jan 2025 08:00:00 6 Jan 2025']) expect(parseKeyLifetime(value)).toBeUndefined();
    const send = parseKeyLifetime('local 09:00:00 6 Jan 2025 duration 60')!;
    const local = { ...clock, tz: { name: 'WEST', offsetMin: 60 } };
    expect(withinLifetime(send, clock)).toBe(false);
    expect(withinLifetime(send, local)).toBe(true);
    expect(withinLifetime(send, { ...local, unixMs: clock.unixMs + 60_000 })).toBe(false);
    const key = { id: 99, algorithm: 'hmac-sha-256' as const, secret: 'test' };
    const keys = [{ ...key, id: 20, send }, { ...key, id: 10, send }, key, { ...key, id: 50, send, invalid: true as const }];
    expect(selectKeys(keys, clock).send?.id).toBe(99);
    expect(selectKeys(keys, local).send?.id).toBe(20);
    expect([...selectKeys(keys, local).receive.keys()]).toEqual([20, 10, 99]);
  });
});

function start() {
  const doc = parseLabDocument(labDocumentOf(lab));
  const sim = createSimulation({ seed: doc.meta.seed });
  sim.loadTopology(doc.topology);
  sim.runToIdle();
  function configure(...lines: string[]) {
    expect(sim.configure('r1', lines).lines.filter(line => !line.ok)).toEqual([]);
    sim.runToIdle();
  }
  function command(id: string, line: string) {
    const session = sim.cli.open(id, 'console');
    sim.cli.exec(session, 'enable');
    const output = sim.cli.exec(session, line).output;
    sim.cli.close(session);
    return output;
  }
  return { sim, configure, command, solve: () => configure(...lab.solution!.R1!) };
}

describe('ENARSI campus rollover', () => {
  it('keeps both neighbors continuously Full as independent device clocks enter and leave the overlap', () => {
    const { sim, solve, command } = start();
    solve();
    const peers = () => ['r1', 'r2'].map(id => nbrRows(sim, id).map(n => [n.state, n.stateSince]));
    const before = peers();
    for (const id of ['r1', 'r2']) expect(nbrRows(sim, id)).toMatchObject([{ state: 'full' }]);
    command('r1', 'clock set 07:59:20 6 Jan 2025');
    command('r2', 'clock set 07:58:20 6 Jan 2025');
    sim.runFor(70 * SEC);
    expect(ifRow(sim, 'r1', GI0)).toMatchObject({ authKeyId: 20, authAcceptIds: '10,20' });
    expect(ifRow(sim, 'r2', GI0)).toMatchObject({ authKeyId: 10, authAcceptIds: '10,20' });
    expect(peers()).toEqual(before);
    sim.runFor(180 * SEC);
    for (const id of ['r1', 'r2']) expect(ifRow(sim, id, GI0)).toMatchObject({ authKeyId: 20, authAcceptIds: '20' });
    expect(peers()).toEqual(before);
  }, 45_000);

  it('retains protected strings across export, rejects invalid edits and never falls back to an unprotected session', () => {
    const { sim, configure, command, solve } = start();
    solve();
    const show = () => command('r1', 'show key chain CAMPUS');
    const original = show();
    expect(original).toContain('Sending key 10, accepting 10');
    const saved = sim.exportTopology();
    for (const secret of ['Cedar10', 'Maple20']) {
      expect(original.includes(secret)).toBe(false);
      expect(command('r1', 'show running-config').includes(secret)).toBe(false);
      expect(JSON.stringify(saved).includes(secret)).toBe(false);
    }
    const reopened = createSimulation({ seed: saved.seed });
    reopened.loadTopology(saved);
    reopened.runToIdle();
    expect(ifRow(reopened, 'r1', GI0)).toMatchObject({ auth: 'key-chain', authKeyId: 10, adjacent: 1 });
    for (const lines of [['key 256'], ['key 20', 'send-lifetime 08:00:00 31 Feb 2025 infinite'], ['key 20', 'cryptographic-algorithm xyz']]) {
      expect(sim.configure('r1', ['key chain CAMPUS', ...lines]).ok).toBe(false);
    }
    expect(show()).toBe(original);
    configure('key chain CAMPUS', 'no key 20');
    expect(show().includes('Key 20')).toBe(false);
    expect(show()).toContain('Key 10');
    configure('no key chain CAMPUS');
    sim.runFor(60 * SEC);
    expect(ifRow(sim, 'r1', GI0)).toMatchObject({ auth: 'key-chain', adjacent: 0 });
    expect(ifRow(sim, 'r1', GI0)!.authKeyId).toBeUndefined();
    expect(ifRow(sim, 'r2', GI0)!.adjacent).toBe(0);
    expect(show()).toContain('No matching');
  }, 45_000);

  it('preserves spaces in a key, masks edits, and protects existing keys when password encryption is enabled', () => {
    const { sim, configure } = start();
    const key = 'alpine  fir';
    const change = (value: string) => ['key chain CAMPUS', 'key 10', 'key-string ' + value, 'exit', 'exit'];
    configure('no service password-encryption', ...change(key));
    expect(sim.configure('r2', change('alpine fir')).ok).toBe(true);
    sim.runFor(50 * SEC);
    expect(ifRow(sim, 'r1', GI0)!.adjacent).toBe(0);
    expect(sim.configure('r2', change(key)).ok).toBe(true);
    sim.runFor(50 * SEC);
    expect(ifRow(sim, 'r1', GI0)!.adjacent).toBe(1);
    expect(JSON.stringify(sim.snapshot()).includes('alpine')).toBe(false);
    expect(sim.trace(0).events.some(e => JSON.stringify(e).includes('alpine'))).toBe(false);
    configure('service password-encryption');
    const saved = sim.exportTopology();
    expect(JSON.stringify(saved).includes('alpine')).toBe(false);
    const reopened = createSimulation({ seed: saved.seed });
    reopened.loadTopology(saved);
    reopened.runToIdle();
    expect(ifRow(reopened, 'r1', GI0)!.adjacent).toBe(1);
  }, 45_000);

  it('grades each direction of clock skew without changing the learner clock, state or position', () => {
    const { sim, configure, command, solve } = start();
    expect(evaluateLab(sim, lab).score).toBe(0);
    solve();
    const time = command('r1', 'show clock');
    const position = sim.position();
    expect(evaluateLab(sim, lab).score).toBe(100);
    expect(sim.position()).toEqual(position);
    expect(command('r1', 'show clock')).toBe(time);
    expect(ifRow(sim, 'r1', GI0)).toMatchObject({ authKeyId: 10, authAcceptIds: '10', adjacent: 1 });
    configure('key chain CAMPUS', 'key 20', 'accept-lifetime 08:00:00 6 Jan 2025 infinite');
    const partial = evaluateLab(sim, lab);
    expect(partial.score).toBe(55);
    expect(partial.results.filter(r => !r.pass).map(r => r.task)).toEqual(['stage', 'skew']);
  }, 60_000);

  it('rejects unbound clock targets and times outside the supported lab range', () => {
    const doc = labDocumentOf(lab);
    const inject = (device: string, unixMs: number) => parseLabDocument({ ...doc, tasks: doc.tasks.map(task =>
      task.id !== 'stage' ? task : { ...task, assertions: task.assertions.map(a => ({ ...a, after: [{ clock: { device, unixMs } }] })) }) });
    expect(() => inject('nobody', clock.unixMs)).toThrow();
    for (const value of [0, 2_082_758_400_000, clock.unixMs + 0.5]) expect(() => inject('R1', value)).toThrow();
  });
});
