import { describe, expect, it } from 'vitest';
import { labDocumentOf } from '../src/contracts/lab-document.js';
import { SEC } from '../src/contracts/time.js';
import { USB_CAPACITY } from '../src/contracts/storage.js';
import { schemaIdFor, type Topology } from '../src/contracts/topology.js';
import { parseLabDocument } from '../src/io/lab-schema.js';
import { readNetforge, writeNetforge, topologyFromJson, topologyToJson } from '../src/io/netforge-file.js';
import { imageHeader, MAX_TOPOLOGY_FILES_PER_DEVICE, parseTopology } from '../src/io/schema.js';
import { evaluateLab } from '../src/sim/lab-checks.js';
import { encorConfigArchive as lab, staleRoutes } from '../src/sim/scenarios/encor-config-archive.js';
import { createSimulation } from '../src/sim/simulation.js';

const replace = 'configure replace flash:approved.cfg force time 2';
const plan = lab.solution!.EDGE!;
const original = () => parseLabDocument(labDocumentOf(lab)).topology;
function world(t: Topology = original()) {
  const sim = createSimulation({ seed: t.seed });
  sim.loadTopology(t);
  const edge = sim.device('edge')!;
  sim.runFor(edge.model.bootNs + SEC);
  const consoleId = sim.cli.open(edge.id, 'console');
  const exec = (line: string) => sim.cli.exec(consoleId, line);
  exec('enable');
  const command = (line: string) => {
    const response = exec(line);
    expect(response.error, line + ' ' + response.output).toBeUndefined();
    return response.output;
  };
  const configure = (...lines: string[]) => expect(sim.configure(edge.id, lines).lines.filter(l => !l.ok)).toEqual([]);
  const running = () => edge.running.render();
  const view = () => edge.recovery!.view()!;
  const archive = () => configure(...plan.slice(0, 5));
  const grade = () => evaluateLab(sim, lab);
  return { sim, edge, exec, command, configure, running, view, archive, grade };
}

function roundTrip(t: Topology): Topology {
  const manifest = { format: 1 as const, app: 'netforge/0.0.1', created: '2026-01-01T00:00:00Z', modified: '2026-01-01T00:00:00Z' };
  const project = writeNetforge({ manifest, topology: t, configs: {} });
  return readNetforge(project).topology;
}

