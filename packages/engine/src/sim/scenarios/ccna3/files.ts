/** CCNA 3 lesson 31: actual TFTP transfers, image boot and console password recovery. */
import type { ScenarioInfo } from '../../../contracts/scenario.js';
import { IMAGE_HEADER_BYTES, IMAGE_TRANSFER_SCALE } from '../../../contracts/storage.js';
import { MASK24, ROUTER, SERVER, SWITCH, accessPort, configText, device, link, section, topology } from '../kit.js';
import { pcConfig } from '../templates.js';

export const BACKUP_LAB_IMAGE = 'nf2900-15.9.bin';
export const BACKUP_LAB_IMAGE_BYTES = 40 * 1024 * 1024;
/** The 16-byte header is specified by contracts/storage; remaining wire bytes are a deterministic teaching payload. */
export const BACKUP_LAB_IMAGE_CONTENT = `NFIMG1${String(BACKUP_LAB_IMAGE_BYTES).padStart(10, '0')}${'.'.repeat(Math.ceil(BACKUP_LAB_IMAGE_BYTES / IMAGE_TRANSFER_SCALE) - IMAGE_HEADER_BYTES)}`;
export const BACKUP_LAB_RECOVERED_SECRET = 'Recovered31!';
/** The expected nf1 value for this lab's fixed device id r2. The solution test verifies a fresh enable login. */
const RECOVERED_SECRET_VALUE = 'nf1 72a657d51cc06b5d';

export type BackupLabAction =
  | { readonly op: 'cli'; readonly device: string; readonly lines: readonly string[]; readonly waitMs?: number }
  | { readonly op: 'power-cycle' | 'break'; readonly device: string; readonly waitMs?: number };

/** Interactive work cannot be represented by configure(): copies are jobs, and recovery includes power and break. */
export const BACKUP_LAB_ACTIONS: readonly BackupLabAction[] = Object.freeze([
  { op: 'cli', device: 'R1', lines: ['enable', 'copy running-config tftp://10.31.0.100/r1-confg', 'copy tftp://10.31.0.100/r1-restore.cfg running-config', `copy tftp://10.31.0.100/${BACKUP_LAB_IMAGE} flash:`, '', `verify /md5 flash:${BACKUP_LAB_IMAGE}`, 'configure terminal', `boot system flash:${BACKUP_LAB_IMAGE}`, 'end', 'copy running-config startup-config'] },
  { op: 'cli', device: 'SW1', lines: ['enable', 'copy running-config tftp://10.31.0.100/sw1-confg'] },
  { op: 'power-cycle', device: 'R1', waitMs: 60_000 },
  { op: 'power-cycle', device: 'R2', waitMs: 1_000 },
  { op: 'break', device: 'R2' },
  { op: 'cli', device: 'R2', lines: ['confreg 0x2142', 'reset'], waitMs: 60_000 },
  { op: 'cli', device: 'R2', lines: ['enable', 'copy startup-config running-config', 'configure terminal', `enable secret ${BACKUP_LAB_RECOVERED_SECRET}`, 'config-register 0x2102', 'end', 'copy running-config startup-config'] },
  { op: 'power-cycle', device: 'R2', waitMs: 60_000 },
]);

