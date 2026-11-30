/**
 * core/span.ts — local and remote SPAN sessions of a switch (ARCHITECTURE-P3C [S34], §3.5 step 5, §4.1,
 * §4.3, §5).
 *
 * eth-switch copies frames for the sessions this module reads; the module itself is pure:
 *
 *  • `readSpanLines(lines)` — the global lines of every session, in session order:
 *      – `monitor session <1-66> source interface <list> [rx|tx|both]` (default `both`; `<list>` is one or more
 *        interface names separated by `,`, a name followed by `- <n>` is a range over its last number). Lines
 *        accumulate; a later line naming the same port replaces its direction;
 *      – `monitor session <n> source vlan <list> [rx]` (default and only direction `rx`: a VLAN source copies what
 *        is received in the VLAN, stricter than Catalyst VSPAN, a CATALOG deviation row); `tx` or `both` on a VLAN
 *        does not parse;
 *      – `monitor session <n> destination interface <if> [encapsulation replicate]` (the last such line wins).
 *    Stored negations and lines that do not parse configure nothing.
 *  • `spanPlan(sessions)` — what the per-frame path reads. A session is **active** when it has a destination and at
 *    least one source; only the first `SPAN_MAX_SESSIONS` (2) sessions in session order are considered (the CLI
 *    refuses a third). A destination port is never a source (the source entry is ignored). With no active session
 *    `active` is false, and eth-switch reads nothing else (one property test per frame).
 *
 * Copies (eth-switch): every frame received on an rx source port (as received, before any filtering) and every frame
 * eth-switch sends on a tx source port (as sent) is cloned with `meta.mirror: true` and a new PduId and sent on the
 * destination; without `encapsulation replicate` a copy leaves untagged. The destination forwards nothing it
 * receives (drop `span-destination`) and carries no bridged traffic. Copies draw PduIds only when a session is active.
 *
 * Wording is original. Integer only. Pure: no state, no I/O, no clock, no randomness.
 */
import type { ConfigTextLine } from '../contracts/config.js';
import type { PortId } from '../contracts/ids.js';

/** Local and remote sessions share the same per-switch limit. */
export const SPAN_MAX_SESSIONS = 2;
/** Upper bound on expanded interface lists, including configurations loaded without the CLI. */
export const SPAN_MAX_SOURCE_PORTS = 4096;
/** Session numbers, inclusive (§5). */
export const SPAN_SESSION_MIN = 1;
export const SPAN_SESSION_MAX = 66;

/** The direction a source port is copied in. */
export type SpanDirection = 'rx' | 'tx' | 'both';

/** One source port of a session. */
export interface SpanSourcePort {
  readonly port: PortId;
  readonly direction: SpanDirection;
}

/** One monitor session, as configured. */
export interface SpanSession {
  readonly id: number;
  /** Source ports, in first-configured order. */
  readonly sources: readonly SpanSourcePort[];
  /** Source VLANs (rx only), ascending. */
  readonly vlans: readonly number[];
  readonly destination?: PortId;
  /** RSPAN transport VLAN used when this switch exports local sources. */
  readonly remoteDestinationVlan?: number;
  /** RSPAN transport VLAN listened to by this switch before copying to a local analyzer. */
  readonly remoteSourceVlan?: number;
  /** `encapsulation replicate`: copies keep the tag they had; without it they leave untagged. */
  readonly replicate: boolean;
}

/** The per-frame view of the active sessions. */
export interface SpanPlan {
  readonly active: boolean;
  /** Sessions copying what each port receives. */
  readonly rx: ReadonlyMap<PortId, readonly SpanSession[]>;
  /** Sessions copying what eth-switch sends on each port. */
  readonly tx: ReadonlyMap<PortId, readonly SpanSession[]>;
  /** Sessions copying what each VLAN receives. */
  readonly vlanRx: ReadonlyMap<number, readonly SpanSession[]>;
  /** The destination ports, with their session. */
  readonly destinations: ReadonlyMap<PortId, SpanSession>;
  /** Sessions that consume an RSPAN VLAN and copy it to a local analyzer. */
  readonly remoteRx: ReadonlyMap<number, readonly SpanSession[]>;
}

