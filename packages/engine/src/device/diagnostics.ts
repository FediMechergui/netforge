/** Device-local ingress traces. Retain metadata only, independent of the PDU registry and trace ring. */
import type { DiagnosticsStore, DiagnosticsView, PacketCondition, PacketPath, PacketStep, ShowComparison, ShowSample } from '../contracts/diagnostics.js';
import type { DebugEvent, DropRule } from '../contracts/process.js';
import type { Pdu } from '../contracts/pdu.js';

const MAX_STEPS = 24;
const MAX_COMPARISONS = 8;
const busy = 'Stop the active capture before changing its settings.';

function subtract(a: string[], b: string[]) {
  const counts = new Map<string, number>();
  for (const item of b) counts.set(item, (counts.get(item) ?? 0) + 1);
  return a.filter(item => {
    const count = counts.get(item) ?? 0;
    if (!count) return true;
    counts.set(item, count - 1);
    return false;
  });
}

export class PacketDiagnostics implements DiagnosticsStore {
  active = false;
  private condition: PacketCondition = {};
  private limit = 16;
  private evicted = 0;
  private next = 1;
  private paths: PacketPath[] = [];
  private comparisons: ShowComparison[] = [];
  // A packet that returns to this router is a new visit. Never attach a later event to a completed visit.
  private current = new Map<number, PacketPath>();

  reset() {
    this.stop();
    this.clear();
    this.condition = {};
    this.limit = 16;
    this.comparisons = [];
  }

  clear() {
    this.paths = [];
    this.current.clear();
    this.evicted = 0;
    this.next = 1;
  }

  filter(change?: PacketCondition) {
    if (this.active) return busy;
    this.condition = change ? { ...this.condition, ...change } : {};
    return undefined;
  }

  resize(limit: number) {
    if (this.active) return busy;
    if (!Number.isInteger(limit) || limit < 1 || limit > 64) return 'Choose a packet count from 1 through 64.';
    this.limit = limit;
    this.trim();
    return undefined;
  }

  start() {
    if (!this.condition.source && !this.condition.ingress) return 'Set an IPv4 pair or ingress interface first.';
    if (this.active) return 'A capture is already running.';
    this.active = true;
    return undefined;
  }

  stop() {
    this.active = false;
    this.current.clear();
  }

  private trim() {
    while (this.paths.length > this.limit) {
      const first = this.paths.shift()!;
      if (this.current.get(first.pdu) === first) this.current.delete(first.pdu);
      this.evicted++;
    }
  }

  private append(path: PacketPath, step: PacketStep) {
    if (path.steps.length === MAX_STEPS) {
      path.truncated = true;
      path.steps.pop(); // Retain ingress, then the latest disposition.
    }
    path.steps.push({ ...step, detail: step.detail.slice(0, 320) });
  }

  observe(pdu: Pdu, step: PacketStep, rule?: DropRule) {
    if (!this.active) return;
    if (step.stage === 'receive') {
      this.current.delete(pdu.id);
      const want = this.condition;
      if (want.ingress && want.ingress !== step.port) return;
      const ip = pdu.layer('ipv4')?.fields;
      if (!ip || (want.source && (ip.src !== want.source || ip.dst !== want.destination))) return;
      const icmpType = ip.protocol === 1 ? pdu.layer('icmpv4')?.fields.type : undefined;
      const path: PacketPath = {
        number: this.next++, pdu: pdu.id, condition: { ...want },
        source: String(ip.src), destination: String(ip.dst), protocol: Number(ip.protocol),
        ...(typeof icmpType === 'number' ? { icmpType } : {}),
        ...(pdu.meta.parent === undefined ? {} : { parent: pdu.meta.parent }),
        ...(pdu.meta.triggeredBy === undefined ? {} : { triggeredBy: pdu.meta.triggeredBy }),
        steps: [],
      };
      this.paths.push(path);
      this.current.set(pdu.id, path);
      this.trim();
    }
    const path = this.current.get(pdu.id);
    if (!path) return;
    const ttl = pdu.layer('ipv4')?.fields.ttl;
    this.append(path, { ...step, ...(typeof ttl === 'number' ? { ttl } : {}),
      ...(rule?.list ? { list: rule.list, sequence: rule.seq } : {}) });
    if (step.stage !== 'receive') this.current.delete(pdu.id);
  }

  /** The console filter never edits the underlying debug stream or changes the process that emitted it. */
  permits(event: DebugEvent) {
    if (event.category !== 'ip packet' || (!this.condition.ingress && !this.condition.source)) return true;
    const pdu = event.data?.pdu;
    return this.active && typeof pdu === 'number' && this.current.has(pdu);
  }

  debug(event: DebugEvent) {
    if (!this.active || event.category !== 'ip packet') return;
    const data = event.data;
    if (!data || typeof data.pdu !== 'number') return;
    const path = this.current.get(data.pdu);
    if (!path) return;
    const base = { at: event.at, detail: event.message };
    if (typeof data.route === 'string' && typeof data.nextHop === 'string') {
      this.append(path, { ...base, stage: 'route', prefix: data.route, nextHop: data.nextHop, port: String(data.iface) });
    } else if (typeof data.list === 'string') {
      this.append(path, { ...base, stage: 'filter', list: data.list, port: String(data.iface ?? data.port) });
    } else if (event.message.startsWith('translating ')) {
      this.append(path, { ...base, stage: 'translate' });
    }
  }

  sample(sample: ShowSample, compare: boolean): ShowComparison | string {
    const index = this.comparisons.findIndex(c => c.before.command === sample.command);
    if (compare && index < 0) return 'Capture a baseline for this exact show command first.';
    const before = compare ? this.comparisons[index]!.before : sample;
    const entry: ShowComparison = { before,
      ...(compare ? { after: sample } : {}),
      removed: subtract(before.lines, sample.lines), added: subtract(sample.lines, before.lines),
    };
    if (index >= 0) this.comparisons.splice(index, 1);
    this.comparisons.push(entry);
    if (this.comparisons.length > MAX_COMPARISONS) this.comparisons.shift();
    return structuredClone(entry);
  }

  view(): DiagnosticsView | undefined {
    if (!this.active && !this.condition.source && !this.condition.ingress && !this.paths.length &&
        !this.comparisons.length && this.limit === 16) return;
    return structuredClone({ condition: this.condition, active: this.active, limit: this.limit,
      evicted: this.evicted, paths: this.paths, comparisons: this.comparisons });
  }
}
