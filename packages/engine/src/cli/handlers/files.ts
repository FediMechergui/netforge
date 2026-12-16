/** Files and recovery operate on the device store and the simulated TFTP daemon. */
import type { CommandCtx, CommandHandler, CommandOutcome } from '../../contracts/cli.js';
import { usbWriteProblem, type FileSystemId } from '../../contracts/storage.js';
import { CLI_MESSAGES } from '../../contracts/cli.js';
import { md5Hex } from '../../core/md5.js';
import { flashWriteProblem, isStoredFileName, storageWriteProblem } from '../../device/device.js';
import { configTextLinesOf } from '../config-text.js';
import { imageHeaderNominalBytes, MAX_TOPOLOGY_FILES_PER_DEVICE } from '../../io/schema.js';
import { normalizeUrl } from '../parser.js';
import { FILES_HANDLERS as H } from '../grammar/files.js';
import { outcomeOf } from './common.js';
import { archiveCommands } from './recovery.js';

type Local = { fs: FileSystemId; path: string } | { config: 'running' | 'startup' };
type Remote = { server?: string; path?: string };
const missing = (file: string): CommandOutcome => ({ error: CLI_MESSAGES.fileNotFound.replace('{file}', file) });
function localOf(text: string): Local | undefined {
  if (text === 'running-config' || text === 'startup-config') return { config: text === 'running-config' ? 'running' : 'startup' };
  const m = /^(flash|usbflash0|nvram):([^/\\:\s]*)$/.exec(text);
  if (m === null) return undefined;
  return { fs: m[1] as FileSystemId, path: m[2]! };
}
function remoteOf(text: string): Remote | undefined {
  if (text === 'tftp:') return {};
  const m = /^tftp:\/\/([^/:?#]+)(?::69)?\/([^/?#]*)$/.exec(text);
  return m === null ? undefined : { server: m[1]!, ...(m[2] === '' ? {} : { path: m[2]! }) };
}
function readLocal(ctx: CommandCtx, loc: Local): string | undefined {
  return 'config' in loc ? (loc.config === 'running' ? ctx.running : ctx.startup)?.render() : ctx.readFile?.(loc.fs, loc.path)?.content;
}
function ask(prompt: string, next: (ctx: CommandCtx, answer: string) => CommandOutcome): CommandOutcome {
  return { ask: { request: { kind: 'text', prompt }, resume: (ctx, answer) => next(ctx, answer.trim()) } };
}
const validName = (s: string) => s.length <= 255 && isStoredFileName(s) && !/[\s:]/.test(s);
function transfer(ctx: CommandCtx, op: 'get' | 'put', remote: Remote, local: Local): CommandOutcome {
  if (!ctx.model.processes.includes('tftp')) return { error: '% TFTP is not available on this device.' };
  if (remote.server === undefined) return ask('Address or name of remote host []? ', (next, answer) => {
    const url = normalizeUrl(`tftp://${answer}/`);
    const parsed = url === null ? undefined : remoteOf(url);
    return parsed?.server === undefined ? { error: '% Supply a valid remote host name or IPv4 address.' } : transfer(next, op, { ...remote, server: parsed.server }, local);
  });
  const fallback = 'config' in local ? `${ctx.hostname.toLowerCase()}-confg` : local.path;
  if (remote.path === undefined) return ask(`${op === 'put' ? 'Destination' : 'Source'} filename [${fallback}]? `, (next, answer) => transfer(next, op, { ...remote, path: answer || fallback }, local));
  if (!validName(remote.path)) return { error: '% Supply a flat remote file name (1 to 255 characters).' };
  if ('fs' in local && local.path === '') return ask(`Destination filename [${remote.path}]? `, (next, answer) => transfer(next, op, remote, { ...local, path: answer || remote.path! }));
  if ('fs' in local && !validName(local.path)) return { error: '% Supply a flat destination file name.' };
  const token = `tftp:${ctx.session.id}@${ctx.now}`;
  ctx.block({ process: 'tftp', abort: { kind: 'job.abort', session: ctx.session.id }, label: 'copy' });
  ctx.request('tftp', { kind: 'tftp.transfer', owner: 'cli', session: ctx.session.id, token, op, server: remote.server, remote: remote.path, local });
  return {};
}
function writeLocal(ctx: CommandCtx, destination: Local, content: string): CommandOutcome {
  if ('config' in destination && destination.config === 'running') {
    const result = ctx.mergeConfig?.(content);
    if (result === undefined) return { error: '% Configuration import is not available in this session.' };
    const errors = result.lines.filter((l) => !l.ok).map((l) => l.error?.message ?? l.output);
    return errors.length === 0 ? { output: 'Configuration merged.' } : { error: `% Configuration merge rejected ${errors.length} line(s):\n${errors.join('\n')}` };
  }
  const loc = 'config' in destination ? { fs: 'nvram' as const, path: 'startup-config' } : destination;
  if (loc.path === '') return ask('Destination filename []? ', (next, answer) => validName(answer) ? writeLocal(next, { ...loc, path: answer }, content) : { error: '% Supply a file name.' });
  if (!validName(loc.path)) return { error: '% Supply a flat file name.' };
  if (ctx.dir?.(loc.fs) === undefined) return { error: `% This device has no ${loc.fs}: file system.` };
  if (loc.fs === 'nvram' && loc.path !== 'startup-config') return { error: '% NVRAM holds only startup-config.' };
  const size = new TextEncoder().encode(content).length;
  if (loc.fs !== 'nvram') {
    const problem = storageWriteProblem((ctx.files?.(loc.fs) ?? []).map((f) => f.path), loc.path, content);
    if (problem !== undefined) return { error: `% ${problem}.` };
  }
  if (loc.fs === 'flash' || loc.fs === 'usbflash0') {
    const count = (ctx.files?.('flash').length ?? 0) + (ctx.files?.('usbflash0').length ?? 0);
    if (count >= MAX_TOPOLOGY_FILES_PER_DEVICE && !ctx.readFile?.(loc.fs, loc.path)) return { error: '% Device file limit reached.' };
  }
  if (loc.fs === 'usbflash0') {
    const problem = usbWriteProblem(ctx.files?.(loc.fs) ?? [], loc.path, imageHeaderNominalBytes(content) ?? size);
    if (problem) return { error: '% ' + problem };
  }
  if (loc.fs === 'flash' && ctx.model.storage !== undefined) {
    const problem = flashWriteProblem(ctx.model.storage, ctx.files?.('flash') ?? [], loc.path, imageHeaderNominalBytes(content) ?? size);
    if (problem !== undefined) return { error: `% ${problem}.` };
  }
  if (loc.fs === 'nvram' && ctx.model.storage !== undefined && size > ctx.model.storage.nvramBytes) return { error: '% The configuration exceeds NVRAM capacity.' };
  ctx.act([{ type: 'storage', op: 'write', fs: loc.fs, path: loc.path, file: { content } }]);
  return { output: `Copied ${size} bytes to ${loc.fs}:${loc.path}.` };
}
const copy: CommandHandler = (ctx, args) => {
  const source = args['source']!, destination = args['destination']!;
  const sr = remoteOf(source), dr = remoteOf(destination), sl = localOf(source), dl = localOf(destination);
  if (sr !== undefined && dl !== undefined) return transfer(ctx, 'get', sr, dl);
  if (dr !== undefined && sl !== undefined) return transfer(ctx, 'put', dr, sl);
  if (sl === undefined || dl === undefined) return { error: '% Copy requires a local configuration or file at one or both ends.' };
  const content = readLocal(ctx, sl);
  return content === undefined ? missing(source) : writeLocal(ctx, dl, content);
};
const dir: CommandHandler = (ctx, args) => {
  const fs = (args['fs'] ?? 'flash:').replace(/:$/, '') as FileSystemId;
  const listing = ctx.dir?.(fs);
  if (listing === undefined) return { error: `% This device has no ${fs}: file system.` };
  return { output: [`Directory of ${fs}:`, 'Bytes  Name', ...[...listing.virtual, ...listing.files].map((f) => `${f.nominalBytes ?? f.size}  ${f.path}`), `${listing.used} bytes used${listing.capacity === undefined ? '' : `, ${listing.free} free (${listing.capacity} total)`}`].join('\n') };
};
const systems: CommandHandler = (ctx) => ({ output: ['File system  Capacity  Used  Free', ...(['flash', 'nvram', 'usbflash0', 'files'] as const).flatMap((fs) => {
  const d = ctx.dir?.(fs); return d === undefined ? [] : [`${fs}:  ${d.capacity ?? 'unbounded'}  ${d.used}  ${d.free ?? 'unbounded'}`];
})].join('\n') });
const remove: CommandHandler = (ctx, args) => {
  const loc = localOf(args['file']!);
  if (loc === undefined || !('fs' in loc) || (loc.fs !== 'flash' && loc.fs !== 'usbflash0') || !validName(loc.path)) return { error: '% Delete requires flash:<file> or usbflash0:<file>.' };
  if (loc.fs === 'flash' && (ctx.model.storage?.image.file === loc.path || ctx.runningImage?.()?.file === loc.path)) return { error: '% The running image cannot be deleted.' };
  if (ctx.readFile?.(loc.fs, loc.path) === undefined) return missing(args['file']!);
  ctx.act([{ type: 'storage', op: 'delete', fs: loc.fs, path: loc.path }]);
  return { output: `Deleted ${loc.fs}:${loc.path}.` };
};
const verify: CommandHandler = (ctx, args) => {
  const loc = localOf(args['file']!);
  if (loc === undefined || !('fs' in loc) || (loc.fs !== 'flash' && loc.fs !== 'usbflash0')) return { error: '% Verify requires a flash or USB file.' };
  const content = readLocal(ctx, loc);
  return content === undefined ? missing(args['file']!) : { output: `MD5 (${args['file']}) = ${md5Hex(content)}` };
};
const configure: CommandHandler = (ctx, args, negate) => {
  const boot = args['setting'] === 'boot', head = boot ? ['boot', 'system'] : ['tftp-server'];
  if (negate && args['file'] === undefined) {
    for (const line of configTextLinesOf(ctx.running.root).filter((l) => l.context.length === 0 && head.every((w, i) => l.tokens[i] === w))) {
      const error = ctx.config([...line.tokens], true, []); if (error !== undefined) return { error };
    }
    return {};
  }
  const loc = localOf(args['file'] ?? '');
  if (loc === undefined || !('fs' in loc) || loc.fs !== 'flash' || !validName(loc.path)) return { error: '% Supply flash:<file>.' };
  if (!negate && !boot && ctx.readFile?.('flash', loc.path) === undefined) return missing(args['file']!);
  return outcomeOf(ctx.config([...head, `flash:${loc.path}`], negate, []));
};
const register: CommandHandler = (ctx, args) => ctx.setConfigRegister?.(Number(args['value'])) ? { output: `Configuration register will be 0x${Number(args['value']).toString(16)} at the next boot.` } : { error: '% This device cannot store that configuration register.' };
const boot: CommandHandler = (ctx) => ctx.rommonBoot?.() ? { output: 'Booting the selected image.' } : { error: '% This device is not halted in ROM monitor.' };
const service: CommandHandler = (ctx, args) => outcomeOf(ctx.config(['service', args['service']!, args['state']!], false, []));
export const filesHandlers: Readonly<Record<string, CommandHandler>> = { [H.filesArchive]: archiveCommands, [H.filesCopy]: copy, [H.filesDir]: dir, [H.filesDelete]: remove, [H.filesSystems]: systems, [H.filesConfig]: configure, [H.filesVerify]: verify, [H.filesRegister]: register, [H.filesBoot]: boot, [H.filesService]: service };
