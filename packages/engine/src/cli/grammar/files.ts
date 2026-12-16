/** File transfer, image management and ROM monitor commands (P3c S29-S31). */
import type { ArgSpec, CommandSpec } from '../../contracts/cli.js';
import { choiceArg, debugSpecs, intArg, wordArg, NFOS_ONLY, HOST_ONLY, type GrammarDebugCategory } from './core-exec.js';
export const FILES_HANDLERS = Object.freeze({ filesCopy: 'files.copy', filesDir: 'files.dir', filesDelete: 'files.delete', filesSystems: 'files.systems', filesConfig: 'files.config', filesVerify: 'files.verify', filesRegister: 'files.register', filesBoot: 'files.boot', filesService: 'files.service', filesArchive: 'files.archive' });
const H = FILES_HANDLERS;
const BASE = { grammars: NFOS_ONLY, requiresAny: ['routing', 'managed-switch'], excludesAny: ['firewall', 'nat-gateway'], since: 'P3c', objectives: ['CCNA3.management.9'], privilege: 15 } as const;
const EXEC = { ...BASE, mode: 'priv-exec' } as const;
const GLOBAL = { ...BASE, mode: 'config', allowNo: true } as const;
const URL: ArgSpec = { type: 'url', help: 'tftp://host/file, tftp:, flash:name or nvram:startup-config', maxLength: 512 };
const REG = wordArg('Configuration register in hexadecimal (0x0000 to 0xffff)', { pattern: '0[xX][0-9a-fA-F]{1,4}' });
export const FILES_DEBUG_CATEGORIES: readonly GrammarDebugCategory[] = Object.freeze([{ category: 'tftp', help: 'Trace file transfer requests, blocks and retries', requiresAny: ['routing', 'managed-switch'], since: 'P3c' }]);
const ARCHIVE = { ...EXEC, handler: H.filesArchive, objectives: ['P5.ENCOR.archive.protect', 'P5.ENCOR.archive.compare', 'P5.ENCOR.archive.revert', 'P5.ENCOR.archive.repair', 'P5.ENCOR.archive.restart'] } as const;
const ARCHIVE_CONFIG = { ...ARCHIVE, allowNo: true, mode: 'config-archive' } as const;
const file = wordArg('Configuration name or full local file name', { maxLength: 270 });
const minutes = intArg('Simulated minutes until rollback', 1, 120);
const replaceForms = [['force'], [], ['time', '<minutes>'], ['force', 'time', '<minutes>'],
  ['revert', 'trigger', 'timer', '<minutes>'], ['force', 'revert', 'trigger', 'timer', '<minutes>']];
