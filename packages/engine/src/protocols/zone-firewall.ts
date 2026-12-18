import type { ConfigDelta } from '../contracts/config.js';
import type { Pdu } from '../contracts/pdu.js';
import type { Action, PacketTuple, ProcessCtx } from '../contracts/process.js';
import { SEC } from '../contracts/time.js';
import type { ZoneClass, ZoneConfig, ZoneEvent, ZonePermit, ZoneProtocol, ZoneSession, ZoneState } from '../contracts/zones.js';
import { evaluateAcl, readAcls, tupleOf, type AclList } from '../core/acl.js';
import { inspectWebMessage } from './web-inspection.js';
import { RequestSensor } from './request-sensor.js';
import { readZones } from '../core/zone-policy.js';

export const ZONE_TIMER = 'zone:expire';
export const ZONE_LIMIT = 512;
const emptyCounts = (): ZoneState['counters'] =>
  ({ inspected: 0, returned: 0, passed: 0, dropped: 0, expired: 0, closed: 0, revoked: 0 });
const FIN = 1, SYN = 2, RST = 4, ACK = 16;
const isPort = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n > 0 && n <= 65535;
const isWord = (n: unknown): n is number => n === 0 || isPort(n);

function serviceMatch(protocol: ZoneProtocol, t: PacketTuple): boolean {
  switch (protocol) {
    case 'icmp': return t.proto === 1;
    case 'udp': return t.proto === 17;
    case 'tcp': return t.proto === 6;
    case 'dns': return (t.proto === 6 || t.proto === 17) && t.dstPort === 53;
    case 'http': return t.proto === 6 && t.dstPort === 80;
    case 'https': return t.proto === 6 && t.dstPort === 443;
    case 'ssh': return t.proto === 6 && t.dstPort === 22;
  }
}

interface Flow {
  forward: string;
  reverse: string;
  protocol: ZoneSession['protocol'];
  id?: number;
  seq?: number;
}

function identify(pdu: Pdu, t: PacketTuple, source: string, destination: string): Flow | undefined {
  const left = [source, t.src], right = [destination, t.dst];
  if (t.proto === 1) {
    const echo = pdu.layer('icmpv4')?.fields;
    if (!echo || !isWord(echo.id) || !isWord(echo.seq) || t.icmpCode !== 0 || ![0, 8].includes(t.icmpType ?? -1)) return;
    return {protocol: 'icmp', id: echo.id, seq: echo.seq,
      forward: [...left, ...right, 1, echo.id].join('|'), reverse: [...right, ...left, 1, echo.id].join('|')};
  }
  if ((t.proto !== 6 && t.proto !== 17) || !isPort(t.srcPort) || !isPort(t.dstPort)) return;
  return {protocol: t.proto === 6 ? 'tcp' : 'udp',
    forward: [...left, ...right, t.proto, t.srcPort, t.dstPort].join('|'),
    reverse: [...right, ...left, t.proto, t.dstPort, t.srcPort].join('|')};
}

/** Change a private copy. A later outbound ACL denial discards the entire transition. */
function transition(s: ZoneSession, flow: Flow, t: PacketTuple, reverse: boolean): 'keep' | 'close' | 'deny' {
  if (s.protocol === 'udp') return 'keep';
  if (s.protocol === 'icmp') {
    const seq = flow.seq!;
    const pending = (s.pending ?? []).filter(n => n !== seq);
    if (reverse) {
      if (t.icmpType !== 0 || !s.pending?.includes(seq)) return 'deny';
      s.pending = pending;
      s.phase = pending.length ? 'echo' : 'replied';
    } else {
      if (t.icmpType !== 8 || pending.length >= 32) return 'deny';
      s.pending = [...pending, seq];
      s.phase = 'echo';
    }
    return 'keep';
  }
  const flags = t.tcpFlags ?? 0;
  const syn = !!(flags & SYN), ack = !!(flags & ACK), fin = !!(flags & FIN), reset = !!(flags & RST);
  if (syn && (fin || reset) || fin && reset) return 'deny';
  if (reset) return s.sent === 0 || (s.phase === 'syn' && reverse && !ack) ? 'deny' : 'close';
  if (syn) {
    if (s.phase !== 'syn' && s.phase !== 'syn-ack') return 'deny';
    if (reverse !== ack) return 'deny';
    if (reverse) s.phase = 'syn-ack';
    return 'keep';
  }
  if (!ack || s.phase === 'syn' || (s.phase === 'syn-ack' && reverse)) return 'deny';
  const direction = reverse ? 'return' : 'forward';
  if (s.phase === 'syn-ack') s.phase = 'established';
  if (s.phase === 'last-ack') return !fin && s.firstFin === direction ? 'close' : 'deny';
  if (fin) {
    if (s.firstFin && s.firstFin !== direction) s.phase = 'last-ack';
    else { s.firstFin = direction; s.phase = 'closing'; }
  }
  return 'keep';
}