/** The plan of a configuration with no active session. */
export const NO_SPAN: SpanPlan = Object.freeze({
  active: false,
  rx: new Map<PortId, readonly SpanSession[]>(),
  tx: new Map<PortId, readonly SpanSession[]>(),
  vlanRx: new Map<number, readonly SpanSession[]>(),
  destinations: new Map<PortId, SpanSession>(),
  remoteRx: new Map<number, readonly SpanSession[]>(),
});

/** Provenance cause of the tag popped from a copy: the session's line. */
export function spanCause(session: number): string {
  return `monitor session ${session}`;
}

/** Drop detail of a frame received on a destination port. */
export function spanDestinationDetail(session: number): string {
  return `the port is the destination of monitor session ${session}`;
}

function parseIntToken(t: string | undefined, min: number, max: number): number | undefined {
  if (t === undefined || !/^\d+$/.test(t)) return undefined;
  const n = Number(t);
  return n >= min && n <= max ? n : undefined;
}

/**
 * The port names of an interface list (the tokens between `interface` and the direction): `,`-separated items, each a
 * name or `<name> - <n>` (a range over the name's last number). Undefined when it does not parse.
 */
export function spanInterfaceList(tokens: readonly string[]): PortId[] | undefined {
  const text = tokens.join(' ');
  const out: PortId[] = [];
  const seen = new Set<PortId>();
  for (const raw of text.split(',')) {
    const part = raw.trim();
    if (part.length === 0) return undefined;
    const m = /^(.*?\d)\s*-\s*(\d+)$/.exec(part);
    const name = (m === null ? part : m[1]!).replace(/\s+/g, '');
    if (m === null) {
      if (!seen.has(name)) { seen.add(name); out.push(name); }
      if (out.length > SPAN_MAX_SOURCE_PORTS) return undefined;
      continue;
    }
    const tail = /^(.*?)(\d+)$/.exec(name);
    if (tail === null) return undefined;
    const start = Number(tail[2]);
    const end = Number(m[2]);
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end < start || end - start >= SPAN_MAX_SOURCE_PORTS) return undefined;
    for (let n = start; n <= end; n++) {
      const id = `${tail[1]!}${n}`;
      if (!seen.has(id)) { seen.add(id); out.push(id); }
      if (out.length > SPAN_MAX_SOURCE_PORTS) return undefined;
    }
  }
  return out.length === 0 ? undefined : out;
}

/** VLAN list `10`, `10,20`, `10-12` (spaces allowed around `,` and `-`). Undefined when it does not parse. */
function vlanList(tokens: readonly string[]): number[] | undefined {
  const text = tokens.join('');
  const out = new Set<number>();
  for (const part of text.split(',')) {
    const m = /^(\d+)(?:-(\d+))?$/.exec(part);
    if (m === null) return undefined;
    const a = parseIntToken(m[1], 1, 4094);
    const b = m[2] === undefined ? a : parseIntToken(m[2], 1, 4094);
    if (a === undefined || b === undefined || b < a) return undefined;
    for (let v = a; v <= b; v++) out.add(v);
  }
  return out.size === 0 ? undefined : [...out].sort((x, y) => x - y);
}

interface Draft {
  sources: SpanSourcePort[];
  vlans: Set<number>;
  destination?: PortId;
  remoteDestinationVlan?: number;
  remoteSourceVlan?: number;
  replicate: boolean;
}

