/** IPv4-owned IP SLA and enhanced object tracking. No wall clock or direct reads of another daemon. */
import type { Action, ProcessCtx } from '../contracts/process.js';
import type { ProbeResultEvent } from '../contracts/transport.js';
import { MS, SEC, type SimTime } from '../contracts/time.js';
import { readMonitors, type EchoConfig, type TrackConfig } from '../core/ip-sla.js';

type Sample = 'Pending' | 'OK' | 'OverThreshold' | 'Timeout' | 'Unreachable' | 'NoRoute' | 'NoSource' | 'Expired';
interface EchoRun {
  config: EchoConfig;
  token?: string;
  result: Sample;
  sent: number;
  successes: number;
  failures: number;
  startedAt?: SimTime;
  expiresAt?: SimTime;
  lastAt?: SimTime;
  nextAt?: SimTime;
  source?: string;
  rtt?: number;
}
interface Tracked {
  config: TrackConfig;
  up: boolean;
  changes: number;
  since: SimTime;
  pending?: { up: boolean; at: SimTime };
}
const runKey = (id: number) => 'sla:run:' + id;
const endKey = (id: number) => 'sla:end:' + id;
const delayKey = (id: number) => 'sla:delay:' + id;
const cancel = (key: string): Action => ({ type: 'cancelTimer', key });
const timer = (key: string, delay: SimTime, periodic = false): Action => ({ type: 'timer', key, delay, periodic });

export class IpSla {
  private serial = 0;
  private operations = new Map<number, EchoRun>();
  private objects = new Map<number, Tracked>();
  private interfaces = new Map<number, string>();

  isUp(ctx: Pick<ProcessCtx, 'ports'>, id: number): boolean {
    const object = this.objects.get(id);
    if (object) return object.up;
    const port = this.interfaces.get(id);
    return !!port && ctx.ports.get(port)?.operUp === true;
  }

  private stop(run: EchoRun, out: Action[]): void {
    out.push(cancel(runKey(run.config.id)), cancel(endKey(run.config.id)));
    if (run.token) out.push({ type: 'request', to: 'icmpv4', req: { kind: 'icmp.cancelProbe', owner: 'ipv4', token: run.token } });
    delete run.token;
    delete run.nextAt;
  }

  configure(ctx: ProcessCtx): Action[] {
    const out: Action[] = [];
    const { operations, tracks, interfaces } = readMonitors(ctx.config.root);
    this.interfaces = interfaces;
    for (const [id, previous] of this.operations) {
      if (JSON.stringify(previous.config) === JSON.stringify(operations.get(id))) continue;
      this.stop(previous, out);
      this.operations.delete(id);
    }
    for (const [id, config] of operations) {
      if (this.operations.has(id)) continue;
      const run: EchoRun = { config, result: 'Pending', sent: 0, successes: 0, failures: 0 };
      this.operations.set(id, run);
      if (!config.schedule) continue;
      const wait = config.schedule.startIn * SEC;
      run.nextAt = ctx.now + wait;
      out.push(timer(runKey(id), wait, wait > 0));
      if (config.schedule.life !== 'forever') {
        run.expiresAt = run.nextAt + config.schedule.life * SEC;
        out.push(timer(endKey(id), run.expiresAt - ctx.now, true));
      }
    }
    for (const [id, old] of this.objects) {
      const next = tracks.get(id);
      if (JSON.stringify(old.config) === JSON.stringify(next)) continue;
      if (old.pending) out.push(cancel(delayKey(id)));
      if (next && next.operation === old.config.operation && next.mode === old.config.mode) {
        old.config = next;
        delete old.pending;
      } else {
        if (old.up) this.publish(ctx, old, false, out);
        this.objects.delete(id);
      }
    }
    for (const [id, config] of tracks) {
      if (!this.objects.has(id)) this.objects.set(id, { config, up: false, changes: 0, since: ctx.now });
    }
    this.refresh(ctx, out);
    return out;
  }

  private publish(ctx: ProcessCtx, object: Tracked, up: boolean, out: Action[]): void {
    object.up = up;
    object.changes++;
    object.since = ctx.now;
    delete object.pending;
    const id = object.config.id;
    ctx.debug('ip routing', 'Track ' + id + (up ? ' Up' : ' Down') + ' from IP SLA ' + object.config.operation, { id, up });
    if (ctx.model.processes.includes('hsrp')) out.push({ type: 'event', to: 'hsrp', ev: { kind: 'ext.track.changed', id, up } });
  }

  private refresh(ctx: ProcessCtx, out: Action[]): void {
    for (const object of this.objects.values()) {
      const t = object.config;
      const code = this.operations.get(t.operation)?.result;
      const up = code === 'OK' || (t.mode === 'reachability' && code === 'OverThreshold');
      if (up === object.up) {
        if (object.pending) out.push(cancel(delayKey(t.id)));
        delete object.pending;
      } else if (object.pending) {
        // More samples of the same outcome must not restart the hold timer.
        if (ctx.now >= object.pending.at) this.publish(ctx, object, up, out);
      } else {
        const delay = (up ? t.up : t.down) * SEC;
        if (!delay) this.publish(ctx, object, up, out);
        else {
          object.pending = { up, at: ctx.now + delay };
          out.push(timer(delayKey(t.id), delay));
        }
      }
    }
  }

