import type {Action, ProcessCtx, ProcessRequest} from '../contracts/process.js';
import {storageWriteProblem} from '../device/device.js';
import {ftpBytes, type FtpRecord} from '../core/ftp.js';

export const FTP_MAX_BYTES = 128 * 1024;
export const tcp = (req: Extract<ProcessRequest,{kind: `tcp.${string}`}>): Action => ({type: 'request', to: 'tcp', req});
export const sendLine = (socket: string, record: FtpRecord): Action =>
  tcp({kind: 'tcp.send', socket, data: ftpBytes(record)});
export const close = (socket: string, abort = false): Action =>
  abort ? tcp({kind: 'tcp.abort', socket}) : tcp({kind: 'tcp.close', socket});

/** The simulator's files: drive stores text. Preserve UTF-8 across TCP boundaries, including a leading BOM. */
export class FtpFile {
  private bytes = new Uint8Array(0);
  length = 0;

  append(chunk: Uint8Array): boolean {
    const end = this.length + chunk.length;
    if (end > FTP_MAX_BYTES) return false;
    if (end > this.bytes.length) {
      const expanded = new Uint8Array(Math.min(FTP_MAX_BYTES, Math.max(end, 1024, this.bytes.length * 2)));
      expanded.set(this.bytes);
      this.bytes = expanded;
    }
    this.bytes.set(chunk, this.length);
    this.length = end;
    return true;
  }

  text(): string | undefined {
    try {
      return new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(this.bytes.subarray(0, this.length));
    } catch { return undefined; }
  }

  commit(ctx: ProcessCtx, path: string): Action | undefined {
    const content = this.text();
    if (content === undefined || !ctx.hasFileStore?.('files') || storageWriteProblem(ctx.files('files').map(f => f.path), path, content)) return;
    return {type: 'storage', op: 'write', fs: 'files', path, file: {content}};
  }
}
