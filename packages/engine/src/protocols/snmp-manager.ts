import { isHostName } from '../cli/parser.js';
/** SNMP manager: bounded v2c operations, client-side walks and an opt-in trap receiver (P3c S33). */
import { isIpv4 } from '../contracts/addr.js';
import type { Action, DebugEvent, Process, ProcessCtx, ProcessRequest } from '../contracts/process.js';
import type { ProcessEvent, SnmpResultEvent } from '../contracts/transport.js';
import { SNMP_TRAPS_RETAINED, type SnmpTrapRow } from '../contracts/tables.js';
import { SEC } from '../contracts/time.js';
import { configTextLinesOf } from '../cli/config-text.js';
import { compareOids, isOid, MIB_TRAP_OIDS, normalizeOid, SNMP_MAX_BULK } from '../automation/mib/model.js';
import { parseSnmpVarbinds, SNMP_ERROR_STATUS, SNMP_VERSION, snmpCodec, snmpValueText, snmpVarbindsText, type SnmpVarbind } from '../pdu/codecs/snmp.js';
import type { FieldValue } from '../contracts/pdu.js';
import { createSnmpUsm, sameSnmpBytes, snmpClockOf, snmpSecurityRank, snmpUserProblem, USM_ERRORS, type SnmpEngineClock } from './snmp-usm.js';

export const SNMP_MANAGER_DAEMON = 'snmp-manager';
export const SNMP_REQUEST_TIMEOUT_NS = 2 * SEC;
export const SNMP_REQUEST_RETRIES = 2;
export const SNMP_MANAGER_MAX_JOBS = 16;
export const SNMP_WALK_LIMIT = 4096;
export const SNMP_RESULTS_RETAINED = 64;
export const SNMP_TRAP_SOCKET = 'snmp-manager#162';
const NAME = SNMP_MANAGER_DAEMON;
type Request = Extract<ProcessRequest, { kind: 'snmp.op' }>;
type Datagram = Extract<ProcessEvent, { kind: 'sock.datagram' }>;
interface Job {
  req: Request;
  socket: string;
  id: number;
  oid: string;
  retries: number;
  steps: number;
  rows: SnmpVarbind[];
  /** @since P3c Present after this v3 operation discovers its authoritative engine. */
  v3?: { clock: SnmpEngineClock; at: number };
}
const udp = (req: ProcessRequest): Action => ({ type: 'request', to: 'udp', req });
const timerKey = (j: Job): string => `snmp-req:${j.socket}`;
const errorName = (code: number): string => Object.entries(SNMP_ERROR_STATUS).find(([, v]) => v === code)?.[0] ?? `error ${code}`;

