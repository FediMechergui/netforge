/**
 * sim.topology.v14 — the 1.4 members through the Simulation (ARCHITECTURE-P3C D2, §2.9, §3.4 steps 6–8; ruling RC5 (f),
 * W2b device; a reviewed edit of sim/simulation.ts), on the P3c staged catalog (`P3C_STORAGE`; the real catalog has no
 * storage before the W4b flip):
 *   • `populate` writes a document's `fs: 'flash'` files to the router's `flash:` store (with `nominalBytes` for an image)
 *     and `nvram.configRegister` to the register, before the first boot reads it;
 *   • `exportTopology` writes the `files:` store first, then the `flash:` files with `fs` and `nominalBytes`, and `nvram
 *     {configRegister}` only when the next register is not 0x2102, and sets `schema = schemaIdFor(topo)` (1.4 for a 1.4
 *     member, also in a P1 world; 1.3 / 1.2 / 1.1 otherwise, byte-identically);
 *   • a 1.4 world round-trips: load → export equals the document, and a register written by the learner survives;
 *   • `ProcessCtx.hasFileStore` (ruling RC8 (f)): the device's rule through the ctx, absent on a host without it.
 */
import { describe, expect, it } from 'vitest';
import type { DeviceRuntime } from '../src/contracts/device.js';
import type { FileSystemId } from '../src/contracts/storage.js';
import { DEFAULT_CONFIG_REGISTER, IMAGE_HEADER_BYTES, IMAGE_TRANSFER_SCALE } from '../src/contracts/storage.js';
import { TOPOLOGY_SCHEMA_ID_1_1, TOPOLOGY_SCHEMA_ID_1_3, TOPOLOGY_SCHEMA_ID_1_4, type Topology, type TopologyDevice } from '../src/contracts/topology.js';
import { createRng } from '../src/core/prng.js';
import { createProcessCtx, type ProcessHost } from '../src/device/process-ctx.js';
import { imageHeader } from '../src/io/schema.js';
import { createSimulation } from '../src/sim/simulation.js';
import { P3C_STORAGE, createStagedCatalog } from './staged.world.js';

const p3cCatalog = createStagedCatalog({ stage: 'P3c' });
const MIB = 1024 * 1024;
const NF2911 = 'router.nf2911';

/** An image file's content (§3.4 step 7): the header, then a fixed filler, ⌈nominal / IMAGE_TRANSFER_SCALE⌉ bytes. */
const imageContent = (nominalBytes: number): string => imageHeader(nominalBytes) + '.'.repeat(Math.ceil(nominalBytes / IMAGE_TRANSFER_SCALE) - IMAGE_HEADER_BYTES);
const IMAGE = 'nf2900-15.9.bin';
const IMAGE_BYTES = 40 * MIB;

const router = (over: Partial<TopologyDevice> = {}): TopologyDevice => ({
  id: 'r1',
  type: NF2911,
  name: 'R1',
  position: { logical: [10, 20] },
  power: true,
  config: 'hostname LOCKED\n',
  ...over,
});
const server = (over: Partial<TopologyDevice> = {}): TopologyDevice => ({ id: 's1', type: 'server.nfserver', name: 'SRV1', position: { logical: [0, 0] }, power: true, ...over });

/** A 1.4 document: R1 with a flash backup, a copied image and register 0x2142; SRV1 with the image in files:. */
function v14Doc(profile: 'P3' | undefined): Topology {
  const t: Topology = {
    schema: TOPOLOGY_SCHEMA_ID_1_4,
    seed: 7,
    devices: [
      router({
        files: [
          { path: IMAGE, content: imageContent(IMAGE_BYTES), fs: 'flash', nominalBytes: IMAGE_BYTES },
          { path: 'r1-confg', content: 'hostname R1\nend\n', fs: 'flash' },
        ],
        nvram: { configRegister: 0x2142 },
      }),
      server({ files: [{ path: IMAGE, content: imageContent(IMAGE_BYTES), nominalBytes: IMAGE_BYTES }] }),
    ],
    links: [],
  };
  if (profile !== undefined) t.profile = profile;
  return t;
}

const store = (dev: DeviceRuntime | undefined, fs: FileSystemId): { path: string; nominalBytes?: number }[] =>
  (dev?.files?.(fs) ?? []).map((m) => (m.nominalBytes === undefined ? { path: m.path } : { path: m.path, nominalBytes: m.nominalBytes }));

