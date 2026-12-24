import type {Action, Process, ProcessCtx, ProcessRequest} from '../contracts/process.js';
import {isIpv4, isIpv4Broadcast, isIpv4Multicast} from '../contracts/addr.js';
import {SEC} from '../contracts/time.js';
import {FTP_CONTROL_PORT} from '../core/ftp.js';
import {FtpClientSession, ftpName, type ClientStep} from './ftp-session.js';
import {close, FtpFile, FTP_MAX_BYTES, sendLine, tcp} from './ftp-data.js';

type Request = Extract<ProcessRequest, {kind: 'ftp.transfer'}>;
const NAME = 'ftp-client';
const LIMIT = 4;
const utf8 = new TextEncoder();

export function ftpRequestProblem(req: Omit<Request, 'kind' | 'token'>): string | undefined {
  if (typeof req.server !== 'string' || !isIpv4(req.server) || isIpv4Broadcast(req.server) || isIpv4Multicast(req.server)
    || req.server === '0.0.0.0') return 'Supply the simulated server IPv4 address.';
  if (typeof req.user !== 'string' || !/^[a-zA-Z0-9_.-]{1,48}$/.test(req.user)
    || typeof req.password !== 'string' || !/^[!-~]{1,64}$/.test(req.password)) return 'Use a training account and a temporary password.';
  if (typeof req.remote !== 'string' || typeof req.local !== 'string' ||
    (req.op === 'list' ? req.remote || req.local : !['get','put'].includes(req.op) || !ftpName(req.remote) || !ftpName(req.local))) {
    return 'Use a single file name on each simulated device.';
  }
  return undefined;
}

interface Job {
  control: string;
  data?: string;
  req: Request;
  session: FtpClientSession;
  incoming: FtpFile;
  outgoing?: Uint8Array;
  replies: number[];
}

interface Result {
  token: string; server: string; op: string; path: string; phase: string; bytes: number;
  replies: number[]; message: string; listing?: string[];
}