export const ccna3BackupAndUpgrade: ScenarioInfo = {
  name: 'ccna3-backup-and-upgrade', version: 1, category: 'ccna3-lab', labType: 'guided', course: 'CCNA 3', topic: 'Managing the network',
  title: 'Back up, upgrade and recover',
  description: 'Protect the current configuration with TFTP backups, restore a known-good line, boot a new image and recover a forgotten enable secret while keeping the saved configuration.',
  objectives: ['Back up router and switch configurations over TFTP', 'Merge a known-good configuration into the running configuration', 'Verify and boot a copied image', 'Use console break and the configuration register to recover access', 'Restore normal startup behavior and preserve existing settings'],
  tags: ['TFTP', 'backup', 'flash', 'image', 'ROMMON', 'password recovery'], difficulty: 2, estimatedMinutes: 40,
  requires: [ROUTER, SERVER, SWITCH], seed: 331,
  instructions: [
    '## Before changing anything', '',
    'R1 (10.31.0.1), R2 (10.31.0.2), SW1 (10.31.0.10) and SRV1 (10.31.0.100) share the management LAN. SRV1 holds a known-good r1-restore.cfg and nf2900-15.9.bin. R1 has an incorrect uplink description; R2’s enable secret has been forgotten.',
    '1. Start TFTP in SRV1 Services or type service tftp on in its command prompt. Back up R1 with copy running-config tftp://10.31.0.100/r1-confg. Back up SW1 as sw1-confg. Confirm both files in SRV1 Services before continuing. These backups capture the current state, including the broken description.', '',
    '## Restore and upgrade R1', '',
    '2. Merge the supplied earlier backup with copy tftp://10.31.0.100/r1-restore.cfg running-config. GigabitEthernet0/0 should now say Management uplink. A merge keeps unrelated configuration; copying to startup-config instead replaces the saved configuration.',
    '3. Copy tftp://10.31.0.100/nf2900-15.9.bin to flash: and accept the destination filename. Inspect dir flash: and verify /md5 flash:nf2900-15.9.bin. The image has a nominal size of 40 MiB; its simulated transfer payload is scaled.',
    '4. Configure boot system flash:nf2900-15.9.bin, leave configuration mode and copy running-config startup-config. Power R1 off and on. Wait for boot, then confirm the running image is version 15.9 in show version. A boot line by itself does not mean the new image is running.', '',
    '## Recover R2 without erasing its settings', '',
    '5. Open R2’s console, power it off and on, and send break during boot. At ROMMON enter confreg 0x2142, then reset. Wait for the router to boot without applying its saved configuration.',
    '6. Enter enable, then copy startup-config running-config. This restores the existing settings while retaining your privileged session. Keep Loopback7 and its Keep this configuration description.',
    '7. In configuration mode set enable secret Recovered31! and config-register 0x2102. Save with copy running-config startup-config and power-cycle R2 again.',
    '8. Open a fresh console session, enter enable and use Recovered31!. Confirm show version reports configuration register 0x2102 and verify that Loopback7 still exists.', '',
    'Allow 45 s for each router boot and a few seconds per transfer. TFTP has no authentication or confidentiality; use it here only inside the simulated management LAN.',
  ].join('\n'),
  build: () => topology(331, [
    device('r1', ROUTER, 'R1', 170, 90, configText([['hostname R1'], section('interface GigabitEthernet0/0', [`ip address 10.31.0.1 ${MASK24}`, 'description Broken uplink label', 'no shutdown'])])),
    device('r2', ROUTER, 'R2', 170, 310, configText([['hostname R2'], ['enable secret forgotten-before-maintenance'], section('interface GigabitEthernet0/0', [`ip address 10.31.0.2 ${MASK24}`, 'no shutdown']), section('interface Loopback7', ['ip address 10.31.7.1 255.255.255.255', 'description Keep this configuration'])])),
    device('sw1', SWITCH, 'SW1', 400, 200, configText([['hostname SW1'], ...[1, 2, 3].map((n) => accessPort(`FastEthernet0/${n}`, 1, { portfast: true })), section('interface Vlan1', [`ip address 10.31.0.10 ${MASK24}`, 'no shutdown'])])),
    { ...device('srv1', SERVER, 'SRV1', 630, 200, pcConfig('SRV1', '10.31.0.100', MASK24, '10.31.0.1')), files: [
      { path: 'r1-restore.cfg', content: configText([section('interface GigabitEthernet0/0', ['description Management uplink'])]) },
      { path: BACKUP_LAB_IMAGE, content: BACKUP_LAB_IMAGE_CONTENT, nominalBytes: BACKUP_LAB_IMAGE_BYTES },
    ] },
  ], [link('r1-sw1', 'r1', 'GigabitEthernet0/0', 'sw1', 'FastEthernet0/1'), link('r2-sw1', 'r2', 'GigabitEthernet0/0', 'sw1', 'FastEthernet0/2'), link('srv1-sw1', 'srv1', 'GigabitEthernet0', 'sw1', 'FastEthernet0/3')], ['Back up R1', 'Back up SW1', 'Restore the known-good line', 'Boot the new image', 'Recover R2 and restore its register'], 'Save the running configurations before changing them. Recovery must preserve R2 Loopback7.', { profile: 'P3' }),
  tasks: [
    { id: 'router-backup', title: 'Store the router backup', description: 'SRV1 holds a nonempty r1-confg copied from R1.', points: 15, assertions: [{ kind: 'fact', device: 'SRV1', fact: 'storage.file', subject: 'files:r1-confg', atLeast: 100 }] },
    { id: 'switch-backup', title: 'Store the switch backup', description: 'SRV1 holds a nonempty sw1-confg copied from SW1.', points: 15, assertions: [{ kind: 'fact', device: 'SRV1', fact: 'storage.file', subject: 'files:sw1-confg', atLeast: 100 }] },
    { id: 'restore', title: 'Restore the uplink description', description: 'R1 GigabitEthernet0/0 has the known-good Management uplink description.', points: 20, assertions: [{ kind: 'config', device: 'R1', path: 'interface.GigabitEthernet0/0.description', contains: 'Management uplink' }] },
    { id: 'image', title: 'Run the copied image', description: 'R1 has the new image in flash, selects it for startup and actually runs version 15.9.', points: 25, assertions: [{ kind: 'fact', device: 'R1', fact: 'storage.file', subject: `flash:${BACKUP_LAB_IMAGE}`, atLeast: 1 }, { kind: 'config', device: 'R1', path: 'boot.system', contains: `flash:${BACKUP_LAB_IMAGE}` }, { kind: 'fact', device: 'R1', fact: 'device.imageVersion', equals: '15.9' }] },
    { id: 'recovery', title: 'Recover access and normal startup', description: 'R2 uses Recovered31!, has booted with register 0x2102 and retains Loopback7.', points: 25, assertions: [{ kind: 'config', device: 'R2', path: 'enable.secret', contains: RECOVERED_SECRET_VALUE }, { kind: 'fact', device: 'R2', fact: 'device.configRegister', equals: 0x2102 }, { kind: 'config', device: 'R2', path: 'interface.Loopback7.description', contains: 'Keep this configuration' }] },
  ],
  solution: { SRV1: ['service tftp on'] },
};

export const CCNA3_FILES_LABS: readonly ScenarioInfo[] = Object.freeze([ccna3BackupAndUpgrade]);
