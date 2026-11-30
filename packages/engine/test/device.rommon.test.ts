/**
 * device.rommon — [S30] [S31] the boot path and ROM monitor (ARCHITECTURE-P3C §3.4 steps 7–8; §7 W2b device; rulings
 * RC5 (f) and RC8 (f)):
 *   • on a model with `DeviceModel.storage` the boot latches the register and chooses its image: no `boot system` line
 *     boots the model's image; the first line naming the model's image or a flash file with an image header boots it;
 *     lines naming no such file halt in ROMMON (`missing-image`); a boot field of 0 halts in ROMMON (`boot-field`);
 *   • a console break inside the boot window (`consoleBreak`) halts a router with nvram: in ROMMON; nothing else does
 *     (booted, off, a switch, a model without storage). In ROMMON no process runs and no port comes up;
 *   • `rommonBoot` leaves ROMMON and boots `bootNs` later with the register written by then: bit 0x40 ignores the
 *     startup configuration, which stays saved;
 *   • `nvram:startup-config`: `readFile` renders the saved configuration; a storage write replaces it, bounded by
 *     `nvramBytes` (ruling RC8 (f));
 *   • a real-catalog router (no storage before the W4b flip) boots exactly as before and has none of this.
 * The routers come from `test/staged.world.ts` at stage 'P3c' (`P3C_STORAGE`), like device.storage.flash.test.ts.
 */
import { describe, expect, it } from 'vitest';
import type { DeviceCatalog, DeviceRuntime, DeviceSpec } from '../src/contracts/device.js';
import type { DebugEvent } from '../src/contracts/process.js';
import { DEFAULT_CONFIG_REGISTER, type FileSystemId } from '../src/contracts/storage.js';
import { SEC, type SimTime } from '../src/contracts/time.js';
import type { TraceEvent } from '../src/contracts/trace.js';
import { createRng } from '../src/core/prng.js';
import { createScheduler } from '../src/core/scheduler.js';
import type { Scheduler } from '../src/contracts/events.js';
import { createTable } from '../src/core/table.js';
import {
  CONFIG_REGISTER_BOOT_FIELD,
  CONFIG_REGISTER_IGNORE_STARTUP,
  NVRAM_STARTUP_CONFIG,
  bootSystemFilesOf,
  createDevice,
  imageVersionOf,
} from '../src/device/device.js';
import { imageHeader } from '../src/io/schema.js';
import { parseConfigText } from '../src/cli/config-ast.js';
import { createPduFactory } from '../src/pdu/factory.js';
import { P3C_STORAGE, createStagedCatalog } from './staged.world.js';

interface Rig {
  readonly device: DeviceRuntime;
  readonly events: TraceEvent[];
  readonly scheduler: Scheduler;
  /** Dispatch the device's own events (boot, timers) up to and including `until`. */
  run(until: SimTime): void;
}

function rig(type: string, catalog: DeviceCatalog, opts: { power?: boolean; startupConfig?: string; runningConfig?: string } = {}): Rig {
  const events: TraceEvent[] = [];
  const scheduler = createScheduler();
  const spec: DeviceSpec = {
    id: 'd_1',
    type,
    name: 'R1',
    position: { x: 0, y: 0 },
    power: opts.power ?? false,
    ...(opts.startupConfig !== undefined ? { startupConfig: opts.startupConfig } : {}),
    ...(opts.runningConfig !== undefined ? { runningConfig: opts.runningConfig } : {}),
    modules: [],
    macSalt: 0,
  };
  const device = createDevice(
    spec,
    {
      scheduler,
      trace: { emit: (ev) => events.push(ev) },
      rng: createRng(42).split(`device:${spec.id}`),
      pdus: createPduFactory(),
      catalog,
      tables: createTable,
      transmit: (_f, _p, now) => ({ ok: true, link: 'l_1', txStart: now, txEnd: now + 1000, arrive: now + 2000 }),
      onPortAdmin: () => undefined,
      onPortPhyConfig: () => undefined,
      mediumOp: () => undefined,
      airView: () => ({ visibleBss: () => [], link: () => undefined }),
      cliSink: { output: () => undefined, done: () => undefined },
    },
    0,
  );
  const run = (until: SimTime): void => {
    for (let guard = 0; guard < 10_000; guard++) {
      const t = scheduler.peekTime();
      if (t === undefined || t > until) return;
      const ev = scheduler.next();
      if (ev === undefined) return;
      if (ev.kind === 'boot') device.onBoot(ev.at);
      else if (ev.kind === 'timer') device.onTimer(ev.process, ev.key, ev.at);
    }
    throw new Error('the device never went idle');
  };
  return { device, events, scheduler, run };
}

