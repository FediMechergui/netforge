/** Configuration shared by CLI validation, boot replay and the simulated echo scheduler. */
import type { ConfigNode } from '../contracts/config.js';
import { inRange, policyAddress } from './path-policy.js';

export const MAX_OPERATIONS = 64;
export interface EchoConfig {
  id: number;
  target?: string;
  sourcePort?: string;
  source?: string;
  frequency: number;
  timeout: number;
  threshold: number;
  size: number;
  schedule?: Schedule;
}
export interface Schedule { life: number | 'forever'; startIn: number }
export interface TrackConfig {
  id: number;
  operation: number;
  mode: 'state' | 'reachability';
  down: number;
  up: number;
}

export function parseSchedule(words: readonly string[]): Schedule | undefined {
  let life: Schedule['life'] = 3600;
  let startIn: number | undefined;
  const seen = new Set<string>();
  for (let i = 0; i < words.length; i++) {
    const key = words[i]!.toLowerCase();
    if (seen.has(key)) return undefined;
    seen.add(key);
    const value = words[++i]?.toLowerCase();
    if (key === 'life' && value === 'forever') life = value;
    else if (key === 'life' && inRange(value, 1, 604800)) life = Number(value);
    else if (key === 'start-time' && value === 'now') startIn = 0;
    else if (key === 'start-time' && value === 'after') {
      const delayed = /^(\d\d?):([0-5]\d):([0-5]\d)$/.exec(words[++i] ?? '');
      if (!delayed || Number(delayed[1]) > 23) return undefined;
      startIn = +delayed[1]! * 3600 + +delayed[2]! * 60 + +delayed[3]!;
    } else return undefined;
  }
  return startIn === undefined ? undefined : { life, startIn };
}

export function parseDelay(words: readonly string[]): { up: number; down: number } | undefined {
  const out = { up: 0, down: 0 };
  const seen = new Set<string>();
  if (!words.length) return undefined;
  for (let i = 0; i < words.length; i += 2) {
    const key = words[i]!.toLowerCase(), value = words[i + 1];
    if ((key !== 'up' && key !== 'down') || seen.has(key) || !inRange(value, 0, 180)) return undefined;
    out[key] = Number(value);
    seen.add(key);
  }
  return out;
}

export function readMonitors(root: ConfigNode) {
  const operations = new Map<number, EchoConfig>(), tracks = new Map<number, TrackConfig>();
  const interfaces = new Map<number, string>(), schedules = new Map<number, Schedule>();
  for (const node of root.children) {
    const a = node.args;
    if (node.key === 'track' && inRange(a[0], 1, 500)) {
      if (a[1] === 'interface' && a[2] && a[3] === 'line-protocol') interfaces.set(+a[0], a[2]);
      if (a[1] !== 'ip' || a[2] !== 'sla' || !inRange(a[3], 1, 2147483647) || (a[4] !== 'reachability' && a[4] !== 'state')) continue;
      const delay = node.children.find(n => n.key === 'delay');
      const times = delay ? parseDelay(delay.args) : { up: 0, down: 0 };
      if (times) tracks.set(+a[0], { id: +a[0], operation: +a[3], mode: a[4], ...times });
    }
    if (node.key !== 'ip' || a[0] !== 'sla') continue;
    if (a[1] === 'schedule' && inRange(a[2], 1, 2147483647)) {
      const schedule = parseSchedule(a.slice(3));
      if (schedule) schedules.set(+a[2], schedule);
      continue;
    }
    if (!inRange(a[1], 1, 2147483647) || operations.size >= MAX_OPERATIONS) continue;
    const op: EchoConfig = { id: +a[1], frequency: 60, timeout: 5000, threshold: 5000, size: 28 };
    for (const c of node.children) {
      const [value, kind, source] = c.args;
      if (c.key === 'icmp-echo' && policyAddress(value)) {
        if (kind === 'source-interface' && source) op.sourcePort = source;
        else if (kind === 'source-ip' && policyAddress(source)) op.source = source;
        else if (kind) continue;
        op.target = value;
      }
      if (c.key === 'frequency' && inRange(value, 1, 604800)) op.frequency = +value;
      if (c.key === 'timeout' && inRange(value, 1, 60000)) op.timeout = +value;
      if (c.key === 'threshold' && inRange(value, 1, 60000)) op.threshold = +value;
      if (c.key === 'request-data-size' && inRange(value, 0, 1472)) op.size = +value;
    }
    operations.set(op.id, op);
  }
  for (const [id, schedule] of schedules) {
    const op = operations.get(id);
    if (op?.target && op.timeout <= op.frequency * 1000) op.schedule = schedule;
  }
  return { operations, tracks, interfaces };
}