function lifetime(s: ZoneSession): number {
  if (s.protocol === 'icmp') return 10 * SEC;
  if (s.protocol === 'udp') return 30 * SEC;
  return (s.phase === 'established' ? 300 : 15) * SEC;
}

export function zoneChanged(delta: ConfigDelta): boolean {
  const [key, second, third] = delta.context[0] ?? delta.line;
  if (key === 'interface') return delta.line[0] === 'zone-member' || (delta.op === 'unset' && !delta.context.length);
  return key === 'zone' || key === 'application-policy' || key === 'zone-pair' || key === 'access-list' || key === 'ip' && second === 'access-list'
    || ((key === 'class-map' || key === 'policy-map') && second === 'type' && third === 'inspect');
}

/** Simulated IPv4 transit only. One expiration timer per router, no traffic outside the engine. */
export class ZoneFirewall {
  private config?: ZoneConfig;
  private members = new Map<string, string>();
  private lists = new Map<string, AclList>();
  private fingerprint = '';
  private readonly sessions = new Map<string, ZoneSession>();
  private readonly recent: ZoneEvent[] = [];
  private readonly sensor = new RequestSensor();
  private counters = emptyCounts();
  private timerAt = Infinity;

  configure(ctx: Pick<ProcessCtx, 'config'>): void {
    const config = readZones(ctx.config.root);
    const names = new Set(config.classes.flatMap(c => c.matches.flatMap(m => 'acl' in m ? [m.acl] : [])));
    const lists = names.size ? new Map([...readAcls(ctx.config)].filter(([name]) => names.has(name))) : new Map<string, AclList>();
    const fingerprint = JSON.stringify([config, [...lists]]);
    if (fingerprint === this.fingerprint) return;
    this.fingerprint = fingerprint;
    this.counters.revoked += this.sessions.size;
    this.sessions.clear();
    this.sensor.clear();
    this.config = Object.values(config).some(rows => rows.length > 0) ? config : undefined;
    this.members = new Map(config.members.map(m => [m.port, m.zone]));
    this.lists = lists;
    if (!this.config) { this.recent.length = 0; this.counters = emptyCounts(); }
  }

  down(port: string): void {
    for (const [key, row] of this.sessions) {
      if (row.input !== port && row.output !== port) continue;
      this.sessions.delete(key);
      this.counters.revoked++;
    }
  }

  private matches(cls: ZoneClass | undefined, t: PacketTuple): boolean {
    if (!cls?.matches.length) return false;
    const match = (m: ZoneClass['matches'][number]) => {
      if ('protocol' in m) return serviceMatch(m.protocol, t);
      const list = this.lists.get(m.acl);
      return !!list && evaluateAcl(list, t).action === 'permit';
    };
    return cls.mode === 'match-all' ? cls.matches.every(match) : cls.matches.some(match);
  }

  private record(event: ZoneEvent): void {
    this.recent.push(event);
    if (this.recent.length > 48) this.recent.shift();
  }