describe('loading a 1.4 document (populate)', () => {
  it('writes flash files with their nominal size and the register, which the first boot reads', () => {
    const sim = createSimulation({ seed: 1, catalog: p3cCatalog });
    sim.loadTopology(v14Doc('P3'));
    const r1 = sim.device('r1');
    const s1 = sim.device('s1');
    expect(store(r1, 'flash')).toEqual([{ path: IMAGE, nominalBytes: IMAGE_BYTES }, { path: 'r1-confg' }]);
    expect(store(r1, 'files')).toEqual([]);
    expect(store(s1, 'files')).toEqual([{ path: IMAGE, nominalBytes: IMAGE_BYTES }]);
    expect(store(s1, 'flash')).toEqual([]);
    expect(r1?.dir?.('flash')?.used).toBe(P3C_STORAGE[NF2911]!.image.nominalBytes + IMAGE_BYTES + 'hostname R1\nend\n'.length);
    // before the boot: the register is written to nvram: and not yet in effect
    expect(r1?.configRegister?.()).toEqual({ current: DEFAULT_CONFIG_REGISTER, next: 0x2142 });
    sim.runToIdle();
    // the boot latched it: bit 0x40 ignored the startup configuration (which stays saved), the model image runs
    expect(r1?.configRegister?.()).toEqual({ current: 0x2142, next: 0x2142 });
    expect(r1?.bootedAt).toBeDefined();
    expect(r1?.running.render()).not.toContain('hostname LOCKED');
    expect(r1?.startup?.render()).toContain('hostname LOCKED');
    expect(r1?.runningImage?.()).toEqual({ file: P3C_STORAGE[NF2911]!.image.file, version: P3C_STORAGE[NF2911]!.image.version });
    expect(sim.profile).toBe('P3');
  });

  it('a 1.3 document (no fs, no nominalBytes, no nvram) loads exactly as before', () => {
    const sim = createSimulation({ seed: 1, catalog: p3cCatalog });
    sim.loadTopology({ schema: TOPOLOGY_SCHEMA_ID_1_3, seed: 7, profile: 'P3', devices: [router(), server({ files: [{ path: 'a.py', content: 'x' }] })], links: [] });
    expect(store(sim.device('r1'), 'flash')).toEqual([]);
    expect(sim.device('r1')?.configRegister?.()).toEqual({ current: DEFAULT_CONFIG_REGISTER, next: DEFAULT_CONFIG_REGISTER });
    expect(store(sim.device('s1'), 'files')).toEqual([{ path: 'a.py' }]);
  });
});

