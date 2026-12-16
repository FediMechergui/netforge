/** A device's volatile transaction and bounded audit. Saved configuration versions live on the selected volume. */
import type { DeviceRuntime } from '../contracts/device.js';
import type { Scheduler } from '../contracts/events.js';
import type { ConfigAst } from '../contracts/config.js';
import type { ArchiveVersion, RecoveryStore, RecoveryView, SavedRollback } from '../contracts/recovery.js';
import { SEC } from '../contracts/time.js';
import { parseConfigText } from '../cli/config-ast.js';
import { maskSecretTokens } from '../cli/config-rules.js';

const marker = (url: string) => '! NetForge archive ' + url + '\n';

export function archivePrefix(raw: string) {
  const match = /^(flash|usbflash0):([A-Za-z0-9_][A-Za-z0-9_.-]{0,95})$/.exec(raw);
  if (!match) return undefined;
  return { fs: match[1] as 'flash' | 'usbflash0', prefix: match[2]! };
}

/** Device boot creates port sections before saved sections. File order can differ without a hardware change.
 * Keep shared interfaces at the front of both scratch trees so unrelated additions never recreate a port.
 * Child order, including ordered access rules, is preserved. */
function changesBetween(before: string, after: string) {
  const source = parseConfigText(before), target = parseConfigText(after);
  const ports = (tree: ConfigAst) => tree.root.children.filter(n => n.key === 'interface').map(n => n.args[0]);
  const next = new Set(ports(target));
  const common = new Set(ports(source).filter(id => next.has(id)));
  for (const tree of [source, target]) {
    const children = tree.root.children;
    const fixed = children.filter(n => n.key === 'interface' && common.has(n.args[0]));
    fixed.sort((a, b) => a.args[0]! < b.args[0]! ? -1 : a.args[0] === b.args[0] ? 0 : 1);
    const unchanged = new Set(fixed);
    tree.root.children = [...fixed, ...children.filter(n => !unchanged.has(n))];
  }
  return source.diffTree(target);
}

/** Apply only config-tree deltas. Run the identical operation on the isolated validation device first. */
export function applyReplacement(dev: DeviceRuntime, target: ConfigAst): boolean {
  const changes = changesBetween(dev.running.render(), target.render());
  if (changes.length > 4096) return false;
  for (const change of changes) {
    if (!dev.applyConfigLine(change.context, change.line, change.op === 'unset').ok) return false;
  }
  return dev.running.render() === target.render();
}

interface Pending { before: ConfigAst; url: string; deadline: number; seq: number }

export class ConfigurationRecovery implements RecoveryStore {
  private history: RecoveryView['history'] = [];
  private comparison?: RecoveryView['comparison'];
  private pending?: Pending;
  private resume?: SavedRollback;
  private lastError?: string;

  constructor(private dev: DeviceRuntime, private scheduler: Scheduler) {}

  checkpoint(now: number): SavedRollback | undefined {
    if (this.resume) return { ...this.resume };
    const current = this.pending;
    return current && { url: current.url, before: current.before.render(), remainingNs: Math.max(0, current.deadline - now) };
  }

  restoreOnBoot(change: SavedRollback) {
    this.resume = { ...change };
  }

  booted(now: number, parse: (text: string) => ConfigAst) {
    const resume = this.resume;
    this.resume = undefined;
    if (!resume) return;
    const deadline = now + resume.remainingNs;
    const seq = this.scheduler.schedule(deadline, { kind: 'configRevert', device: this.dev.id });
    this.pending = { before: parse(resume.before), deadline, seq, url: resume.url };
  }

  reset() {
    this.resume = undefined;
    if (this.pending) this.scheduler.cancel(this.pending.seq);
    this.pending = undefined;
    this.history = [];
    this.comparison = undefined;
    this.lastError = undefined;
  }

  private settings() {
    const section = this.dev.running.root.children.find(n => n.key === 'archive');
    const setting = (name: string) => section?.children.find(n => n.key === name);
    const path = setting('path')?.args[0];
    const limit = Number(setting('maximum')?.args[0]);
    return {
      path, maximum: Number.isInteger(limit) && limit >= 1 && limit <= 14 ? limit : 10,
      writeMemory: !!setting('write-memory'),
    };
  }

  private record(action: RecoveryView['history'][number]['action'], url: string, at: number, error?: string) {
    this.history.push({ action, url, at });
    if (this.history.length > 32) this.history.shift();
    this.lastError = error;
    return error;
  }

  private versions(path: string): ArchiveVersion[] {
    const destination = archivePrefix(path);
    if (!destination) return [];
    const { fs, prefix } = destination;
    const running = this.dev.running.render();
    const result: ArchiveVersion[] = [];
    for (const meta of this.dev.files?.(fs) ?? []) {
      if (!meta.path.startsWith(prefix + '-')) continue;
      const suffix = meta.path.slice(prefix.length + 1);
      if (!/^[1-9]\d{0,8}$/.test(suffix)) continue;
      const url = fs + ':' + meta.path;
      const content = this.dev.readFile?.(fs, meta.path)?.content;
      // Never rotate a user's ordinary file simply because the name has a numeric suffix.
      if (!content?.startsWith(marker(url))) continue;
      result.push({ url, number: Number(suffix), size: meta.size, matchesRunning: content === marker(url) + running });
    }
    return result.sort((a, b) => a.number - b.number);
  }