/** Read sessions from normalized configuration lines, shared by the daemon and GUI. */
export function readSpanLines(lines: readonly ConfigTextLine[]): SpanSession[] {
  const drafts = new Map<number, Draft>();
  const draft = (id: number): Draft => {
    let d = drafts.get(id);
    if (d === undefined) {
      d = { sources: [], vlans: new Set(), replicate: false };
      drafts.set(id, d);
    }
    return d;
  };
  for (const l of lines) {
    const t = l.tokens;
    if (l.negate || l.context.length !== 0 || t[0] !== 'monitor' || t[1] !== 'session') continue;
    const id = parseIntToken(t[2], SPAN_SESSION_MIN, SPAN_SESSION_MAX);
    if (id === undefined) continue;
    if (t[3] === 'source' && t[4] === 'interface') {
      const last = t[t.length - 1];
      const direction: SpanDirection | undefined = last === 'rx' || last === 'tx' || last === 'both' ? last : undefined;
      const ports = spanInterfaceList(t.slice(5, direction === undefined ? t.length : t.length - 1));
      if (ports === undefined) continue;
      const d = draft(id);
      for (const port of ports) {
        const entry: SpanSourcePort = { port, direction: direction ?? 'both' };
        const at = d.sources.findIndex((s) => s.port === port);
        if (at >= 0) d.sources[at] = entry;
        else d.sources.push(entry);
      }
      continue;
    }
    if (t[3] === 'source' && t[4] === 'vlan') {
      const last = t[t.length - 1];
      if (last === 'tx' || last === 'both') continue;
      const vlans = vlanList(t.slice(5, last === 'rx' ? t.length - 1 : t.length));
      if (vlans === undefined) continue;
      const d = draft(id);
      for (const v of vlans) d.vlans.add(v);
      continue;
    }
    if (t[3] === 'source' && t[4] === 'remote' && t[5] === 'vlan') {
      const vlan = t.length === 7 ? parseIntToken(t[6], 2, 4094) : undefined;
      if (vlan !== undefined && (vlan < 1002 || vlan > 1005)) draft(id).remoteSourceVlan = vlan;
      continue;
    }
    if (t[3] === 'destination' && t[4] === 'interface' && t[5] !== undefined) {
      const rest = t.slice(6);
      const replicate = rest.length === 2 && rest[0] === 'encapsulation' && rest[1] === 'replicate';
      if (rest.length !== 0 && !replicate) continue;
      const d = draft(id);
      d.destination = t[5];
      d.replicate = replicate;
      continue;
    }
    if (t[3] === 'destination' && t[4] === 'remote' && t[5] === 'vlan') {
      const vlan = t.length === 7 ? parseIntToken(t[6], 2, 4094) : undefined;
      if (vlan !== undefined && (vlan < 1002 || vlan > 1005)) draft(id).remoteDestinationVlan = vlan;
    }
  }
  return [...drafts.entries()]
    .sort(([a], [b]) => a - b)
    .map(([id, d]) => {
      const s: SpanSession = {
        id,
        sources: d.sources,
        vlans: [...d.vlans].sort((x, y) => x - y),
        replicate: d.replicate,
        ...(d.destination === undefined ? {} : { destination: d.destination }),
        ...(d.remoteDestinationVlan === undefined ? {} : { remoteDestinationVlan: d.remoteDestinationVlan }),
        ...(d.remoteSourceVlan === undefined ? {} : { remoteSourceVlan: d.remoteSourceVlan }),
      };
      return s;
    });
}

/** True when the session copies something to somewhere (a destination and at least one source). */
export function spanSessionActive(s: SpanSession): boolean {
  const localDestination = s.destination !== undefined;
  const remoteDestination = s.remoteDestinationVlan !== undefined;
  const remoteSource = s.remoteSourceVlan !== undefined;
  if (localDestination === remoteDestination) return false;
  const localSources = s.sources.length > 0 || s.vlans.length > 0;
  if (remoteSource) return localDestination && !localSources && !s.replicate;
  return localSources;
}

/** The per-frame plan of `sessions` (file header). */
export function spanPlan(sessions: readonly SpanSession[]): SpanPlan {
  const considered = [...sessions].sort((a, b) => a.id - b.id).slice(0, SPAN_MAX_SESSIONS).filter(spanSessionActive);
  if (considered.length === 0) return NO_SPAN;
  const destinations = new Map<PortId, SpanSession>();
  for (const s of considered) if (s.destination !== undefined && !destinations.has(s.destination)) destinations.set(s.destination, s);
  const rx = new Map<PortId, SpanSession[]>();
  const tx = new Map<PortId, SpanSession[]>();
  const vlanRx = new Map<number, SpanSession[]>();
  const remoteRx = new Map<number, SpanSession[]>();
  const add = <K>(m: Map<K, SpanSession[]>, k: K, s: SpanSession): void => {
    const list = m.get(k);
    if (list === undefined) m.set(k, [s]);
    else if (!list.includes(s)) list.push(s);
  };
  for (const s of considered) {
    if (s.destination !== undefined && destinations.get(s.destination) !== s) continue;
    if (s.remoteSourceVlan !== undefined) {
      add(remoteRx, s.remoteSourceVlan, s);
      continue;
    }
    for (const src of s.sources) {
      if (destinations.has(src.port)) continue;
      if (src.direction !== 'tx') add(rx, src.port, s);
      if (src.direction !== 'rx') add(tx, src.port, s);
    }
    for (const v of s.vlans) add(vlanRx, v, s);
  }
  return { active: true, rx, tx, vlanRx, destinations, remoteRx };
}