export function createSnmpManager(): Process {
  const jobs = new Map<string, Job>();
  const resolving = new Map<string, Request>();
  let nextLookup = 0;
  const results: SnmpResultEvent[] = [];
  const ring: DebugEvent[] = [];
  let serial = 0;
  let requestId = 0;
  let trapSeq = 0;
  let listening = false;
  const usm = createSnmpUsm();
  let privacySerial = 0;
  const counters = { sent: 0, received: 0, retries: 0, timeouts: 0, malformed: 0, ignored: 0, traps: 0 };

  function debug(ctx: ProcessCtx, message: string): void {
    ctx.debug('snmp', message);
    ring.push({ at: ctx.now, device: ctx.deviceId, process: NAME, category: 'snmp', message });
    if (ring.length > 256) ring.shift();
  }

  function nextId(): number {
    do { requestId = requestId === 0x7fffffff ? 1 : requestId + 1; }
    while ([...jobs.values()].some((j) => j.id === requestId));
    return requestId;
  }

  function answer(ctx: ProcessCtx, req: Request, rows: readonly SnmpVarbind[], error?: string, errorIndex?: number): Action[] {
    const ev: SnmpResultEvent = { kind: 'snmp.result', token: req.token, ok: error === undefined, varbinds: rows.map((v) => ({ oid: v.oid, value: { ...v.value } })) };
    if (error !== undefined) ev.error = error;
    if (errorIndex !== undefined) ev.errorIndex = errorIndex;
    results.push(ev);
    if (results.length > SNMP_RESULTS_RETAINED) results.shift();
    debug(ctx, `${req.op} ${req.target}: ${error ?? `${rows.length} result(s)`}`);
    if (req.owner === 'gui') return [];
    if (req.owner === 'cli') {
      if (req.session === undefined) return [];
      const text = error === undefined ? rows.map((v) => `${v.oid} = ${v.value.type}: ${snmpValueText(v.value)}`).join('\n') : `% SNMP: ${error}${errorIndex === undefined ? '' : ` at varbind ${errorIndex}`}`;
      return [{ type: 'cliOutput', session: req.session, text: `${text}\n` }, { type: 'cliDone', session: req.session }];
    }
    return [{ type: 'event', to: req.owner, ev }];
  }

  function finish(ctx: ProcessCtx, j: Job, error?: string, errorIndex?: number): Action[] {
    jobs.delete(j.socket);
    return [
      { type: 'cancelTimer', key: timerKey(j) },
      udp({ kind: 'udp.close', socket: j.socket }),
      ...answer(ctx, j.req, j.rows, error, errorIndex),
    ];
  }

  function send(ctx: ProcessCtx, j: Job): Action[] {
    const r = j.req;
    let fields: Record<string, FieldValue> = {
      version: SNMP_VERSION.v2c, community: r.community ?? 'public',
      pdu: r.op === 'walk' ? 'getnext' : r.op, requestId: j.id,
      nonRepeaters: r.nonRepeaters ?? 0, maxRepetitions: r.maxRepetitions ?? SNMP_MAX_BULK,
      varbinds: snmpVarbindsText([{ oid: j.oid, value: r.op === 'set' ? r.value! : { type: 'null' } }]),
    };
    let data: Uint8Array;
    try {
      if (r.version === '3') {
        fields = j.v3 === undefined
          ? { version: SNMP_VERSION.v3, msgId: j.id, msgFlags: 4, engineId: new Uint8Array(0), userName: '', pdu: 'get', requestId: j.id, varbinds: '' }
          : usm.protect({ ...fields, msgId: j.id }, r.user!, { ...j.v3.clock, time: j.v3.clock.time + Math.floor((ctx.now - j.v3.at) / SEC) }, ++privacySerial, true);
      }
      data = snmpCodec.encode(fields, new Uint8Array(0));
    }
    catch { return finish(ctx, j, 'invalid OID or value'); }
    counters.sent++;
    return [{ type: 'timer', key: timerKey(j), delay: SNMP_REQUEST_TIMEOUT_NS }, udp({ kind: 'udp.send', socket: j.socket, dst: r.target, dstPort: 161, data })];
  }

  function start(ctx: ProcessCtx, req: Request): Action[] {
    if (req.version !== '2c' && req.version !== '3') return answer(ctx, req, [], 'SNMP version must be 2c or 3');
    if (req.version === '3') {
      const problem = snmpUserProblem(req.user); if (problem !== undefined) return answer(ctx, req, [], problem);
    }
    if (!isIpv4(req.target)) {
      if (!isHostName(req.target)) return answer(ctx, req, [], 'the SNMP target must be an IPv4 address or host name');
      if (jobs.size + resolving.size >= SNMP_MANAGER_MAX_JOBS) return answer(ctx, req, [], 'too many concurrent SNMP operations');
      if (!ctx.model.processes.includes('dns-client')) return answer(ctx, req, [], 'this device cannot resolve the target host name');
      if ([...resolving.values()].some((r) => r.owner === req.owner && r.token === req.token)) return answer(ctx, req, [], 'an operation with this token is already resolving');
      const lookup = `snmp-dns:${++nextLookup}`;
      resolving.set(lookup, req);
      return [{ type: 'request', to: 'dns-client', req: { kind: 'dns.resolve', owner: NAME, token: lookup, name: req.target, qtype: 'A' } }];
    }
    if (!isOid(req.oid)) return answer(ctx, req, [], 'invalid OID');
    if (req.op === 'set' && req.value === undefined) return answer(ctx, req, [], 'SET requires a typed value');
    if (req.maxRepetitions !== undefined && (!Number.isInteger(req.maxRepetitions) || req.maxRepetitions < 1 || req.maxRepetitions > SNMP_MAX_BULK)) return answer(ctx, req, [], `maxRepetitions must be 1–${SNMP_MAX_BULK}`);
    if (req.nonRepeaters !== undefined && (!Number.isInteger(req.nonRepeaters) || req.nonRepeaters < 0 || req.nonRepeaters > 255)) return answer(ctx, req, [], 'nonRepeaters must be 0–255');
    if (jobs.size + resolving.size >= SNMP_MANAGER_MAX_JOBS) return answer(ctx, req, [], 'too many concurrent SNMP operations');
    if ([...jobs.values()].some((j) => j.req.owner === req.owner && j.req.token === req.token)) return answer(ctx, req, [], 'an operation with this token is already running');
    const socket = `${NAME}#op:${++serial}`;
    const j: Job = { req, socket, id: nextId(), oid: normalizeOid(req.oid), retries: 0, steps: 0, rows: [] };
    jobs.set(socket, j);
    return [udp({ kind: 'udp.open', owner: NAME, socket, family: 4, localAddr: '0.0.0.0' })];
  }

  function sync(ctx: ProcessCtx): Action[] {
    const want = configTextLinesOf(ctx.config.root).some((l) => l.context.length === 0 && !l.negate && l.tokens.join(' ') === 'service snmptrap on');
    if (want === listening) return [];
    listening = want;
    return [udp(want
      ? { kind: 'udp.open', owner: NAME, socket: SNMP_TRAP_SOCKET, family: 4, localAddr: '0.0.0.0', localPort: 162 }
      : { kind: 'udp.close', socket: SNMP_TRAP_SOCKET })];
  }

  function datagram(ctx: ProcessCtx, ev: Datagram): Action[] {
    const f = snmpCodec.decode(ev.data, 0, ev.data.length);
    if (f.error !== undefined || f.fields.malformed === true) { counters.malformed++; return []; }
    let fields = f.fields;
    const j = jobs.get(ev.socket);
    if (fields.version === SNMP_VERSION.v3) {
      if (j === undefined || j.req.version !== '3' || ev.from !== j.req.target || ev.fromPort !== 161 || fields.msgId !== j.id) { counters.ignored++; return []; }
      if (fields.pdu === 'report') {
        let reportRows: SnmpVarbind[];
        try { reportRows = parseSnmpVarbinds(typeof fields.varbinds === 'string' ? fields.varbinds : ''); } catch { counters.malformed++; return []; }
        const error = Object.entries(USM_ERRORS).find(([, oid]) => reportRows.length === 1 && reportRows[0]?.oid === oid)?.[0];
        const found = snmpClockOf(fields);
        if (error === 'unknownEngineId' && j.v3 === undefined && found !== undefined) {
          j.v3 = { clock: found, at: ctx.now }; j.id = nextId(); j.retries = 0;
          return send(ctx, j);
        }
        return error === undefined ? (counters.ignored++, []) : finish(ctx, j, `USM ${error} (unauthenticated report)`);
      }
      const known = j.v3;
      if (known === undefined || !sameSnmpBytes(fields.engineId, known.clock.id) || (Number(fields.msgFlags) & 3) !== snmpSecurityRank(j.req.user!.level)) { counters.ignored++; return []; }
      const opened = usm.open(ev.data, fields, j.req.user!);
      if (!opened.ok) return finish(ctx, j, `USM response ${opened.error}`);
      if (j.req.user!.level !== 'noAuthNoPriv' && (fields.engineBoots !== known.clock.boots || typeof fields.engineTime !== 'number' || Math.abs(fields.engineTime - known.clock.time - Math.floor((ctx.now - known.at) / SEC)) > 150)) return finish(ctx, j, 'USM response notInTimeWindow');
      fields = opened.fields;
    } else if (fields.version !== SNMP_VERSION.v2c || j?.req.version === '3') { counters.ignored++; return []; }
    let rows: SnmpVarbind[];
    try { rows = parseSnmpVarbinds(typeof fields.varbinds === 'string' ? fields.varbinds : ''); }
    catch { counters.malformed++; return []; }
    if (ev.socket === SNMP_TRAP_SOCKET && listening && fields.pdu === 'trap') {
      const value = rows.find((r) => r.oid === '1.3.6.1.6.3.1.1.4.1.0')?.value;
      const trap = value?.type === 'oid' ? (Object.keys(MIB_TRAP_OIDS) as (keyof typeof MIB_TRAP_OIDS)[]).find((k) => MIB_TRAP_OIDS[k] === value.value) : undefined;
      if (trap === undefined) { counters.ignored++; return []; }
      const table = ctx.tables.get<SnmpTrapRow>('snmp-traps');
      if (table !== undefined) {
        if (table.rows().length >= SNMP_TRAPS_RETAINED) {
          const first = [...table.rows()].sort((a, b) => a.seq - b.seq)[0];
          if (first !== undefined) table.delete(first.key, 'cleared');
        }
        const seq = ++trapSeq;
        table.set({ key: String(seq), seq, at: ctx.now, from: ev.from, community: typeof fields.community === 'string' ? fields.community : '', version: '2c', trap, varbinds: rows, updatedAt: ctx.now });
      }
      counters.traps++;
      return [];
    }
    if (j === undefined || fields.pdu !== 'response' || ev.from !== j.req.target || ev.fromPort !== 161 || fields.requestId !== j.id || (j.req.version === '2c' && fields.community !== (j.req.community ?? 'public'))) {
      counters.ignored++;
      return [];
    }
    counters.received++;
    const status = typeof fields.errorStatus === 'number' ? fields.errorStatus : 0;
    if (status !== 0) return finish(ctx, j, errorName(status), typeof fields.errorIndex === 'number' ? fields.errorIndex : undefined);
    if (j.req.op !== 'walk') {
      let valid = true;
      if (j.req.op === 'get' || j.req.op === 'set') {
        valid = rows.length === 1 && rows[0]!.oid === j.oid;
        if (valid && j.req.op === 'set') valid = JSON.stringify(rows[0]!.value) === JSON.stringify(j.req.value);
      } else {
        const cap = j.req.op === 'getnext' || (j.req.nonRepeaters ?? 0) > 0 ? 1 : j.req.maxRepetitions ?? SNMP_MAX_BULK;
        valid = rows.length > 0 && rows.length <= cap;
        let previous = j.oid;
        let ended = false;
        for (const row of rows) {
          if (row.value.type === 'endOfMibView') { ended = true; continue; }
          if (ended || compareOids(row.oid, previous) <= 0) valid = false;
          previous = row.oid;
        }
      }
      if (!valid) return finish(ctx, j, 'invalid response varbinds');
      j.rows.push(...rows);
      return finish(ctx, j);
    }
    if (rows.length !== 1) return finish(ctx, j, 'walk response must contain one varbind');
    const row = rows[0]!;
    if (row.value.type === 'endOfMibView' || row.value.type === 'noSuchObject' || row.value.type === 'noSuchInstance') return finish(ctx, j);
    if (compareOids(row.oid, j.oid) <= 0) return finish(ctx, j, 'walk did not advance to a greater OID');
    const root = normalizeOid(j.req.oid);
    if (!row.oid.startsWith(`${root}.`)) return finish(ctx, j);
    j.rows.push(row);
    if (++j.steps >= SNMP_WALK_LIMIT) return finish(ctx, j, `walk exceeded ${SNMP_WALK_LIMIT} objects`);
    j.oid = row.oid;
    j.id = nextId();
    j.retries = 0;
    return [{ type: 'cancelTimer', key: timerKey(j) }, ...send(ctx, j)];
  }

  return {
    name: NAME,
    init: sync,
    onConfig: sync,
    onPdu: (_ctx, pdu, port) => [{ type: 'drop', pdu, port, reason: 'unsupported-protocol' }],
    onRequest(ctx, req): Action[] {
      if (req.kind === 'snmp.op') return start(ctx, req);
      if (req.kind === 'job.abort') {
        const pending = [...resolving.entries()].find(([, r]) => r.session === req.session);
        if (pending !== undefined) { resolving.delete(pending[0]); return answer(ctx, pending[1], [], 'operation cancelled'); }
        const j = [...jobs.values()].find((candidate) => candidate.req.session === req.session);
        return j === undefined ? [] : finish(ctx, j, 'operation cancelled');
      }
      return [];
    },
    onTimer(ctx, key): Action[] {
      const j = [...jobs.values()].find((candidate) => timerKey(candidate) === key);
      if (j === undefined) return [];
      if (j.retries === SNMP_REQUEST_RETRIES) { counters.timeouts++; return finish(ctx, j, 'request timed out'); }
      j.retries++;
      counters.retries++;
      return send(ctx, j);
    },
    onEvent(ctx, ev): Action[] {
      if (ev.kind === 'dns.result') {
        const req = resolving.get(ev.token);
        if (req === undefined || ev.qtype !== 'A' || ev.name.toLowerCase().replace(/\.$/, '') !== req.target.toLowerCase().replace(/\.$/, '')) return [];
        resolving.delete(ev.token);
        const address = ev.addresses.find(isIpv4);
        return address === undefined ? answer(ctx, req, [], `could not resolve ${req.target}: ${ev.rcode}`) : start(ctx, { ...req, target: address });
      }

      if (ev.kind === 'sock.datagram') return datagram(ctx, ev);
      if (!('socket' in ev) || typeof ev.socket !== 'string') return [];
      const j = jobs.get(ev.socket);
      if (ev.kind === 'sock.opened' && j !== undefined) return send(ctx, j);
      if (ev.kind === 'sock.error') {
        if (ev.socket === SNMP_TRAP_SOCKET && ev.code === 'addr-in-use') listening = false;
        if (j !== undefined) {
          if (ev.icmp !== undefined) {
            const layers = ev.icmp.pdu.layers;
            const index = layers.findIndex((l) => l.proto === 'icmpv4' || l.proto === 'icmpv6');
            const quoted = layers.slice(index + 1);
            const ip = quoted.find((l) => l.proto === 'ipv4');
            const transport = quoted.find((l) => l.proto === 'udp');
            const snmp = quoted.find((l) => l.proto === 'snmp');
            if (index < 0 || ip?.fields.dst !== j.req.target || transport?.fields.dstPort !== 161 ||
                (typeof snmp?.fields.requestId === 'number' && snmp.fields.requestId !== j.id)) {
              counters.ignored++;
              return [];
            }
          }
          return finish(ctx, j, ev.code);
        }
      }
      return [];
    },
    stateSnapshot: () => ({ process: NAME, state: { listening, pending: [...jobs.values()].map((j) => ({ token: j.req.token, target: j.req.target, op: j.req.op, oid: j.oid, retries: j.retries })), results: results.map((r) => ({ ...r, varbinds: r.varbinds.map((v) => ({ oid: v.oid, value: { ...v.value } })) })), counters: { ...counters } } }),
    debugEvents: () => ring,
  };
}