describe('exporting the 1.4 members (exportTopology)', () => {
  it('a 1.4 P3 world round-trips: files with fs and nominalBytes, nvram when the register is not 0x2102, schema 1.4', () => {
    const sim = createSimulation({ seed: 1, catalog: p3cCatalog });
    const doc = v14Doc('P3');
    sim.loadTopology(doc);
    sim.runToIdle();
    const out = sim.exportTopology();
    expect(out.schema).toBe(TOPOLOGY_SCHEMA_ID_1_4);
    expect(out.profile).toBe('P3');
    const r1 = out.devices.find((d) => d.id === 'r1')!;
    const s1 = out.devices.find((d) => d.id === 's1')!;
    expect(r1.files).toEqual(doc.devices[0]!.files);
    expect(r1.nvram).toEqual({ configRegister: 0x2142 });
    expect(r1.config).toContain('hostname LOCKED');
    expect(s1.files).toEqual(doc.devices[1]!.files);
    expect(s1.nvram).toBeUndefined();
    // the export loads again and exports the same bytes
    const again = createSimulation({ seed: 1, catalog: p3cCatalog });
    again.loadTopology(out);
    again.runToIdle();
    expect(JSON.stringify(again.exportTopology())).toBe(JSON.stringify(out));
  });

  it('the register is exported only when the next one is not 0x2102; flash files alone keep 1.4; none of them gives 1.3', () => {
    const sim = createSimulation({ seed: 1, catalog: p3cCatalog });
    sim.loadTopology(v14Doc('P3'));
    sim.runToIdle();
    const r1 = sim.device('r1')!;
    // the learner's `config-register 0x2102`: the next register is the default, the one in effect still 0x2142
    expect(r1.setConfigRegister?.(DEFAULT_CONFIG_REGISTER)).toBe(true);
    expect(r1.configRegister?.()).toEqual({ current: 0x2142, next: DEFAULT_CONFIG_REGISTER });
    let out = sim.exportTopology();
    expect(out.devices.find((d) => d.id === 'r1')!.nvram).toBeUndefined();
    expect(out.schema).toBe(TOPOLOGY_SCHEMA_ID_1_4);
    // the flash files are deleted: the server's image (an inline `nominalBytes`) still makes it 1.4
    r1.applyActions('tftp', [{ type: 'storage', op: 'delete', fs: 'flash', path: IMAGE }, { type: 'storage', op: 'delete', fs: 'flash', path: 'r1-confg' }], sim.now);
    out = sim.exportTopology();
    expect(out.devices.find((d) => d.id === 'r1')!.files).toBeUndefined();
    expect(out.schema).toBe(TOPOLOGY_SCHEMA_ID_1_4);
    // and the server's image too: a plain 1.3 P3 world again
    sim.device('s1')!.applyActions('script-host', [{ type: 'storage', op: 'delete', fs: 'files', path: IMAGE }], sim.now);
    out = sim.exportTopology();
    expect(out.schema).toBe(TOPOLOGY_SCHEMA_ID_1_3);
    expect(out.devices.every((d) => d.files === undefined && d.nvram === undefined)).toBe(true);
  });

  it('a P1 world with a 1.4 member exports 1.4 without a profile; a plain P1 world stays 1.1', () => {
    const sim = createSimulation({ seed: 1, catalog: p3cCatalog });
    sim.loadTopology(v14Doc(undefined));
    sim.runToIdle();
    expect(sim.profile).toBe('P1');
    const out = sim.exportTopology();
    expect(out.schema).toBe(TOPOLOGY_SCHEMA_ID_1_4);
    expect(out.profile).toBeUndefined();
    expect(out.devices.find((d) => d.id === 'r1')!.nvram).toEqual({ configRegister: 0x2142 });
    // a register written at run time in a P1 world is enough on its own
    const plain = createSimulation({ seed: 1, catalog: p3cCatalog });
    plain.loadTopology({ schema: TOPOLOGY_SCHEMA_ID_1_1, seed: 7, devices: [router()], links: [] });
    plain.runToIdle();
    expect(plain.exportTopology().schema).toBe(TOPOLOGY_SCHEMA_ID_1_1);
    expect(plain.device('r1')!.setConfigRegister?.(0x2142)).toBe(true);
    const written = plain.exportTopology();
    expect(written.schema).toBe(TOPOLOGY_SCHEMA_ID_1_4);
    expect(written.devices[0]!.nvram).toEqual({ configRegister: 0x2142 });
    expect(written.devices[0]!.files).toBeUndefined();
  });

  it('a flash file written at run time is exported after the files: store, with fs and its nominal size', () => {
    const sim = createSimulation({ seed: 1, profile: 'P3', catalog: p3cCatalog });
    sim.addDevice({ id: 'r1', type: NF2911, name: 'R1' });
    sim.runToIdle();
    const r1 = sim.device('r1')!;
    r1.applyActions('tftp', [{ type: 'storage', op: 'write', fs: 'flash', path: 'r1-confg', file: { content: 'hostname R1\n' } }], sim.now);
    r1.applyActions('tftp', [{ type: 'storage', op: 'write', fs: 'flash', path: IMAGE, file: { content: imageContent(MIB) } }], sim.now);
    const out = sim.exportTopology();
    expect(out.schema).toBe(TOPOLOGY_SCHEMA_ID_1_4);
    expect(out.devices[0]!.files).toEqual([
      { path: IMAGE, content: imageContent(MIB), fs: 'flash', nominalBytes: MIB },
      { path: 'r1-confg', content: 'hostname R1\n', fs: 'flash' },
    ]);
    expect(out.devices[0]!.nvram).toBeUndefined();
  });

  it('a real-catalog world exports no 1.4 member (nothing moves before the W4b flip)', () => {
    const sim = createSimulation({ seed: 1, profile: 'P3' });
    sim.addDevice({ id: 'r1', type: NF2911, name: 'R1' });
    sim.runToIdle();
    const out = sim.exportTopology();
    expect(out.schema).toBe(TOPOLOGY_SCHEMA_ID_1_3);
    expect(out.devices[0]!.files).toBeUndefined();
    expect(out.devices[0]!.nvram).toBeUndefined();
  });
});

describe('ProcessCtx.hasFileStore (ruling RC8 (f))', () => {
  const host = (over: Partial<ProcessHost>): ProcessHost => ({ ...over }) as ProcessHost;

  it("is the device's rule when the host has one, and absent otherwise", () => {
    const withRule = createProcessCtx(host({ hasFileStore: (fs) => fs === 'flash' || fs === 'nvram' }), 'tftp', createRng(1));
    expect(withRule.hasFileStore).toBeDefined();
    expect([withRule.hasFileStore!('files'), withRule.hasFileStore!('flash'), withRule.hasFileStore!('nvram')]).toEqual([false, true, true]);
    const without = createProcessCtx(host({}), 'tftp', createRng(1));
    expect(without.hasFileStore).toBeUndefined();
    expect('hasFileStore' in without).toBe(false);
  });

  it('on a real device it answers like DeviceRuntime.hasFileStore', () => {
    const sim = createSimulation({ seed: 1, profile: 'P3', catalog: p3cCatalog });
    sim.addDevice({ id: 'r1', type: NF2911, name: 'R1' });
    const r1 = sim.device('r1')!;
    expect([r1.hasFileStore?.('files'), r1.hasFileStore?.('flash'), r1.hasFileStore?.('nvram')]).toEqual([false, true, true]);
    const ctx = createProcessCtx(r1 as unknown as ProcessHost, 'tftp', createRng(1));
    expect([ctx.hasFileStore?.('files'), ctx.hasFileStore?.('flash'), ctx.hasFileStore?.('nvram')]).toEqual([false, true, true]);
  });
});
