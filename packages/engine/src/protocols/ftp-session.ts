import { FtpLines, passivePort, passiveReply, type FtpRecord } from '../core/ftp.js';
import { isStoredFileName } from '../device/device.js';
import { MAX_TOPOLOGY_FILE_NAME_CHARS } from '../io/schema.js';

export type FtpCommand = Extract<FtpRecord, {command: string}>;
export type FtpReply = Extract<FtpRecord, {code: number}>;
export type FtpOperation = 'list' | 'get' | 'put';
export interface FtpAccount { user: string; password: string; writable: boolean }
export interface FtpTransfer { op: FtpOperation; path: string }
export type ServerStep =
  | {action: 'reply' | 'close' | 'reset'; reply: FtpReply}
  | {action: 'listen'}
  | {action: 'transfer'; transfer: FtpTransfer};

export function ftpName(path: string): boolean {
  return path.length <= MAX_TOPOLOGY_FILE_NAME_CHARS && !/[^ -~]/.test(path) && isStoredFileName(path);
}

const reply = (code: number, message: string, action: 'reply' | 'close' | 'reset' = 'reply'): ServerStep =>
  ({action, reply: {code, message}});

/** One simulated control connection. Each data transfer consumes a fresh passive listener.
 * Listener and child socket lifetime is owned by the TCP adapter. A session never stores a password.
 */
export class FtpServerSession {
  readonly lines = new FtpLines();
  private pendingUser?: string;
  private failures = 0;
  user: string | undefined;
  private writable = false;
  private state: 'idle' | 'opening' | 'listening' | 'connected' | 'transferring' | 'closed' = 'idle';

  constructor(readonly peer: string, readonly local: string) {}

  get phase(): string { return this.state; }

  command({command, argument}: FtpCommand, accounts: readonly FtpAccount[]): ServerStep {
    if (this.state === 'closed') return reply(421, 'Connection closed.', 'close');
    if (command === 'QUIT') {
      this.state = 'closed';
      return reply(221, 'Session ended.', 'close');
    }
    if (command === 'NOOP') return reply(200, 'OK.');
    if (command === 'ABOR') {
      this.state = 'idle';
      return reply(226, 'Data connection released.', 'reset');
    }
    if (this.state === 'transferring') return reply(503, 'Transfer in progress.');
    if (command === 'USER') {
      this.user = undefined;
      this.writable = false;
      this.state = 'idle';
      this.pendingUser = argument;
      return argument ? reply(331, 'Password required.', 'reset') : reply(501, 'User required.', 'reset');
    }
    if (command === 'PASS') {
      if (!this.pendingUser) return reply(503, 'Send USER first.');
      const account = accounts.find(a => a.user === this.pendingUser && a.password === argument);
      delete this.pendingUser;
      if (!account) {
        if (++this.failures >= 3) {
          this.state = 'closed';
          return reply(421, 'Login limit reached.', 'close');
        }
        return reply(530, 'Login refused.');
      }
      this.user = account.user;
      this.writable = account.writable;
      return reply(230, 'Login accepted.');
    }
    if (!this.user) return reply(530, 'Sign in first.');
    if (command === 'PWD') return reply(257, '"/"');
    if (command === 'TYPE') return argument.toUpperCase() === 'I'
      ? reply(200, 'Image type selected.') : reply(504, 'Use TYPE I for binary transfers.');
    if (command === 'PASV') {
      this.state = 'opening';
      return {action: 'listen'};
    }
    if (command !== 'RETR' && command !== 'STOR' && command !== 'LIST') return reply(502, 'Command unsupported.');
    if (this.state !== 'connected') return reply(425, 'Open a passive data connection first.');
    const op = command === 'RETR' ? 'get' : command === 'STOR' ? 'put' : 'list';
    if ((op === 'list' ? !!argument : !ftpName(argument)) || (op === 'put' && !this.writable)) {
      this.state = 'idle';
      return reply(550, 'File unavailable or access refused.', 'reset');
    }
    this.state = 'transferring';
    return {action: 'transfer', transfer: {op, path: argument}};
  }

  listening(port: number): FtpRecord {
    if (this.state !== 'opening') throw new Error('No pending PASV request.');
    this.state = 'listening';
    return passiveReply(this.local, port);
  }

  accept(address: string): boolean {
    if (address !== this.peer || this.state !== 'listening') return false;
    this.state = 'connected';
    return true;
  }

  release(): void { if (this.state !== 'closed') this.state = 'idle'; }
}

export type ClientStep =
  | {action: 'send'; record: FtpCommand}
  | {action: 'connect'; port: number}
  | {action: 'upload' | 'receive' | 'wait' | 'complete'}
  | {action: 'fail'; code?: number; message: string};

const send = (command: string, argument = ''): ClientStep => ({action: 'send', record: {command, argument}});

/** Advance only on the expected reply. Either channel may deliver its final event first. */
export class FtpClientSession {
  readonly lines = new FtpLines();
  private ended = false;
  private confirmed = false;
  private state: 'greeting' | 'user' | 'password' | 'type' | 'passive' | 'connecting' | 'transfer' | 'data' | 'done' | 'failed' = 'greeting';

  constructor(readonly server: string, readonly transfer: FtpTransfer) {}

  get phase(): string { return this.state; }

  private fail(message: string, code?: number): ClientStep {
    this.state = 'failed';
    return {action: 'fail', message, ...(code !== undefined && {code})};
  }

  reply({code, message}: FtpReply, user: string, password: string): ClientStep {
    if (code >= 400) return this.fail(message, code);
    if (this.state === 'greeting' && code === 220) {
      this.state = 'user';
      return send('USER', user);
    }
    if (this.state === 'user' && code === 331) {
      this.state = 'password';
      return send('PASS', password);
    }
    if (this.state === 'password' && code === 230) {
      this.state = 'type';
      return send('TYPE', 'I');
    }
    if (this.state === 'type' && code === 200) {
      this.state = 'passive';
      return send('PASV');
    }
    if (this.state === 'passive' && code === 227) {
      const port = passivePort(message, this.server);
      if (port === undefined) return this.fail('Unexpected passive data endpoint.');
      this.state = 'connecting';
      return {action: 'connect', port};
    }
    if (this.state === 'transfer' && (code === 125 || code === 150)) {
      this.state = 'data';
      return {action: this.transfer.op === 'put' ? 'upload' : 'receive'};
    }
    if (this.state === 'data' && code === 226) {
      this.confirmed = true;
      return this.finish();
    }
    return this.fail('Unexpected FTP reply.', code);
  }

  connected(): ClientStep {
    if (this.state !== 'connecting') return this.fail('Unexpected FTP data connection.');
    this.state = 'transfer';
    const {op, path} = this.transfer;
    return send(op === 'get' ? 'RETR' : op === 'put' ? 'STOR' : 'LIST', path);
  }

  endData(): ClientStep {
    if (this.state !== 'data' && (this.state !== 'transfer' || this.transfer.op === 'put')) {
      return this.fail('The data connection ended early.');
    }
    this.ended = true;
    return this.finish();
  }

  private finish(): ClientStep {
    if (!this.ended || !this.confirmed) return {action: 'wait'};
    this.state = 'done';
    return {action: 'complete'};
  }
}