  decide(ctx: Pick<ProcessCtx, 'now'>, pdu: Pdu, input: string, output: string): ZonePermit | undefined {
    if (!this.members.size) return;
    const source = this.members.get(input), destination = this.members.get(output);
    if (!source && !destination) return;
    const config = this.config!;
    if (source === destination && source && config.zones.includes(source)) return;
    const t = tupleOf(pdu, {dscp: true});
    const event: ZoneEvent = {
      time: ctx.now, source: source ?? '(unassigned)', destination: destination ?? '(unassigned)',
      src: t?.src ?? '?', dst: t?.dst ?? '?',
      service: t?.proto === 1 ? 'ICMP ' + (t.icmpType ?? '?')
        : t?.proto === 6 || t?.proto === 17 ? (t.proto === 6 ? 'TCP ' : 'UDP ') + (t.dstPort ?? '?') : 'IP ' + (t?.proto ?? '?'),
      pair: 'none', rule: 'class-default', action: 'drop', logged: false, reason: '',
    };
    const deny = (reason: string): ZonePermit => {
      event.reason = reason;
      this.counters.dropped++;
      this.record(event);
      return {event};
    };
    if (!source || !destination || !config.zones.includes(source) || !config.zones.includes(destination)) {
      return deny('Interface outside a defined security zone');
    }
    if (!t || t.fragment || (Number(pdu.layer('ipv4')?.fields.flags) & 1)) return deny('Incomplete or fragmented packet');
    if (this.timerAt <= ctx.now) this.expire(ctx.now);
    const flow = identify(pdu, t, source, destination);
    const back = flow && this.sessions.get(flow.reverse);
    const existing = back ?? (flow && this.sessions.get(flow.forward));
    let session: ZoneSession;
    if (existing) {
      event.pair = existing.pair;
      event.rule = existing.rule;
      session = {...existing};
    } else {
      const pair = config.pairs.find(p => p.source === source && p.destination === destination);
      if (!pair) return deny('No zone pair for this direction');
      event.pair = pair.name;
      const policy = config.policies.find(p => p.name === pair.policy);
      if (!policy) return deny('No inspection policy attached');
      if (pair.sensor && !pair.profile && t.proto === 6) return deny('A request sensor needs an application policy');
      const rule = policy.rules.find(r => r.name === 'class-default' || this.matches(config.classes.find(c => c.name === r.name), t))!;
      event.rule = rule.name;
      event.logged = rule.log;
      if (rule.action === 'drop') return deny('Denied by policy ' + policy.name);
      if (rule.action === 'pass') {
        if (pair.profile && t.proto === 6) return deny('Application filtering requires TCP inspection');
        event.action = 'pass';
        event.reason = 'Stateless permission';
        return {event};
      }
      if (!flow) return deny('Protocol or transport header cannot be inspected');
      if (this.sessions.size >= ZONE_LIMIT) return deny('Session table full');
      session = {
        pair: event.pair, rule: event.rule, source, destination, input, output,
        src: t.src, dst: t.dst, protocol: flow.protocol,
        ...(flow.protocol === 'icmp' ? {echoId: flow.id!} : {srcPort: t.srcPort!, dstPort: t.dstPort!}),
        phase: flow.protocol === 'icmp' ? 'echo' : flow.protocol === 'udp' ? 'datagram' : 'syn',
        opened: ctx.now, expires: 0, sent: 0, returned: 0,
      };
    }
    const outcome = transition(session, flow!, t, !!back);
    if (outcome === 'deny') return deny('Packet does not match inspection state');
    // Never treat replies or transport-only packets as web requests. The profile applies to
    // client TCP data regardless of port, after a valid transport state transition.
    if (!back && session.protocol === 'tcp' && (config.profiles || config.pairs.some(p => p.profile))) {
      const pair = config.pairs.find(p => p.name === session.pair);
      const name = pair?.profile;
      const message = name && inspectWebMessage(pdu, name, config.profiles?.find(p => p.name === name));
      if (message && pair) {
        const {decision} = message;
        event.application = decision;
        const sequence = pdu.get('tcp.seq');
        if (typeof sequence === 'number') {
          event.segment = {opened: session.opened, srcPort: t.srcPort!, dstPort: t.dstPort!, sequence};
        }
        if (decision.action === 'deny') {
          event.logged = true;
          return deny(decision.application === 'unknown'
            ? 'Incomplete or unrecognized request on ' + decision.profile
            : `Denied by ${decision.profile} rule ${decision.seq} (${decision.application} ${decision.host}${decision.path})`);
        }
        if (pair.sensor && event.segment) {
          const finding = this.sensor.check(pair, decision, message.headers, ctx.now, t.src, t.dst, JSON.stringify(event.segment));
          if (finding) {
            event.logged = true;
            event.sensor = finding;
            if (finding.action === 'block') return deny('Blocked by inline sensor #' + finding.seq + ' on ' + pair.name);
          }
        }
        session.application = decision;
      }
    }
    const key = back ? flow!.reverse : flow!.forward;
    event.action = back ? 'return' : 'inspect';
    event.reason = outcome === 'close' ? 'Session closed' : back ? 'Matched return traffic' : existing ? 'Session continued' : 'Session opened';
    if (event.application) event.reason = 'Permitted by ' + event.application.profile + ' rule ' + event.application.seq;
    if (event.sensor) event.reason = 'Sensor #' + event.sensor.seq + ' raised an alert in ' + event.sensor.mode + ' mode';
    if (outcome === 'close') return {event, key};
    if (back) session.returned++;
    else session.sent++;
    session.expires = ctx.now + lifetime(session);
    return {event, key, session};
  }

  commit(plan: ZonePermit): Action[] {
    const {event, key, session} = plan;
    if (event.action === 'drop') return [];
    this.record(event);
    if (event.action === 'pass') this.counters.passed++;
    else if (event.action === 'return') this.counters.returned++;
    else this.counters.inspected++;
    if (!key) return [];
    if (!session) {
      if (this.sessions.delete(key)) this.counters.closed++;
      return [];
    }
    this.sessions.set(key, session);
    const actions = this.arm(event.time, session.expires);
    if (event.sensor) actions.push({type: 'log', severity: 5, facility: 'ZBF',
      message: event.reason + ' on ' + event.pair + ' ' + event.src + ' -> ' + event.dst});
    return actions;
  }

  private arm(now: number, at: number): Action[] {
    if (at >= this.timerAt) return [];
    this.timerAt = at;
    return [{type: 'timer', key: ZONE_TIMER, delay: at - now, periodic: true}];
  }

  private expire(now: number): number {
    let next = Infinity;
    for (const [key, session] of this.sessions) {
      if (session.expires <= now) { this.sessions.delete(key); this.counters.expired++; }
      else next = Math.min(next, session.expires);
    }
    return next;
  }

  timer(now: number): Action[] {
    this.timerAt = Infinity;
    return this.arm(now, this.expire(now));
  }

  snapshot(): ZoneState | undefined {
    if (!this.config) return;
    // Runtime transitions always replace rows and pending arrays. Never expose live collections.
    return {...this.config, sessions: [...this.sessions.values()], recent: this.recent.slice(), counters: {...this.counters}};
  }
}