  view(): RecoveryView | undefined {
    const settings = this.settings();
    if (!settings.path && !this.comparison && !this.history.length && !this.pending) return;
    const pending = this.pending;
    return {
      ...settings, versions: settings.path ? this.versions(settings.path) : [],
      history: this.history.map(item => ({ ...item, ...(item.removed ? { removed: item.removed.slice() } : {}) })),
      startupMatches: this.dev.startup?.render() === this.dev.running.render(),
      ...(this.comparison ? { comparison: { ...this.comparison, changes: this.comparison.changes.map(c => ({ ...c })) } } : {}),
      ...(pending ? { pending: { url: pending.url, deadline: pending.deadline } } : {}),
      ...(this.lastError ? { lastError: this.lastError } : {}),
    };
  }

  save(now: number) {
    const { path, maximum } = this.settings();
    const destination = path && archivePrefix(path);
    if (!destination || !path) return { error: 'Configure an archive path on flash: or usbflash0: first.' };
    const { fs, prefix } = destination;
    const existing = this.versions(path);
    let next = (existing.at(-1)?.number ?? 0) + 1;
    while (this.dev.readFile?.(fs, prefix + '-' + next)) next++;
    if (next > 999999999) return { error: 'Archive numbering exhausted. Choose a different prefix.' };
    const name = prefix + '-' + next;
    const url = fs + ':' + name;
    const content = marker(url) + this.dev.running.render();
    this.dev.applyActions('sim', [{ type: 'storage', op: 'write', fs, path: name, file: { content } }], now);
    if (this.dev.readFile?.(fs, name)?.content !== content) {
      const error = 'Archive write failed. Check available space, file size and file count.';
      this.record('refused', url, now, error);
      return { error };
    }
    // Persist and verify the new version before expiring any older one.
    for (const old of existing.slice(0, Math.max(0, existing.length + 1 - maximum))) {
      this.dev.applyActions('sim', [{ type: 'storage', op: 'delete', fs, path: prefix + '-' + old.number }], now);
    }
    this.record('saved', url, now);
    return { url };
  }

  onWriteMemory(now: number) {
    if (this.settings().writeMemory) this.save(now);
  }

  compare(left: string, right: string, before: string, after: string) {
    const changes = changesBetween(before, after);
    this.comparison = { left, right, total: changes.length,
      changes: changes.slice(0, 128).map(c => ({
        op: c.op, context: c.context.map((line, i) => maskSecretTokens(c.context.slice(0, i), line).join(' ')).join(' / '),
        command: maskSecretTokens(c.context, c.line).join(' '),
      })) };
    if (changes.length && left === 'running-config') {
      this.record('compared', right, this.scheduler.now);
      const entry = this.history.at(-1)!;
      const path = this.settings().path;
      const baseline = path && this.versions(path).find(v => v.matchesRunning);
      if (baseline) entry.baseline = baseline.url;
      entry.removed = this.comparison.changes.filter(c => c.op === 'unset' && !c.context).slice(0, 16).map(c => c.command);
    }
    return this.comparison;
  }

  private arm(url: string, before: ConfigAst, now: number, minutes: number) {
    const deadline = now + minutes * 60 * SEC;
    const seq = this.scheduler.schedule(deadline, { kind: 'configRevert', device: this.dev.id });
    this.pending = { before, url, deadline, seq };
  }

  replace(url: string, target: ConfigAst | string, now: number, minutes?: number) {
    if (this.pending) return 'Confirm or revert the pending replacement first.';
    if (typeof target === 'string') return this.record('refused', url, now, target);
    const before = this.dev.running.clone();
    if (before.render() === target.render()) return 'The target already matches the running configuration.';
    if (!applyReplacement(this.dev, target)) {
      const restored = applyReplacement(this.dev, before);
      return this.record('refused', url, now, restored ? 'Replacement failed. Previous configuration restored.' : 'Rollback failed. Check the running configuration.');
    }
    if (minutes !== undefined) this.arm(url, before, now, minutes);
    return this.record('replaced', url, now);
  }

  finish(action: 'confirm' | 'revert' | 'extend', now: number, minutes?: number) {
    const change = this.pending;
    if (!change) return 'No timed replacement is pending.';
    this.scheduler.cancel(change.seq);
    this.pending = undefined;
    if (action === 'extend') {
      this.arm(change.url, change.before, now, minutes!);
      return;
    }
    if (action === 'confirm') return this.record('confirmed', change.url, now);
    return this.rollback(change, now, 'reverted');
  }

  private rollback(change: Pending, now: number, action: 'reverted' | 'expired') {
    const restored = applyReplacement(this.dev, change.before);
    return restored ? this.record(action, change.url, now) :
      this.record('refused', change.url, now, 'Rollback failed. Check the running configuration.');
  }

  expire(seq: number, now: number) {
    const change = this.pending;
    if (change?.seq !== seq) return;
    this.pending = undefined;
    this.dev.applyActions('sim', [], now);
    this.rollback(change, now, 'expired');
  }
}
