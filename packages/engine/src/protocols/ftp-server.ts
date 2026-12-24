import type {Action, Process, ProcessCtx} from '../contracts/process.js';
import type {ConfigNode} from '../contracts/config.js';
import {SEC} from '../contracts/time.js';
import {configTextLinesOf} from '../cli/config-text.js';
import {FTP_CONTROL_LIMIT, FTP_CONTROL_PORT, FTP_PASSIVE_COUNT, FTP_PASSIVE_FIRST} from '../core/ftp.js';
import {FtpServerSession, ftpName, type FtpAccount, type FtpTransfer} from './ftp-session.js';
import {close, FtpFile, FTP_MAX_BYTES, sendLine, tcp} from './ftp-data.js';

const NAME = 'ftp-server';
const CONTROL = 'ftp-server#21';
const encoder = new TextEncoder();
const reply = (socket: string, code: number, message: string) => sendLine(socket, {code, message});

export function ftpServerConfig(root: ConfigNode) {
  const users = new Map<string, FtpAccount>();
  let enabled = false;
  for (const line of configTextLinesOf(root)) {
    const [service, user, password, access] = line.tokens;
    if (line.context.length) continue;
    if (service === 'service' && user === 'ftp') enabled = !line.negate && password === 'on';
    if (service === 'ftp-user' && user) {
      if (line.negate) users.delete(user);
      else if (password && (access === 'read' || access === 'write')) {
        users.set(user, {user, password, writable: access === 'write'});
      }
    }
  }
  return {enabled, accounts: [...users.values()]};
}

interface Connection {
  id: string;
  session: FtpServerSession;
  listener?: string;
  port?: number;
  data?: string;
  transfer?: FtpTransfer;
  incoming?: FtpFile;
  size?: number;
}

/** IPv4 passive FTP on top of the same TCP stack as the simulated web server.
 * One passive port per control socket, restricted to that peer. No active-mode connections.
 */
