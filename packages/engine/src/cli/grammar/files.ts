/** File transfer, image management and ROM monitor commands (P3c S29-S31). */
import type { ArgSpec, CommandSpec } from '../../contracts/cli.js';
import { choiceArg, debugSpecs, wordArg, NFOS_ONLY, HOST_ONLY, type GrammarDebugCategory } from './core-exec.js';
export const FILES_HANDLERS = Object.freeze({ filesCopy: 'files.copy', filesDir: 'files.dir', filesDelete: 'files.delete', filesSystems: 'files.systems', filesConfig: 'files.config', filesVerify: 'files.verify', filesRegister: 'files.register', filesBoot: 'files.boot', filesService: 'files.service' });
const H = FILES_HANDLERS;
const BASE = { grammars: NFOS_ONLY, requiresAny: ['routing', 'managed-switch'], excludesAny: ['firewall', 'nat-gateway'], since: 'P3c', objectives: ['CCNA3.management.9'], privilege: 15 } as const;
const EXEC = { ...BASE, mode: 'priv-exec' } as const;
const GLOBAL = { ...BASE, mode: 'config', allowNo: true } as const;
const URL: ArgSpec = { type: 'url', help: 'tftp://host/file, tftp:, flash:name or nvram:startup-config', maxLength: 512 };
const REG = wordArg('Configuration register in hexadecimal (0x0000 to 0xffff)', { pattern: '0[xX][0-9a-fA-F]{1,4}' });
export const FILES_DEBUG_CATEGORIES: readonly GrammarDebugCategory[] = Object.freeze([{ category: 'tftp', help: 'Trace file transfer requests, blocks and retries', requiresAny: ['routing', 'managed-switch'], since: 'P3c' }]);
export const FILES_GRAMMAR: readonly CommandSpec[] = Object.freeze<CommandSpec[]>([
  ...['running-config', 'startup-config'].map((source): CommandSpec => ({ ...EXEC, path: ['copy', source, '<destination>'], args: { destination: URL }, fixedArgs: { source }, help: 'Copy a configuration to a local file or TFTP server', handler: H.filesCopy, interactive: true })),
  ...['running-config', 'startup-config'].map((destination): CommandSpec => ({ ...EXEC, path: ['copy', '<source>', destination], args: { source: URL }, fixedArgs: { destination }, help: 'Read a local file or TFTP backup into this configuration', handler: H.filesCopy, interactive: true })),
  { ...EXEC, path: ['copy', 'startup-config', 'running-config'], fixedArgs: { source: 'startup-config', destination: 'running-config' }, help: 'Merge the saved configuration into the running configuration', handler: H.filesCopy, interactive: true },
  { ...EXEC, path: ['copy', '<source>', '<destination>'], args: { source: URL, destination: URL }, help: 'Copy a local file or retrieve a TFTP file', handler: H.filesCopy, interactive: true },
  { ...EXEC, path: ['dir', '<fs>'], args: { fs: choiceArg('File system', ['flash:', 'nvram:'], true) }, help: 'List files and storage capacity', handler: H.filesDir, filterable: true },
  { ...EXEC, path: ['show', 'flash:'], fixedArgs: { fs: 'flash:' }, help: 'Flash files and capacity', handler: H.filesDir, filterable: true },
  { ...EXEC, path: ['show', 'file', 'systems'], help: 'Available file systems and free capacity', handler: H.filesSystems, filterable: true },
  { ...EXEC, path: ['delete', '<file>'], args: { file: URL }, help: 'Delete a stored flash file', handler: H.filesDelete },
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