const p3c = (): DeviceCatalog => createStagedCatalog({ stage: 'P3c' });
const historical = (): DeviceCatalog => createStagedCatalog({ stage: 'P3' });
const NF2911 = 'router.nf2911';
const storage = P3C_STORAGE[NF2911]!;
const MIB = 1024 * 1024;

const runtimeDebug = (events: readonly TraceEvent[]): string[] =>
  events
    .filter((e) => e.kind === 'debug')
    .map((e) => (e as unknown as { event: DebugEvent }).event)
    .filter((d) => d.category === 'runtime')
    .map((d) => d.message);
const deviceStates = (events: readonly TraceEvent[]): { power: boolean; booted: boolean }[] =>
  events.filter((e) => e.kind === 'deviceState').map((e) => ({ power: (e as { power: boolean }).power, booted: (e as { booted: boolean }).booted }));
const write = (fs: FileSystemId, path: string, content: string) => ({ type: 'storage', op: 'write', fs, path, file: { content } }) as const;
const booted = (r: Rig): boolean => r.device.bootedAt !== undefined;
/** An image file's content (§3.4 step 7): the header, then a fixed filler. */
const imageContent = (nominalBytes: number): string => imageHeader(nominalBytes) + '.'.repeat(64);

/** Power the rig on at `t` and boot it (the model's `bootNs` later). */
function powerOnAndBoot(r: Rig, t: SimTime): void {
  r.device.setPower(true, t);
  r.run(t + r.device.model.bootNs);
}

describe('the pure helpers', () => {
  it('imageVersionOf reads the text between the last dash and .bin', () => {
    expect(imageVersionOf('nf2900-15.9.bin')).toBe('15.9');
    expect(imageVersionOf('nf4300-17.6.BIN')).toBe('17.6');
    expect(imageVersionOf('image.bin')).toBe('image');
    expect(imageVersionOf('nf2900-')).toBe('nf2900-');
  });

  it('bootSystemFilesOf lists the flash names in configuration order, null for another source, nothing negated', () => {
    const ast = parseConfigText(
      ['hostname R1', 'boot system flash:nf2900-15.9.bin', 'boot system flash nf2900-15.7.bin', 'boot system backup.bin', 'boot system tftp://10.0.0.100/x.bin', 'boot system usbflash0:y.bin', 'boot system FLASH:z.bin', 'no boot system flash:gone.bin', 'interface GigabitEthernet0/0', ' boot system flash:nested.bin'].join('\n'),
    );
    expect(bootSystemFilesOf(ast)).toEqual(['nf2900-15.9.bin', 'nf2900-15.7.bin', 'backup.bin', null, null, 'z.bin']);
    expect(bootSystemFilesOf(parseConfigText('hostname R1\n'))).toEqual([]);
  });

  it('the register constants', () => {
    expect(CONFIG_REGISTER_IGNORE_STARTUP).toBe(0x40);
    expect(CONFIG_REGISTER_BOOT_FIELD).toBe(0xf);
    expect(DEFAULT_CONFIG_REGISTER | CONFIG_REGISTER_IGNORE_STARTUP).toBe(0x2142);
    expect(DEFAULT_CONFIG_REGISTER & CONFIG_REGISTER_BOOT_FIELD).toBe(2);
  });
});

describe('a historical P3-stage router has no storage and boots exactly as before', () => {
  it('no image, no ROMMON, and a break or a ROMMON boot changes nothing', () => {
    const r = rig(NF2911, historical(), { startupConfig: 'hostname REAL\n' });
    r.device.setPower(true, 1 * SEC);
    expect(r.device.consoleBreak?.(2 * SEC)).toBe(false);
    expect(r.device.rommon?.()).toBeUndefined();
    r.run(1 * SEC + r.device.model.bootNs);
    expect(booted(r)).toBe(true);
    expect(r.device.runningImage?.()).toBeUndefined();
    expect(r.device.rommonBoot?.(50 * SEC)).toBe(false);
    expect(r.device.running.render()).toContain('hostname REAL');
    expect(deviceStates(r.events)).toEqual([{ power: true, booted: false }, { power: true, booted: true }]);
  });
});

