import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { ScenarioInfo } from '../src/contracts/scenario.js';
import type { Topology } from '../src/contracts/topology.js';
import type { TraceEvent } from '../src/contracts/trace.js';
import { SEC } from '../src/contracts/time.js';
import { TABLE_DESCRIPTORS } from '../src/contracts/tables.js';
import { ALL_MODELS, CATALOG_STAGE } from '../src/device/catalog.js';
import { createSimulation } from '../src/sim/simulation.js';
import { CCNA1_LABS, CCNA2_LABS, TEMPLATES } from '../src/sim/scenarios.js';

type World = {
  name: string;
  topology: Topology;
  faults: NonNullable<ScenarioInfo['faults']>;
  solution: NonNullable<ScenarioInfo['solution']>;
};
const frozen: { worlds: World[] } = JSON.parse(readFileSync(new URL('./goldens/p3c-silence-worlds.json', import.meta.url), 'utf8'));
const daemons: readonly string[] = ['ospfv3', 'tftp', 'snmp-agent', 'snmp-manager', 'ipfix', 'ftp-client', 'ftp-server'];
const groups = ['ff02::5', 'ff02::6'];
const udpPorts = [69, 161, 162, 4739];
const reasons = ['ip-source-guard', 'storm-control', 'span-destination'];

describe('P3c catalog activation preserves silence in historical worlds', () => {
  it('uses the real catalog, with no new services on GUI-only home routers', () => {
    expect(CATALOG_STAGE).toBe('P4');
    const home = ALL_MODELS.filter((m) => m.capabilities.includes('nat-gateway'));
    expect(home.length).toBeGreaterThan(0);
    for (const model of home) expect(model.processes.filter((p) => daemons.includes(p)), model.type).toEqual([]);
    expect(frozen.worlds).toHaveLength(21);
  });

  const worlds: World[] = [
    ...[...TEMPLATES, ...CCNA1_LABS, ...CCNA2_LABS].map((s) => ({ name: s.name, topology: s.build(), faults: s.faults ?? [], solution: s.solution ?? {} })),
    ...frozen.worlds,
  ];
  it.each(worlds)('$name: no P3c traffic, membership, table activity or mirrors for 600 seconds', (world) => {
    const sim = createSimulation({ seed: world.topology.seed, traceCapacity: 0 });
    const newTables = new Set<string>(Object.values(TABLE_DESCRIPTORS).filter((d) => d.since === 'P3c').map((d) => d.name));
    const problems: string[] = [];
    const record = (e: TraceEvent, message: string) => { if (problems.length < 50) problems.push(`${e.t} ${e.kind}: ${message}`); };
    sim.onTrace((e) => {
      if ((e.kind === 'pduCreated' || e.kind === 'pduConsumed') && daemons.includes(e.process)) record(e, e.process);
      if (e.kind === 'tableWrite' || e.kind === 'tableExpire') {
        if (newTables.has(e.table)) record(e, e.table);
        if (e.table === 'sockets' && daemons.includes(String(e.row.owner))) record(e, String(e.row.owner));
      }
      if (e.kind === 'debug' && (daemons.includes(e.event.process) || groups.some((g) => JSON.stringify(e.event).includes(g)))) record(e, e.event.message);
      if (e.kind === 'log' && (/snmp|tftp|ospfv3/i.test(e.facility) || e.message.includes('is not available'))) record(e, e.message);
      if (e.kind === 'drop' && reasons.includes(e.reason)) record(e, e.reason);
      if ('pdu' in e && typeof e.pdu === 'object') {
        const packet = sim.pdu(e.pdu.id);
        if (packet?.meta.mirror !== undefined) record(e, 'SPAN mirror');
        if (packet?.get('ipv6.nextHeader') === 89) record(e, 'IPv6 NH 89');
        if (groups.includes(String(packet?.get('ipv6.dst')))) record(e, 'OSPFv3 multicast');
        if (udpPorts.some((port) => packet?.get('udp.srcPort') === port || packet?.get('udp.dstPort') === port)) record(e, 'management UDP');
      }
    });
    sim.loadTopology(world.topology);
    for (const f of world.faults) sim.injectFault(f.at, f.fault);
    expect(sim.runFor(60 * SEC).stopped).toBeUndefined();
    for (const [name, lines] of Object.entries(world.solution)) {
      const device = sim.snapshot().devices.find((d) => d.name === name)!;
      expect(sim.configure(device.id, lines).ok, name).toBe(true);
    }
    expect(sim.runFor(600 * SEC).stopped).toBeUndefined();
    expect(problems).toEqual([]);
    expect(JSON.stringify(sim.snapshot())).not.toMatch(/ff02::[56](?=["\s])/);
    for (const device of sim.devices()) expect(device.tables.get('storm-control')?.rows() ?? []).toEqual([]);
  }, 120_000);

  it('an IP phone stays silent in a P2 world even though its current model supports discovery', () => {
    const sim = createSimulation({ seed: 35, profile: 'P2' }), events: TraceEvent[] = [];
    sim.onTrace((e) => events.push(e));
    sim.addDevice({ id: 'phone', name: 'PHONE', type: 'ipphone.nfphone' });
    sim.addDevice({ id: 'sw', name: 'SW', type: 'switch.nfc2960-24pg' });
    sim.addLink({ a: { device: 'phone', port: 'FastEthernet0' }, b: { device: 'sw', port: 'GigabitEthernet0/1' } });
    sim.runFor(600 * SEC);
    expect(events.filter((e) => e.kind === 'pduCreated' && e.device === 'phone')).toEqual([]);
  });
});
