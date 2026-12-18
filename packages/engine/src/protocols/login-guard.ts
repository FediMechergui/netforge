/** Finite, device-wide failure window for simulated remote logins. */
import { isIpv4 } from '../contracts/addr.js';
import type { ProcessCtx } from '../contracts/process.js';
import { SEC } from '../contracts/time.js';
import { readAcls, evaluateAcl } from '../core/acl.js';
import { readTimeRanges } from '../core/time-range.js';

interface Policy { block: number; attempts: number; window: number; except?: string }
export interface LoginGuardView extends Policy {
  quiet: boolean;
  remaining: number;
  failures: number;
  refused: number;
  blocks: number;
}

export class LoginGuard {
  private policy?: Policy;
  private times: number[] = [];
  private until = 0;
  private blocks = 0;
  private refused = 0;
  private clock?: () => number;

  configure(ctx: ProcessCtx) {
    const entries = ctx.config.root.children.filter(n => n.key === 'login');
    const t = entries.find(n => n.args[0] === 'block-for')?.args;
    const except = entries.find(n => n.args[0] === 'quiet-mode' && n.args[1] === 'access-class')?.args[2];
    const block = Number(t?.[1]), attempts = Number(t?.[3]), window = Number(t?.[5]);
    if (!t || t[2] !== 'attempts' || t[4] !== 'within' ||
        ![block, attempts, window].every(n => Number.isInteger(n) && n > 0 && n <= 65535) || attempts > 256) {
      this.policy = undefined;
      this.until = this.refused = this.blocks = 0;
      this.times = [];
      this.clock = undefined;
      return;
    }
    if (this.policy?.block !== block || this.policy?.attempts !== attempts || this.policy?.window !== window) {
      this.times = [];
      this.until = 0;
    }
    this.policy = {block: block, attempts: attempts, window: window, ...(except && {except})};
    this.clock = () => ctx.snapshotTime ?? ctx.now;
  }

  failure(now: number, reason: string) {
    const p = this.policy;
    if (!p || now < this.until || !['bad password', 'unknown user', 'local credentials rejected',
      'RADIUS rejected the login'].includes(reason)) return false;
    this.times = this.times.filter(at => at > now - p.window * SEC);
    this.times.push(now);
    if (this.times.length < p.attempts) return false;
    this.until = now + p.block * SEC;
    this.times = [];
    this.blocks++;
    return true;
  }

  deny(ctx: ProcessCtx, conn: {peer: string; local: string; peerPort: number; localPort: number}) {
    if (!this.policy || ctx.now >= this.until) return false;
    const {peer, local, peerPort, localPort} = conn;
    if (this.policy.except && isIpv4(peer) && isIpv4(local)) {
      const list = readAcls(ctx.config).get(this.policy.except);
      if (list && evaluateAcl(list, {family: 4, proto: 6, src: peer, dst: local, srcPort: peerPort, dstPort: localPort},
        {clock: ctx.clock(), timeRanges: readTimeRanges(ctx.config)}).action === 'permit') return false;
    }
    this.refused++;
    return true;
  }

  view(): LoginGuardView | undefined {
    if (!this.policy || !this.clock) return;
    const now = this.clock(), p = this.policy;
    return {...p, quiet: now < this.until, remaining: Math.max(0, Math.ceil((this.until - now) / SEC)),
      failures: this.times.filter(t => t > now - p.window * SEC).length, refused: this.refused, blocks: this.blocks};
  }
}