export const FILES_GRAMMAR: readonly CommandSpec[] = Object.freeze<CommandSpec[]>([
  { ...ARCHIVE, mode: 'config', allowNo: true, path: ['archive'], entersMode: 'config-archive',
    fixedArgs: { action: 'enter' }, help: 'Set configuration archive policy' },
  { ...ARCHIVE_CONFIG, path: ['path', '<prefix>'], args: { prefix: URL }, noArgsOptional: true,
    fixedArgs: { action: 'path' }, help: 'Use a flash: or usbflash0: filename prefix' },
  { ...ARCHIVE_CONFIG, path: ['maximum', '<limit>'], args: { limit: intArg('Versions to retain', 1, 14) }, noArgsOptional: true,
    fixedArgs: { action: 'maximum' }, help: 'Set the number of versions to retain' },
  { ...ARCHIVE_CONFIG, path: ['write-memory'], fixedArgs: { action: 'write-memory' }, help: 'Archive when saving the startup configuration' },
  { ...ARCHIVE, path: ['archive', 'config'], fixedArgs: { action: 'save' }, help: 'Save a new numbered copy of the running configuration' },
  { ...ARCHIVE, path: ['show', 'archive'], filterable: true, fixedArgs: { action: 'list' }, help: 'List configuration versions' },
  { ...ARCHIVE, path: ['show', 'archive', 'config', 'rollback', 'timer'], filterable: true,
    fixedArgs: { action: 'timer' }, help: 'Check the rollback deadline' },
  ...[0, 1, 2].map((count): CommandSpec => ({
    ...ARCHIVE, path: ['show', 'archive', 'config', 'differences', ...['<left>', '<right>'].slice(0, count)],
    args: { ...(count > 0 ? { left: file } : {}), ...(count > 1 ? { right: file } : {}) },
    fixedArgs: { action: 'compare' }, help: 'Compare two configurations, showing the changes from first to second', filterable: true,
  })),
  ...replaceForms.map((options): CommandSpec => ({
    ...ARCHIVE, path: ['configure', 'replace', '<target>', ...options], args: { target: file, ...(options.includes('<minutes>') ? { minutes } : {}) },
    interactive: !options.includes('force'), fixedArgs: { action: 'replace', ...(options.includes('force') ? { force: 'true' } : {}) },
    help: 'Validate and replace the entire running configuration',
  })),
  { ...ARCHIVE, path: ['configure', 'confirm'], fixedArgs: { action: 'confirm' }, help: 'Keep the replacement and cancel rollback' },
  { ...ARCHIVE, path: ['configure', 'revert', 'now'], fixedArgs: { action: 'revert' }, help: 'Restore the configuration before replacement' },
  { ...ARCHIVE, path: ['configure', 'revert', 'timer', '<minutes>'], args: { minutes },
    fixedArgs: { action: 'extend' }, help: 'Restart the rollback timer' },
  ...['running-config', 'startup-config'].map((source): CommandSpec => ({ ...EXEC, path: ['copy', source, '<destination>'], args: { destination: URL }, fixedArgs: { source }, help: 'Copy a configuration to a local file or TFTP server', handler: H.filesCopy, interactive: true })),
  ...['running-config', 'startup-config'].map((destination): CommandSpec => ({ ...EXEC, path: ['copy', '<source>', destination], args: { source: URL }, fixedArgs: { destination }, help: 'Read a local file or TFTP backup into this configuration', handler: H.filesCopy, interactive: true })),
  { ...EXEC, path: ['copy', 'startup-config', 'running-config'], fixedArgs: { source: 'startup-config', destination: 'running-config' }, help: 'Merge the saved configuration into the running configuration', handler: H.filesCopy, interactive: true },
  { ...EXEC, path: ['copy', '<source>', '<destination>'], args: { source: URL, destination: URL }, help: 'Copy a local file or retrieve a TFTP file', handler: H.filesCopy, interactive: true },
  { ...EXEC, path: ['dir', '<fs>'], args: { fs: choiceArg('File system', ['flash:', 'nvram:', 'usbflash0:'], true) }, help: 'List files and storage capacity', handler: H.filesDir, filterable: true },
  { ...EXEC, path: ['show', 'flash:'], fixedArgs: { fs: 'flash:' }, help: 'Flash files and capacity', handler: H.filesDir, filterable: true },
  { ...EXEC, path: ['show', 'file', 'systems'], help: 'Available file systems and free capacity', handler: H.filesSystems, filterable: true },
  { ...EXEC, path: ['delete', '<file>'], args: { file: URL }, help: 'Delete a stored flash or USB file', handler: H.filesDelete },
  { ...EXEC, path: ['verify', '/md5', '<file>'], args: { file: URL }, help: 'Compute the MD5 digest of stored file bytes', handler: H.filesVerify },
  { ...GLOBAL, path: ['tftp-server', '<file>'], args: { file: URL }, requiresAnyProcess: ['tftp'], help: 'Serve one flash file over TFTP', handler: H.filesConfig, fixedArgs: { setting: 'tftp-server' } },
  { ...GLOBAL, path: ['boot', 'system', '<file>'], args: { file: URL }, noArgsOptional: true, help: 'Select an image for the next boot', handler: H.filesConfig, fixedArgs: { setting: 'boot' } },
  { ...GLOBAL, allowNo: false, path: ['config-register', '<value>'], args: { value: REG }, help: 'Write the persistent register for the next boot', handler: H.filesRegister, objectives: ['CCNA3.management.10'] },
  { ...BASE, mode: 'rommon', path: ['confreg', '<value>'], args: { value: REG }, help: 'Set the next boot register', handler: H.filesRegister, objectives: ['CCNA3.management.10'] },
  ...['boot', 'reset'].map((verb): CommandSpec => ({ ...BASE, mode: 'rommon', path: [verb], help: 'Restart using the selected configuration register', handler: H.filesBoot, objectives: ['CCNA3.management.10'] })),
  { ...BASE, mode: 'rommon', path: ['dir', 'flash:'], fixedArgs: { fs: 'flash:' }, help: 'List the available flash images and files', handler: H.filesDir },
  ...(['tftp', 'snmptrap'] as const).map((service): CommandSpec => ({ mode: 'user-exec', privilege: 15, grammars: HOST_ONLY, requiresAnyProcess: [service === 'tftp' ? 'tftp' : 'snmp-manager'], since: 'P3c', objectives: ['CCNA3.management.9'], path: ['service', service, '<state>'], args: { state: choiceArg('Service state', ['on', 'off']) }, fixedArgs: { service }, help: `Switch the ${service} service on or off`, handler: H.filesService })),
  ...debugSpecs(FILES_DEBUG_CATEGORIES, { tftp: ['CCNA3.management.9'] }).map((s) => ({ ...s, requiresAnyProcess: ['tftp'] as const })),
]);
export const FILES_LITERAL_HELP: Readonly<Record<string, string>> = Object.freeze({ 'tftp-server': 'Serve flash files', '/md5': 'MD5 digest of the stored bytes' });