describe('the boot path on a model with storage ([S30])', () => {
  it('no boot system line boots the model image; the register in effect is latched at boot', () => {
    const r = rig(NF2911, p3c(), { startupConfig: 'hostname R1\n' });
    expect(r.device.runningImage?.()).toBeUndefined();
    powerOnAndBoot(r, 1 * SEC);
    expect(booted(r)).toBe(true);
    expect(r.device.runningImage?.()).toEqual({ file: storage.image.file, version: storage.image.version });
    expect(r.device.rommon?.()).toBeUndefined();
    expect(r.device.configRegister?.()).toEqual({ current: DEFAULT_CONFIG_REGISTER, next: DEFAULT_CONFIG_REGISTER });
    // off: no running image
    r.device.setPower(false, 60 * SEC);
    expect(r.device.runningImage?.()).toBeUndefined();
  });

  it('a boot system line naming an image in flash boots it; the version comes from its name', () => {
    const r = rig(NF2911, p3c(), { startupConfig: 'hostname R1\nboot system flash:nf2900-15.9.bin\n' });
    // the image is copied before the first boot (a 1.4 load does this); then the boot runs it
    r.device.applyActions('tftp', [write('flash', 'nf2900-15.9.bin', imageContent(40 * MIB))], 0);
    powerOnAndBoot(r, 1 * SEC);
    expect(r.device.runningImage?.()).toEqual({ file: 'nf2900-15.9.bin', version: '15.9' });
    expect(r.device.rommon?.()).toBeUndefined();
  });

  it("a boot system line naming the model's own image boots it; one naming only another source boots nothing", () => {
    const own = rig(NF2911, p3c(), { startupConfig: `boot system flash ${storage.image.file}\n` });
    powerOnAndBoot(own, 1 * SEC);
    expect(own.device.runningImage?.()).toEqual({ file: storage.image.file, version: storage.image.version });
    const tftp = rig(NF2911, p3c(), { startupConfig: 'boot system tftp://10.0.0.100/nf2900-15.9.bin\n' });
    powerOnAndBoot(tftp, 1 * SEC);
    expect(booted(tftp)).toBe(false);
    expect(tftp.device.rommon?.()).toEqual({ reason: 'missing-image' });
  });

  it('a missing image halts in ROMMON: no process runs and no port comes up; the first named file is reported', () => {
    const r = rig(NF2911, p3c(), { startupConfig: 'hostname R1\nboot system flash:nf2900-15.9.bin\nboot system flash:notes.txt\n' });
    r.device.applyActions('tftp', [write('flash', 'notes.txt', 'not an image')], 0);
    powerOnAndBoot(r, 1 * SEC);
    expect(booted(r)).toBe(false);
    expect(r.device.rommon?.()).toEqual({ reason: 'missing-image', file: 'nf2900-15.9.bin' });
    expect(r.device.runningImage?.()).toBeUndefined();
    expect(r.device.stateSnapshots()).toEqual([]);
    expect(deviceStates(r.events)).toEqual([{ power: true, booted: false }]);
    // the image arrives (a copy made in ROMMON is not modelled; a later power cycle is): the next boot runs it
    r.device.applyActions('tftp', [write('flash', 'nf2900-15.9.bin', imageContent(40 * MIB))], 30 * SEC);
    expect(r.device.rommonBoot?.(31 * SEC)).toBe(true);
    expect(r.device.rommon?.()).toBeUndefined();
    r.run(31 * SEC + r.device.model.bootNs);
    expect(booted(r)).toBe(true);
    expect(r.device.runningImage?.()).toEqual({ file: 'nf2900-15.9.bin', version: '15.9' });
  });

  it('a boot field of 0 halts every boot in ROMMON until the register is written', () => {
    const r = rig(NF2911, p3c(), { startupConfig: 'hostname R1\n' });
    expect(r.device.setConfigRegister?.(0x2100)).toBe(true);
    powerOnAndBoot(r, 1 * SEC);
    expect(r.device.rommon?.()).toEqual({ reason: 'boot-field' });
    expect(r.device.configRegister?.()).toEqual({ current: 0x2100, next: 0x2100 });
    // `boot` in ROMMON without confreg: ROMMON again
    expect(r.device.rommonBoot?.(20 * SEC)).toBe(true);
    r.run(20 * SEC + r.device.model.bootNs);
    expect(r.device.rommon?.()).toEqual({ reason: 'boot-field' });
    // `confreg 0x2102` then `boot`
    expect(r.device.setConfigRegister?.(DEFAULT_CONFIG_REGISTER)).toBe(true);
    expect(r.device.rommonBoot?.(40 * SEC)).toBe(true);
    r.run(40 * SEC + r.device.model.bootNs);
    expect(booted(r)).toBe(true);
    expect(r.device.rommon?.()).toBeUndefined();
    expect(r.device.configRegister?.()).toEqual({ current: DEFAULT_CONFIG_REGISTER, next: DEFAULT_CONFIG_REGISTER });
  });
});