/** One bounded client job per request. A file is published only after data EOF and the control success reply. */
export function createFtpClient(): Process {
  let sequence = 0;
  const jobs = new Map<string, Job>();
  const history = new Map<string, Result>();

  function summary(job: Job, phase: string, message: string): Result {
    const {req, replies, incoming, outgoing} = job;
    return {token: req.token, server: req.server, op: req.op, path: req.remote, phase, message,
      bytes: outgoing ? (replies.includes(125) || replies.includes(150) ? outgoing.length : 0) : incoming.length,
      replies: [...replies]};
  }

  function finish(ctx: ProcessCtx, job: Job, problem?: string): Action[] {
    const {req, incoming, control, data} = job;
    const out: Action[] = [];
    let listing: string[] | undefined;
    if (!problem && req.op === 'get') {
      const write = incoming.commit(ctx, req.local);
      if (!write) problem = 'The local store cannot save this file.';
      else out.push(write);
    }
    if (!problem && req.op === 'list') {
      const text = incoming.text();
      const names = text?.split('\r\n').filter(Boolean);
      if (!names || names.length > 1024 || !names.every(ftpName)) problem = 'Invalid directory listing.';
      else listing = names;
    }
    const result = summary(job, problem ? 'failed' : 'done', problem ?? 'Transfer complete.');
    if (listing) result.listing = listing;
    history.set(req.token, result);
    if (history.size > 24) history.delete(history.keys().next().value!);
    if (jobs.delete(control)) {
      out.push({type: 'cancelTimer', key: control});
      if (data) out.push(close(data, !!problem));
      if (!problem) out.push(sendLine(control, {command: 'QUIT', argument: ''}));
      out.push(close(control));
    }
    if (req.session !== undefined) {
      const lines = ['FTP replies ' + result.replies.join(' '), ...(listing ?? []),
        problem ? '% ' + problem : result.bytes + ' bytes transferred.'];
      out.push({type: 'cliOutput', session: req.session, text: '\n' + lines.join('\n') + '\n'}, {type: 'cliDone', session: req.session});
    }
    return out;
  }

  function step(ctx: ProcessCtx, job: Job, action: ClientStep): Action[] {
    switch (action.action) {
      case 'connect':
        job.data = job.control + '-data';
        return [tcp({kind: 'tcp.connect', owner: NAME, socket: job.data, dst: job.req.server, dstPort: action.port})];
      case 'send': return [sendLine(job.control, action.record)];
      case 'upload': {
        const bytes = job.outgoing!;
        return [...(bytes.length ? [tcp({kind: 'tcp.send', socket: job.data!, data: bytes})] : []), close(job.data!)];
      }
      case 'complete': return finish(ctx, job);
      case 'fail': return finish(ctx, job, (action.code ? action.code + ' ' : '') + action.message);
      case 'wait':
      case 'receive': return [];
    }
  }

  function start(ctx: ProcessCtx, req: Request): Action[] {
    const control = NAME + '#' + ++sequence;
    const job: Job = {control, req, incoming: new FtpFile(), replies: [],
      session: new FtpClientSession(req.server, {op: req.op, path: req.remote})};
    const problem = ftpRequestProblem(req);
    if (problem) return finish(ctx, job, problem);
    if (jobs.size >= LIMIT) return finish(ctx, job, 'All transfer slots are busy.');
    if (req.op === 'put') {
      const file = ctx.readFile('files', req.local);
      if (!file) return finish(ctx, job, 'Local file unavailable.');
      job.outgoing = utf8.encode(file.content);
      if (job.outgoing.length > FTP_MAX_BYTES) return finish(ctx, job, 'File exceeds the transfer limit.');
    }
    jobs.set(control, job);
    return [{type: 'timer', key: control, delay: 90 * SEC},
      tcp({kind: 'tcp.connect', owner: NAME, socket: control, dst: req.server, dstPort: FTP_CONTROL_PORT})];
  }

  return {
    name: NAME,
    onConfig: () => [],
    onPdu: () => [],
    onRequest(ctx, req) {
      if (req.kind === 'ftp.transfer') return start(ctx, req);
      if (req.kind === 'job.abort') {
        const job = [...jobs.values()].find(j => j.req.session === req.session);
        if (job) return finish(ctx, job, 'Canceled.');
      }
      return [];
    },
    onTimer(ctx, key) {
      const job = jobs.get(key);
      return job ? finish(ctx, job, 'Transfer timed out.') : [];
    },
    onEvent(ctx, ev) {
      if (!('socket' in ev) || typeof ev.socket !== 'string') return [];
      const job = jobs.get(ev.socket) ?? [...jobs.values()].find(j => j.data === ev.socket);
      if (!job) return [];
      const {session, req} = job;
      if (ev.kind === 'sock.error') return finish(ctx, job, 'Connection failed (' + ev.code + ').');
      if (ev.socket === job.data) {
        if (ev.kind === 'sock.connected') return step(ctx, job, session.connected());
        if (ev.kind === 'sock.data') {
          if (req.op === 'put' || !job.incoming.append(ev.data)) return finish(ctx, job, 'Invalid or oversized data.');
        }
        if (ev.kind === 'sock.peerClosed' || ev.kind === 'sock.closed') {
          delete job.data;
          const closed = ev.kind === 'sock.peerClosed' ? [close(ev.socket)] : [];
          return [...closed, ...step(ctx, job, session.endData())];
        }
        return [];
      }
      if (ev.kind === 'sock.peerClosed' || ev.kind === 'sock.closed') return finish(ctx, job, 'Control connection closed.');
      if (ev.kind !== 'sock.data') return [];
      const {records, invalid} = session.lines.read(ev.data);
      if (invalid) return finish(ctx, job, 'Invalid FTP reply.');
      const out: Action[] = [];
      for (const record of records) {
        if (!('code' in record)) return finish(ctx, job, 'Expected an FTP reply.');
        job.replies.push(record.code);
        out.push(...step(ctx, job, session.reply(record, req.user, req.password)));
        if (!jobs.has(job.control)) break;
      }
      return out;
    },
    stateSnapshot() {
      const rows = [...history.values()].map(row => ({...row, replies: [...row.replies], ...(row.listing && {listing: [...row.listing]})}));
      for (const job of jobs.values()) rows.push(summary(job, job.session.phase, ''));
      return {process: NAME, state: {requests: Object.fromEntries(rows.map(row => [row.token, row]))}};
    },
    debugEvents: () => [],
  };
}
