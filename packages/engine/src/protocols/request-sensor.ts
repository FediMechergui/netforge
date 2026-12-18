import { SEC } from '../contracts/time.js';
import type { SensorFinding, WebDecision, ZonePair } from '../contracts/zones.js';

/**
 * Deterministic sensor for the simulator's single-message HTTP fixtures. A marker
 * is an exercise label, never executable content. Retain neither headers nor bodies.
 */
export class RequestSensor {
  private readonly counts = new Map<string, number[]>();
  private readonly seen = new Map<string, SensorFinding | undefined>();

  clear(): void {
    this.counts.clear();
    this.seen.clear();
  }

  check(pair: ZonePair, request: WebDecision, headers: string, now: number, source: string, destination: string,
    segment: string): SensorFinding | undefined {
    const mode = pair.sensor;
    if (!mode || !pair.signatures?.length || request.application === 'unknown') return;
    const keys = headers.split('\n').filter(s => /^x-lab-tag:/i.test(s));
    const value = keys.length === 1 ? keys[0]!.slice(10).trim() : '';
    const message = JSON.stringify([pair.name, source, destination, segment, request.method, request.path]);
    if (this.seen.has(message)) return this.seen.get(message);
    let finding: SensorFinding | undefined;
    for (const rule of pair.signatures) {
      if (rule.method !== 'any' && rule.method !== request.method) continue;
      if (rule.path !== 'any' && rule.path !== request.path) continue;
      if (rule.tag !== 'any' && rule.tag !== value) continue;
      let count = 1;
      const window = rule.threshold;
      if (window) {
        const key = JSON.stringify([pair.name, rule.seq, source, destination]);
        const hits = (this.counts.get(key) ?? []).filter(t => t > now - window.seconds * SEC);
        hits.push(now);
        this.counts.delete(key);
        if (this.counts.size >= 512) this.counts.delete(this.counts.keys().next().value!);
        this.counts.set(key, hits.slice(-window.count));
        count = Math.min(hits.length, window.count);
        if (count < window.count) continue;
      }
      finding = {seq: rule.seq, mode, requested: rule.action, action: mode === 'inline' ? rule.action : 'alert',
        count, ...(window ? {seconds: window.seconds} : {})};
      break;
    }
    // Cache even unmatched messages so a transport retry cannot inflate a frequency window.
    if (this.seen.size >= 1024) this.seen.delete(this.seen.keys().next().value!);
    this.seen.set(message, finding);
    return finding;
  }
}