  private complete(ctx: ProcessCtx, run: EchoRun, result: Sample, rtt?: SimTime): Action[] {
    const out: Action[] = [];
    delete run.token;
    run.result = result;
    run.lastAt = ctx.now;
    if (rtt !== undefined) { run.rtt = rtt; run.successes++; }
    else { delete run.rtt; run.failures++; }
    const id = run.config.id;
    ctx.debug('ip routing', 'IP SLA ' + id + ' ' + result, { id, target: run.config.target, sent: run.sent });
    const next = Math.max(ctx.now, run.startedAt! + run.config.frequency * SEC);
    if (run.expiresAt === undefined || next < run.expiresAt) {
      run.nextAt = next;
      out.push(timer(runKey(id), next - ctx.now, true));
    }
    this.refresh(ctx, out);
    return out;
  }

  timer(ctx: ProcessCtx, key: string): Action[] {
    const [, kind, raw] = key.split(':');
    const out: Action[] = [];
    if (kind === 'delay') { this.refresh(ctx, out); return out; }
    const run = this.operations.get(Number(raw));
    if (!run?.config.schedule || !run.config.target) return [];
    if (kind === 'end' || (run.expiresAt !== undefined && ctx.now >= run.expiresAt)) {
      this.stop(run, out);
      run.result = 'Expired';
      this.refresh(ctx, out);
      return out;
    }
    if (kind !== 'run' || run.token || run.nextAt !== ctx.now) return [];
    const c = run.config, target = run.config.target;
    run.startedAt = ctx.now;
    run.sent++;
    delete run.nextAt;
    delete run.source;
    const port = c.sourcePort ?? (c.source ? ctx.ownAddress(c.source) : undefined);
    if (c.sourcePort || c.source) {
      const p = port !== undefined ? ctx.ports.get(port) : undefined;
      if (!p?.operUp || !p.l3.ipv4 || (c.source && c.source !== p.l3.ipv4.address)) return this.complete(ctx, run, 'NoSource');
      run.source = p.l3.ipv4.address;
    } else {
      const automatic = ctx.sourceFor(target);
      if (!automatic) return this.complete(ctx, run, 'NoRoute');
      run.source = automatic.address;
    }
    run.token = 'sla-' + c.id + '-' + ++this.serial;
    return [{ type: 'request', to: 'icmpv4', req: { kind: 'icmp.probe', token: run.token, target, owner: 'ipv4',
      ttl: 255, source: run.source, timeoutNs: c.timeout * MS, sizeBytes: c.size + 28 } }];
  }

  result(ctx: ProcessCtx, event: ProbeResultEvent): Action[] {
    const run = this.operations.get(Number(event.token.split('-')[1]));
    if (!run || run.token !== event.token) return [];
    if (event.outcome === 'reply' && event.from === run.config.target) {
      const elapsed = ctx.now - event.sentAt;
      return this.complete(ctx, run, elapsed > run.config.threshold * MS ? 'OverThreshold' : 'OK', elapsed);
    }
    return this.complete(ctx, run, event.outcome === 'timeout' ? 'Timeout' : event.outcome === 'no-route' ? 'NoRoute' : 'Unreachable');
  }

  snapshot() {
    const operations = Object.fromEntries([...this.operations].map(([id, r]) => [id, {
      ...r.config, status: !r.config.schedule ? 'Inactive' : r.result === 'Expired' ? 'Expired' : r.sent ? 'Running' : 'Scheduled',
      result: r.result, sent: r.sent, successes: r.successes, failures: r.failures, pending: !!r.token,
      ...(r.rtt === undefined ? {} : { rttMs: Math.round(r.rtt / 1000) / 1000 }),
      ...(r.source ? { lastSource: r.source } : {}), ...(r.lastAt === undefined ? {} : { lastAt: r.lastAt }),
      ...(r.nextAt === undefined ? {} : { nextAt: r.nextAt }),
      ...(r.expiresAt === undefined ? {} : { expiresAt: r.expiresAt }),
    }]));
    const tracks = Object.fromEntries([...this.objects].map(([id, t]) => [id, {
      ...t.config, status: t.up ? 'Up' : 'Down', since: t.since, changes: t.changes,
      ...(t.pending ? { pending: t.pending.up ? 'Up' : 'Down', due: t.pending.at } : {}),
    }]));
    return { operations, tracks };
  }

  get configured(): boolean { return this.operations.size > 0 || this.objects.size > 0; }
}

export type MonitorSnapshot = ReturnType<IpSla['snapshot']>;
