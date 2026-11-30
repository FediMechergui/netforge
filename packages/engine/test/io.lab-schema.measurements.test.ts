import { describe, expect, it } from 'vitest';
import type { LabAssertion } from '../src/contracts/scenario.js';
import { parseLabDocument } from '../src/io/lab-schema.js';
import { pcRouterPc } from '../src/sim/scenarios.js';

const packet: Extract<LabAssertion, { kind: 'packetSeen' }> = { kind: 'packetSeen', at: { device: 'R1' }, filter: 'icmp', drive: { probe: { from: 'PC1', to: 'PC2' } } };
const convergence: Extract<LabAssertion, { kind: 'convergence' }> = { kind: 'convergence', fault: { cut: { a: 'PC1', b: 'R1' } }, protocol: 'routing', withinMs: 25000 };
function parse(assertion: LabAssertion) {
  return parseLabDocument({ format: 'netforge.lab/1', meta: { name: 'measure', version: 1, title: 'Measure', course: 'CCNA 3', topic: 'Monitoring', seed: 1, instructions: 'Inspect the wire.' }, topology: pcRouterPc(), tasks: [{ id: 'one', title: 'One', description: 'Measure it', points: 10, assertions: [assertion] }] });
}
describe('lab measurement authoring validation', () => {
  it('loads valid measurements and compiles their capture filter', () => {
    expect(parse(packet).tasks[0]!.assertions[0]).toEqual(packet);
    expect(parse(convergence).tasks[0]!.assertions[0]).toEqual(convergence);
    expect(() => parse({ ...packet, filter: 'snmp.community == "NMS-RO"' })).not.toThrow();
  });
  it('rejects incorrect filters, unknown references, empty drives and invalid ports at load', () => {
    for (const invalid of [
      { ...packet, filter: 'snmp.unknown == 3' }, { ...packet, at: { device: 'Missing' } },
      { ...packet, at: { link: ['PC1', 'Missing'] as [string, string] } },
      { ...packet, drive: { probe: { from: 'Missing', to: 'PC2' } } },
      { ...packet, drive: { probe: { from: 'PC1', to: 'PC2', proto: 'tcp' as const } } },
      { ...packet, drive: { flows: [], runMs: 1000 } }, { ...packet, drive: { runMs: 300001 } },
      { ...packet, drive: { snmp: { from: 'PC1', to: 'R1', community: 'RO', oid: 'invalid' }, runMs: 1000 } },
      { ...packet, after: [{ powerOff: 'Missing' }] }, { ...packet, min: 0 },
    ]) expect(() => parse(invalid)).toThrow();
  });
  it('rejects inverted convergence bounds, wrong protocols, oversized or incomplete windows and unknown faults', () => {
    for (const invalid of [
      { ...convergence, atLeastMs: 30000 }, { ...convergence, only: 'ospf' as const, protocol: 'stp' as const },
      { ...convergence, windowMs: 300001 }, { ...convergence, windowMs: 1000 },
      { ...convergence, fault: { powerOff: 'Missing' } },
    ]) expect(() => parse(invalid)).toThrow();
  });
});