describe('Atomic configuration recovery', () => {
  it('distinguishes a merge from replacement and restores the exact original text on demand', () => {
    const { running, archive, command, exec, view } = world();
    archive();
    const before = running();
    expect(exec('configure replace flash:approved.cfg').input?.kind).toBe('confirm');
    command('no');
    expect(running()).toBe(before);
    command('copy flash:approved.cfg running-config');
    for (const route of staleRoutes) expect(running()).toContain(route);
    const merged = running();
    const diff = command('show archive config differences running-config flash:approved.cfg');
    for (const route of staleRoutes) expect(diff).toContain('- ' + route);
    command(replace);
    for (const route of staleRoutes) expect(running()).not.toContain(route);
    expect(view().pending?.url).toBe('flash:approved.cfg');
    expect(exec(replace).error).toBeDefined();
    command('configure revert now');
    expect(running()).toBe(merged);
    expect(view().pending).toBeUndefined();
  });

  it('adds and removes whole archive sections without recreating attached physical ports', () => {
    const { running, command, edge } = world();
    const before = running();
    const port = edge.portView('GigabitEthernet0/0')!;
    command(replace);
    expect(running()).toContain('path usbflash0:edge');
    expect(edge.portView('GigabitEthernet0/0')!.l3.ipv4).toEqual(port.l3.ipv4);
    command('configure revert now');
    expect(running()).toBe(before);
  });

  it('dispatches rollback at the exact deadline and cancels the old deadline after extension', () => {
    const { sim, running, archive, command, view } = world();
    archive();
    const before = running();
    command(replace);
    const at = view().pending!.deadline;
    sim.runFor(10 * SEC);
    command('configure revert timer 3');
    const extended = view().pending!.deadline;
    expect(extended - at).toBe(70 * SEC);
    sim.runUntil(extended - 1);
    expect(running()).not.toBe(before);
    sim.runUntil(extended);
    expect(running()).toBe(before);
    expect(view().history.at(-1)?.action).toBe('expired');
    expect(view().pending).toBeUndefined();
  });

  it('keeps the replacement after confirmation and leaves startup alone until explicitly saved', () => {
    const { sim, edge, archive, command, running, exec, view } = world();
    archive();
    const startup = edge.startup!.render();
    command(replace);
    command('configure confirm');
    const after = running();
    expect(edge.startup!.render()).toBe(startup);
    expect(exec('configure revert now').error).toBeDefined();
    sim.runFor(135 * SEC);
    expect(running()).toBe(after);
    expect(view().pending).toBeUndefined();
    command('write memory');
    expect(edge.startup!.render()).toBe(after);
  });

  it('rejects an invalid late line, incomplete text, and embedded operational commands before any live change', () => {
    const t = original();
    const router = t.devices.find(d => d.id === 'edge')!;
    router.files = [...router.files!, ...['hostname CHANGED\nnot-a-router-setting 5\nend', 'hostname CHANGED',
      'hostname CHANGED\ndo write memory\nend', 'hostname CHANGED\ninterface GigabitEthernet0/0\n ip address 300.1.1.1 255.255.255.0\nend']
      .map((content, i) => ({ path: 'invalid' + i, fs: 'flash' as const, content }))];
    const { edge, running, exec, sim } = world(t);
    const before = running(), startup = edge.startup!.render(), trace = sim.trace(0).events.length;
    for (let i = 0; i < 4; i++) {
      expect(exec('configure replace flash:invalid' + i + ' force').error).toBeDefined();
      expect(running()).toBe(before);
      expect(edge.startup!.render()).toBe(startup);
    }
    expect(sim.trace(0).events.slice(trace).some(e => e.kind === 'configChange')).toBe(false);
  });

  it('does not include configured secrets in comparisons, audit entries or snapshots', () => {
    const { configure, command, view, sim } = world();
    configure('enable password TeachingOnly', 'ntp authentication-key 19 md5 ClassroomOnly');
    const diff = command('show archive config differences running-config flash:approved.cfg');
    expect(diff).toContain('ntp authentication-key');
    for (const output of [diff, JSON.stringify(view()), JSON.stringify(sim.snapshot().devices.find(d => d.id === 'edge')?.recovery)])
      expect(output).not.toMatch(/TeachingOnly|ClassroomOnly/);
  });

  it('resumes an unconfirmed change from the saved remaining simulated time', () => {
    const { sim, command, archive, running } = world();
    archive();
    const previous = running();
    command(replace);
    sim.runFor(37 * SEC);
    const saved = roundTrip(topologyFromJson(topologyToJson(sim.exportTopology())));
    expect(saved.devices.find(d => d.id === 'edge')?.rollback?.remainingNs).toBe(83 * SEC);
    const resumed = world(saved);
    expect(resumed.view().pending!.deadline - resumed.sim.now).toBe(82 * SEC);
    expect(resumed.running()).toBe(running());
    resumed.sim.runFor(82 * SEC);
    expect(resumed.running()).toBe(previous);
    expect(resumed.view().history.at(-1)?.action).toBe('expired');
    expect(resumed.sim.exportTopology().devices.find(d => d.id === 'edge')!.rollback).toBeUndefined();
  });
});