export function createFtpServer(): Process {
  let listening = false;
  let accounts: FtpAccount[] = [];
  const sessions = new Map<string, Connection>();
  let next = 0, attempts = 0, accepted = 0, refused = 0, downloads = 0, uploads = 0, listings = 0, failures = 0;
  const history: {peer: string; user?: string; op: string; path: string; bytes: number; code: number}[] = [];

  function release(c: Connection, abort = true): Action[] {
    const out: Action[] = [];
    if (c.listener) out.push(close(c.listener));
    if (c.data) out.push(close(c.data, abort));
    delete c.data;
    delete c.listener;
    delete c.port;
    delete c.transfer;
    delete c.incoming;
    delete c.size;
    c.session.release();
    return out;
  }

  function remove(c: Connection): Action[] {
    sessions.delete(c.id);
    return [...release(c), {type: 'cancelTimer', key: c.id}];
  }

  function sync(ctx: ProcessCtx): Action[] {
    const cfg = ftpServerConfig(ctx.config.root);
    const out: Action[] = [];
    // A revoked account cannot continue a pending transfer.
    for (const c of sessions.values()) {
      out.push(...remove(c), reply(c.id, 421, 'Service settings changed.'), close(c.id));
    }
    accounts = cfg.accounts;
    const enabled = cfg.enabled && !!ctx.hasFileStore?.('files');
    if (enabled && !listening) out.push(tcp({kind: 'tcp.listen', owner: NAME, socket: CONTROL, family: 4, localPort: FTP_CONTROL_PORT}));
    if (!enabled && listening) out.push(close(CONTROL));
    listening = enabled;
    return out;
  }

  function finish(c: Connection, code: number, message: string): Action[] {
    if (c.transfer) {
      history.push({peer: c.session.peer, ...(c.session.user && {user: c.session.user}), ...c.transfer,
        bytes: c.incoming?.length ?? c.size ?? 0, code});
      if (history.length > 64) history.shift();
    }
    if (code !== 226) failures++;
    else if (c.transfer?.op === 'put') uploads++;
    else if (c.transfer?.op === 'get') downloads++;
    else listings++;
    return [reply(c.id, code, message), ...release(c, code !== 226)];
  }

  function begin(ctx: ProcessCtx, c: Connection, transfer: FtpTransfer): Action[] {
    c.transfer = transfer;
    const out = [reply(c.id, 125, 'Data connection open.')];
    if (transfer.op === 'put') {
      c.incoming = new FtpFile();
      return out;
    }
    const content = transfer.op === 'list'
      ? ctx.files('files').filter(f => ftpName(f.path)).map(f => f.path + '\r\n').sort().join('')
      : ctx.readFile('files', transfer.path)?.content;
    if (content === undefined) return finish(c, 550, 'File unavailable.');
    const data = encoder.encode(content);
    if (data.length > FTP_MAX_BYTES) return finish(c, 552, 'File exceeds the transfer limit.');
    c.size = data.length;
    if (data.length) out.push(tcp({kind: 'tcp.send', socket: c.data!, data}));
    // FIN follows all buffered bytes. Wait for the peer's close before reporting success.
    out.push(close(c.data!));
    return out;
  }

  function passive(c: Connection): Action[] {
    const busy = new Set([...sessions.values()].map(s => s.port));
    for (let i = 0; i < FTP_PASSIVE_COUNT; i++) {
      const port = FTP_PASSIVE_FIRST + next++ % FTP_PASSIVE_COUNT;
      if (busy.has(port)) continue;
      c.port = port;
      c.listener = NAME + '#passive-' + next;
      return [tcp({kind: 'tcp.listen', owner: NAME, socket: c.listener, family: 4, localAddr: c.session.local, localPort: port})];
    }
    return finish(c, 425, 'No free passive port.');
  }

  function control(ctx: ProcessCtx, c: Connection, data: Uint8Array): Action[] {
    const {records, invalid} = c.session.lines.read(data);
    const out: Action[] = [];
    for (const record of records) {
      if (!('command' in record)) return [...out, ...remove(c), reply(c.id, 500, 'Expected a command.'), close(c.id)];
      if (record.command === 'PASV' && c.session.phase !== 'transferring') out.push(...release(c));
      const step = c.session.command(record, accounts);
      if (step.action === 'listen') out.push(...passive(c));
      else if (step.action === 'transfer') out.push(...begin(ctx, c, step.transfer));
      else {
        if (record.command === 'PASS') {
          if (step.reply.code === 230) accepted++;
          else refused++;
        }
        if (step.action === 'close') return [...out, ...remove(c), sendLine(c.id, step.reply), close(c.id)];
        out.push(sendLine(c.id, step.reply));
        if (step.action === 'reset') out.push(...release(c));
      }
    }
    if (invalid) return [...out, ...remove(c), reply(c.id, 500, 'Invalid control line.'), close(c.id)];
    return out;
  }

  return {
    name: NAME,
    init: sync,
    onConfig(ctx, delta) {
      const i = delta.line[0] === 'no' ? 1 : 0;
      return delta.line[i] === 'ftp-user' || (delta.line[i] === 'service' && delta.line[i + 1] === 'ftp') ? sync(ctx) : [];
    },
    onPdu: () => [],
    onTimer(_ctx, key) {
      const c = sessions.get(key);
      return c ? [...remove(c), reply(c.id, 421, 'Session time limit.'), close(c.id)] : [];
    },
    onEvent(ctx, ev) {
      if (ev.kind === 'sock.accepted') {
        if (ev.listener === CONTROL) {
          attempts++;
          if (!listening || sessions.size >= FTP_CONTROL_LIMIT) return [reply(ev.socket, 421, 'Service busy.'), close(ev.socket)];
          sessions.set(ev.socket, {id: ev.socket, session: new FtpServerSession(ev.remoteAddr, ev.localAddr)});
          return [{type: 'timer', key: ev.socket, delay: 120 * SEC}, reply(ev.socket, 220, 'NetForge file service ready.')];
        }
        const c = [...sessions.values()].find(s => s.listener === ev.listener);
        if (!c?.session.accept(ev.remoteAddr)) return [close(ev.socket, true)];
        c.data = ev.socket;
        delete c.listener;
        return [close(ev.listener)];
      }
      if (!('socket' in ev) || typeof ev.socket !== 'string') return [];
      if (ev.socket === CONTROL) {
        if (ev.kind === 'sock.error') listening = false;
        return [];
      }
      const c = sessions.get(ev.socket);
      if (c) {
        if (ev.kind === 'sock.data') return control(ctx, c, ev.data);
        if (ev.kind === 'sock.peerClosed') return [...remove(c), close(c.id)];
        if (ev.kind === 'sock.error' || ev.kind === 'sock.closed') return remove(c);
        return [];
      }
      const owner = [...sessions.values()].find(s => s.listener === ev.socket || s.data === ev.socket);
      if (!owner) return [];
      if (ev.kind === 'sock.opened') return [sendLine(owner.id, owner.session.listening(ev.localPort))];
      if (ev.kind === 'sock.error') return finish(owner, owner.transfer ? 426 : 425, 'Data connection failed.');
      if (ev.kind === 'sock.data') {
        if (!owner.incoming) return finish(owner, 426, 'Unexpected data.');
        if (!owner.incoming.append(ev.data)) return finish(owner, 552, 'File exceeds the transfer limit.');
      }
      if (ev.kind === 'sock.peerClosed') {
        if (!owner.transfer) return finish(owner, 425, 'Data connection closed.');
        if (owner.incoming) {
          const write = owner.incoming.commit(ctx, owner.transfer.path);
          if (!write) return finish(owner, 552, 'The server could not store this file.');
          return [write, ...finish(owner, 226, 'File stored.')];
        }
        return finish(owner, 226, 'Transfer complete.');
      }
      // Downloads send the first FIN. TCP reports their success on entry to TIME_WAIT.
      if (ev.kind === 'sock.closed' && owner.data === ev.socket) {
        return owner.transfer && owner.size !== undefined
          ? finish(owner, 226, 'Transfer complete.') : finish(owner, 426, 'Data connection lost.');
      }
      return [];
    },
    stateSnapshot() {
      return {process: NAME, state: {
        listening, attempts, accepted, refused, downloads, uploads, listings, failures,
        accounts: accounts.map(({user, writable}) => ({user, writable})),
        sessions: [...sessions.values()].map(c => ({peer: c.session.peer, user: c.session.user, phase: c.session.phase, port: c.port})),
        history: history.map(h => ({...h})),
      }};
    },
    debugEvents: () => [],
  };
}
