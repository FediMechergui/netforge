import type { DeviceModel } from '../../contracts/device.js';

/** P3c virtual NF-OS images. Nominal sizes drive capacity and simulated transfer time. */
type Storage = NonNullable<DeviceModel['storage']>;
const KIB = 1024, MIB = 1024 * KIB, GIB = 1024 * MIB;
const storage = (flashBytes: number, nvramBytes: number, file: string, version: string, nominalMib: number): Storage =>
  Object.freeze({ flashBytes, nvramBytes, image: Object.freeze({ file, version, nominalBytes: nominalMib * MIB }) });

export const NFOS_STORAGE: Readonly<Record<string, Storage>> = Object.freeze({
  'router.nf1941': storage(256 * MIB, 256 * KIB, 'nf1900-15.7.bin', '15.7', 36),
  'router.nf2911': storage(256 * MIB, 256 * KIB, 'nf2900-15.7.bin', '15.7', 38),
  'router.nf4331': storage(4 * GIB, 32 * MIB, 'nf4300-17.6.bin', '17.6', 512),
  'router.nf4451': storage(8 * GIB, 32 * MIB, 'nf4400-17.6.bin', '17.6', 600),
  'router.nfgeneric': storage(256 * MIB, 256 * KIB, 'nfrtr-15.7.bin', '15.7', 36),
  'switch.nfc2960-8': storage(64 * MIB, 64 * KIB, 'nf2960-15.2.bin', '15.2', 20),
  'switch.nfc2960': storage(64 * MIB, 64 * KIB, 'nf2960-15.2.bin', '15.2', 20),
  'switch.nfc2960-48': storage(64 * MIB, 64 * KIB, 'nf2960-15.2.bin', '15.2', 20),
  'switch.nfc2960-24pg': storage(64 * MIB, 64 * KIB, 'nf2960-15.2.bin', '15.2', 20),
  'switch.nfc9200-48': storage(2 * GIB, 2 * MIB, 'nf9200-17.6.bin', '17.6', 400),
  'mlswitch.nfc3650-24': storage(2 * GIB, 2 * MIB, 'nf3650-16.12.bin', '16.12', 420),
  'mlswitch.nfc9300-48': storage(8 * GIB, 2 * MIB, 'nf9300-17.6.bin', '17.6', 480),
  'dcswitch.nfn9k-48': storage(32 * GIB, 4 * MIB, 'nfn9k-10.2.bin', '10.2', 1800),
  'dcswitch.nfn9k-32': storage(32 * GIB, 4 * MIB, 'nfn9k-10.2.bin', '10.2', 1800),
});