describe('the break window and ROM monitor ([S31], §3.4 step 8)', () => {
  it('recovery discards a saved running-config without deleting the startup configuration', () => {
    const saved = 'hostname Locked\nenable secret old-secret\n';
    const r = rig(NF2911, p3c(), { power: true, startupConfig: saved, runningConfig: saved });
    expect(r.device.consoleBreak?.(SEC)).toBe(true);
    expect(r.device.setConfigRegister?.(0x2142)).toBe(true);
    expect(r.device.rommonBoot?.(2 * SEC)).toBe(true);
    r.run(2 * SEC + r.device.model.bootNs);
    expect(booted(r)).toBe(true);
    expect(r.device.running.render()).not.toContain('old-secret');
    expect(r.device.running.render()).not.toContain('hostname Locked');
    expect(r.device.startup?.render()).toContain('hostname Locked');
    expect(r.device.startup?.render()).toContain('old-secret');
  });
  it('a console break inside the boot window halts a router in ROMMON; boot resumes with rommonBoot', () => {
    const r = rig(NF2911, p3c(), { startupConfig: 'hostname R1\n' });
    r.device.setPower(true, 1 * SEC);
    expect(r.device.consoleBreak?.(2 * SEC)).toBe(true);
    expect(r.device.rommon?.()).toEqual({ reason: 'break' });
    // the boot event is cancelled: running the window through boots nothing
    r.run(1 * SEC + r.device.model.bootNs + 1 * SEC);
    expect(booted(r)).toBe(false);
    expect(deviceStates(r.events)).toEqual([{ power: true, booted: false }]);
    // a second break in ROMMON changes nothing
    expect(r.device.consoleBreak?.(3 * SEC)).toBe(false);
    // `boot`: the device boots bootNs later
    const t = 10 * SEC;
    expect(r.device.rommonBoot?.(t)).toBe(true);
    expect(r.device.rommon?.()).toBeUndefined();
    expect(r.device.rommonBoot?.(t)).toBe(false);
    r.run(t + r.device.model.bootNs - 1);
    expect(booted(r)).toBe(false);
    r.run(t + r.device.model.bootNs);
    expect(booted(r)).toBe(true);
    expect(r.device.running.render()).toContain('hostname R1');
    expect(deviceStates(r.events)).toEqual([{ power: true, booted: false }, { power: true, booted: true }]);
  });

  it('a break outside the window does nothing: booted, off, and the second break of a new window works again', () => {
    const r = rig(NF2911, p3c(), { startupConfig: 'hostname R1\n' });
    expect(r.device.consoleBreak?.(0)).toBe(false); // off
    powerOnAndBoot(r, 1 * SEC);
    expect(r.device.consoleBreak?.(30 * SEC)).toBe(false); // booted
    expect(r.device.rommon?.()).toBeUndefined();
    r.device.setPower(false, 40 * SEC);
    expect(r.device.consoleBreak?.(41 * SEC)).toBe(false); // off again
    r.device.setPower(true, 42 * SEC);
    expect(r.device.consoleBreak?.(42 * SEC + r.device.model.bootNs - 1)).toBe(true); // the window's last instant
    expect(r.device.rommon?.()).toEqual({ reason: 'break' });
    // power-off leaves ROMMON (RAM); the next power-on boots normally
    r.device.setPower(false, 50 * SEC);
    expect(r.device.rommon?.()).toBeUndefined();
    powerOnAndBoot(r, 51 * SEC);
    expect(booted(r)).toBe(true);
  });

  it('a switch with storage takes no break (a mode button is not modelled); no ROMMON for it', () => {
    const r = rig('switch.nfc2960', p3c(), { startupConfig: 'hostname SW1\n' });
    expect(r.device.hasFileStore?.('nvram')).toBe(true);
    r.device.setPower(true, 1 * SEC);
    expect(r.device.consoleBreak?.(2 * SEC)).toBe(false);
    expect(r.device.rommon?.()).toBeUndefined();
    r.run(1 * SEC + r.device.model.bootNs);
    expect(booted(r)).toBe(true);
    expect(r.device.runningImage?.()).toEqual({ file: P3C_STORAGE['switch.nfc2960']!.image.file, version: P3C_STORAGE['switch.nfc2960']!.image.version });
  });

  it('password recovery: confreg 0x2142 in ROMMON ignores the startup configuration, which stays saved', () => {
    const r = rig(NF2911, p3c(), { startupConfig: 'hostname LOCKED\nenable secret 5 forgotten\nboot system flash:missing.bin\n' });
    r.device.setPower(true, 1 * SEC);
    expect(r.device.consoleBreak?.(2 * SEC)).toBe(true);
    expect(r.device.setConfigRegister?.(0x2142)).toBe(true);
    expect(r.device.configRegister?.()).toEqual({ current: DEFAULT_CONFIG_REGISTER, next: 0x2142 });
    expect(r.device.rommonBoot?.(3 * SEC)).toBe(true);
    r.run(3 * SEC + r.device.model.bootNs);
    expect(booted(r)).toBe(true);
    // the register in effect is the one written in ROMMON; the startup configuration (and its boot system line, which
    // names a missing image) was ignored: the model image runs, and the running configuration has none of it
    expect(r.device.configRegister?.()).toEqual({ current: 0x2142, next: 0x2142 });
    expect(r.device.runningImage?.()).toEqual({ file: storage.image.file, version: storage.image.version });
    expect(r.device.running.render()).not.toContain('hostname LOCKED');
    expect(r.device.running.render()).not.toContain('enable secret');
    expect(r.device.startup?.render()).toContain('hostname LOCKED');
    // `config-register 0x2102`, save, reload: the saved configuration (the old one, nothing was copied) boots again
    expect(r.device.setConfigRegister?.(DEFAULT_CONFIG_REGISTER)).toBe(true);
    expect(r.device.configRegister?.()).toEqual({ current: 0x2142, next: DEFAULT_CONFIG_REGISTER });
    r.device.applyActions('tftp', [write('nvram', NVRAM_STARTUP_CONFIG, 'hostname RECOVERED\nenable secret 5 new\n')], 50 * SEC);
    r.device.setPower(false, 60 * SEC);
    powerOnAndBoot(r, 61 * SEC);
    expect(r.device.configRegister?.()).toEqual({ current: DEFAULT_CONFIG_REGISTER, next: DEFAULT_CONFIG_REGISTER });
    expect(r.device.running.render()).toContain('hostname RECOVERED');
  });
});

