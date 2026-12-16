import type { ConfigAst } from './config.js';
import type { SimTime } from './time.js';

export interface ArchiveVersion { number: number; url: string; size: number; matchesRunning: boolean }
export interface ConfigChangeView { op: 'set' | 'unset'; context: string; command: string }
export interface RecoveryView {
  path?: string;
  maximum: number;
  writeMemory: boolean;
  versions: ArchiveVersion[];
  startupMatches: boolean;
  pending?: { url: string; deadline: SimTime };
  comparison?: { left: string; right: string; changes: ConfigChangeView[]; total: number };
  history: { at: SimTime; action: 'saved' | 'compared' | 'replaced' | 'confirmed' | 'reverted' | 'expired' | 'refused'; url: string; baseline?: string; removed?: readonly string[] }[];
  lastError?: string;
}
/** A project save preserves a live deadline relative to the restored router's boot. */
export interface SavedRollback { url: string; before: string; remainingNs: number }
export interface RecoveryStore {
  checkpoint(now: number): SavedRollback | undefined;
  restoreOnBoot(change: SavedRollback): void;
  view(): RecoveryView | undefined;
  save(now: SimTime): { url: string } | { error: string };
  compare(left: string, right: string, before: string, after: string): NonNullable<RecoveryView['comparison']>;
  replace(url: string, target: ConfigAst | string, now: SimTime, minutes?: number): string | undefined;
  finish(action: 'confirm' | 'revert' | 'extend', now: SimTime, minutes?: number): string | undefined;
  expire(seq: number, now: SimTime): void;
}