describe('USB storage and version retention', () => {
  it('keeps independent files of the same name, rejects older schema IDs and preserves files across boot and project restore', () => {
    const { sim, edge, command, running } = world();
    const config = running();
    command('copy running-config usbflash0:approved.cfg');
    expect(command('show file systems')).toContain('usbflash0:');
    expect(command('dir usbflash0:')).toContain('approved.cfg');
    expect(command('verify /md5 usbflash0:approved.cfg')).toMatch(/[0-9a-f]{32}/i);
    expect(edge.readFile!('flash', 'approved.cfg')!.content).not.toBe(config);
    const t = sim.exportTopology();
    expect(t.schema).toBe('netforge.topology/1.5');
    expect(() => parseTopology({ ...t, schema: 'netforge.topology/1.4' })).toThrow();
    const restored = world(roundTrip(t));
    expect(restored.edge.readFile!('usbflash0', 'approved.cfg')!.content).toBe(config);
    restored.edge.reload(restored.sim.now);
    restored.sim.runToIdle();
    expect(restored.edge.readFile!('usbflash0', 'approved.cfg')!.content).toBe(config);
    command('delete usbflash0:approved.cfg');
    expect(edge.readFile!('usbflash0', 'approved.cfg')).toBeUndefined();
    expect(edge.readFile!('flash', 'approved.cfg')).toBeDefined();
    expect(sim.exportTopology().schema).toBe('netforge.topology/1.4');
  });

  it('rotates only verified versions after a successful write and handles filename collisions safely', () => {
    const { sim, command, configure, view, edge, exec } = world();
    command('copy running-config usbflash0:edge-1');
    configure('archive', 'path usbflash0:edge', 'maximum 2', 'write-memory', 'exit');
    command('archive config');
    command('write memory');
    command('archive config');
    expect(view().versions.map(v => v.number)).toEqual([3, 4]);
    expect(edge.readFile!('usbflash0', 'edge-1')).toBeDefined();
    expect(edge.readFile!('usbflash0', 'edge-2')).toBeUndefined();
    configure('archive', 'no write-memory', 'exit');
    command('write memory');
    expect(view().versions.map(v => v.number)).toEqual([3, 4]);
    for (const line of ['maximum 0', 'maximum 15', 'path nvram:trial', 'path usbflash0:../bad'])
      expect(sim.configure('edge', ['archive', line, 'exit']).ok, line).toBe(false);
    expect(exec('configure replace flash:approved.cfg force time 0').error).toBeDefined();
  });

  it('bounds USB bytes and combined file count without discarding the previous archive', () => {
    const { sim, archive, view, edge, exec } = world();
    archive();
    const used = edge.dir!('usbflash0')!.used;
    const content = imageHeader(USB_CAPACITY - used);
    edge.applyActions('sim', [{ type: 'storage', op: 'write', fs: 'usbflash0', path: 'data', file: { content } }], sim.now);
    expect(edge.dir!('usbflash0')?.free).toBe(0);
    expect(exec('archive config').error).toBeDefined();
    expect(view().versions.map(v => v.number)).toEqual([1]);
    const t = sim.exportTopology();
    const router = t.devices.find(d => d.id === 'edge')!;
    router.files = [...router.files!, { path: 'oversize', fs: 'usbflash0', content: 'x' }];
    expect(() => parseTopology(t)).toThrow();
    const full = original();
    const target = full.devices.find(d => d.id === 'edge')!;
    const entries = [...target.files!];
    while (entries.length < MAX_TOPOLOGY_FILES_PER_DEVICE) entries.push({ path: 'a' + entries.length, fs: 'flash', content: 'x' });
    target.files = entries;
    full.schema = schemaIdFor(full);
    const crowded = world(full);
    expect(crowded.exec('copy running-config usbflash0:other').error).toBeDefined();
    expect(crowded.edge.files!('usbflash0')).toHaveLength(0);
  });
});

describe('Change safety lesson and lab', () => {
  it('checks the working path and the restricted path again from NVRAM without restarting the live router', () => {
    const { grade, sim, edge, configure, view } = world();
    sim.runToIdle();
    expect(grade().score).toBe(0);
    configure(...plan);
    sim.runToIdle();
    const before = sim.position(), boot = edge.bootedAt;
    expect(grade().score).toBe(100);
    expect(sim.position()).toEqual(before);
    expect(edge.bootedAt).toBe(boot);
    expect(view().comparison?.total).toBe(2);
    configure(staleRoutes[1]!);
    const partial = grade();
    expect(partial.score).toBe(50);
    expect(partial.results.filter(r => !r.pass).map(r => r.task)).toEqual(['repair', 'restart']);
  });

  it('rejects an unsaved repair even if both current service tests pass', () => {
    const { grade, configure, sim } = world();
    sim.runToIdle();
    configure(...plan.slice(0, -1));
    sim.runToIdle();
    const check = grade();
    expect(check.score).toBe(75);
    expect(check.results.find(r => r.task === 'restart')!.assertions.slice(-2).every(a => !a.pass)).toBe(true);
  });
});