describe('nvram:startup-config through the storage seam (ruling RC8 (f))', () => {
  it('readFile renders the saved configuration; a write replaces it; the running configuration is untouched', () => {
    const r = rig(NF2911, p3c(), { startupConfig: 'hostname R1\n' });
    powerOnAndBoot(r, 1 * SEC);
    const before = r.device.readFile?.('nvram', NVRAM_STARTUP_CONFIG);
    expect(before?.content).toBe(r.device.startup?.render());
    expect(before).toMatchObject({ fs: 'nvram', path: NVRAM_STARTUP_CONFIG, modifiedAt: 0 });
    expect(r.device.readFile?.('nvram', 'other')).toBeUndefined();
    r.device.applyActions('tftp', [write('nvram', NVRAM_STARTUP_CONFIG, 'hostname FROM-TFTP\n')], 10 * SEC);
    expect(r.device.startup?.render()).toContain('hostname FROM-TFTP');
    expect(r.device.readFile?.('nvram', NVRAM_STARTUP_CONFIG)?.content).toBe(r.device.startup?.render());
    expect(r.device.running.render()).toContain('hostname R1');
    expect(r.device.files?.('nvram')).toEqual([]);
    expect(r.device.dir?.('nvram')?.virtual.map((f) => f.path)).toEqual([NVRAM_STARTUP_CONFIG]);
    expect(runtimeDebug(r.events)).toEqual([]);
  });

  it('a write without content or beyond nvramBytes is refused with a runtime debug line', () => {
    const r = rig(NF2911, p3c(), { startupConfig: 'hostname R1\n' });
    powerOnAndBoot(r, 1 * SEC);
    r.device.applyActions('tftp', [{ type: 'storage', op: 'write', fs: 'nvram', path: NVRAM_STARTUP_CONFIG }], 10 * SEC);
    r.device.applyActions('tftp', [write('nvram', NVRAM_STARTUP_CONFIG, 'x'.repeat(storage.nvramBytes + 1))], 11 * SEC);
    expect(runtimeDebug(r.events)).toEqual([
      `storage write of ${NVRAM_STARTUP_CONFIG} ignored: no content`,
      `storage write of ${NVRAM_STARTUP_CONFIG} ignored: not enough space on nvram: (${storage.nvramBytes} bytes, ${storage.nvramBytes + 1} needed)`,
    ]);
    expect(r.device.startup?.render()).toContain('hostname R1');
  });
});
