import { describe, expect, it } from 'vitest';
import type { PppRow } from '../src/contracts/tables.js';
import { SEC } from '../src/contracts/time.js';
import { createStagedSimulation } from './staged.world.js';
import { startup } from './ospf.harness.js';

const SERIAL = 'Serial0/0/0';

/** A provider serial circuit whose intermediate devices relay, rather than terminate, the WAN framing. */
function circuit(encapsulation: 'ppp' | 'hdlc') {
  const sim = createStagedSimulation({ seed: 1616, stage: 'P3c' });
  for (const n of [1, 2]) {
    sim.addDevice({ id: `r${n}`, name: `R${n}`, type: 'router.nf2911', startupConfig: startup([
      [`hostname R${n}`], [`username R${3 - n} password school-circuit`],
      [`interface ${SERIAL}`, ` ip address 10.0.12.${n} 255.255.255.252`, ` encapsulation ${encapsulation}`,
        ...(encapsulation === 'ppp' ? [' ppp authentication chap'] : []), ' no shutdown'],
    ]) });
    sim.addDevice({ id: `csu${n}`, name: `CSU${n}`, type: 'csu.nfcsu' });
  }
  sim.addDevice({ id: 'provider', name: 'Provider', type: 'cloud.nfinternet' });
  sim.addLink({ id: 'local1', a: { device: 'r1', port: SERIAL }, b: { device: 'csu1', port: 'Serial0' }, media: 'serial' });
  sim.addLink({ id: 'access1', a: { device: 'csu1', port: 'Serial1' }, b: { device: 'provider', port: 'Serial0' }, media: 'serial' });
  sim.addLink({ id: 'access2', a: { device: 'provider', port: 'Serial1' }, b: { device: 'csu2', port: 'Serial1' }, media: 'serial' });
  sim.addLink({ id: 'local2', a: { device: 'csu2', port: 'Serial0' }, b: { device: 'r2', port: SERIAL }, media: 'serial' });
  sim.runFor(120 * SEC);
  return sim;
}

describe('P3c serial provider acceptance [C16]', () => {
  it.each(['ppp', 'hdlc'] as const)('carries %s across two CSU/DSUs and the Internet cloud without replacing packet identities', (encapsulation) => {
    const sim = circuit(encapsulation);
    for (const id of ['r1', 'r2']) {
      expect(sim.device(id)!.port(SERIAL)!.operUp, id).toBe(true);
      if (encapsulation === 'ppp') expect(sim.device(id)!.tables.get<PppRow>('ppp')!.get(SERIAL)).toMatchObject({ phase: 'network', ipcp: 'opened', authLocalState: 'success', authPeerState: 'success' });
    }
    for (const id of ['csu1', 'provider', 'csu2']) {
      expect(sim.device(id)!.stateSnapshots().some((p) => p.process === 'ppp')).toBe(false);
    }
    const session = sim.cli.open('r1', 'console'), cursor = sim.trace(0).next;
    expect(sim.cli.exec(session, 'ping 10.0.12.2').error).toBeUndefined();
    sim.runFor(15 * SEC);
    const events = sim.trace(cursor).events;
    expect(events.filter((e) => e.kind === 'cliOutput').map((e) => e.text).join('')).toContain('!!!!!');
    const echoes = events.filter((e) => e.kind === 'pduCreated' && e.process === 'icmpv4' && sim.pdu(e.pdu.id)?.layer('icmpv4') !== undefined);
    expect(echoes).toHaveLength(10);
    for (const event of echoes) {
      if (event.kind !== 'pduCreated') continue;
      const path = events.filter((e) => e.kind === 'frameTx' && e.pdu.id === event.pdu.id).map((e) => e.kind === 'frameTx' ? e.from.device : '');
      expect(path).toEqual(event.device === 'r1' ? ['r1', 'csu1', 'provider', 'csu2'] : ['r2', 'csu2', 'provider', 'csu1']);
      expect(sim.pdu(event.pdu.id)!.layers[0]!.proto).toBe(encapsulation);
      expect(events.some((e) => e.kind === 'drop' && e.pdu.id === event.pdu.id)).toBe(false);
    }
  });
});
