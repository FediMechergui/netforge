import type { CliSessionView } from '@netforge/engine';
import type { KeyEventLike } from './line-editor';

/** Browsers report the physical Break key as Pause or Cancel depending on the keyboard. */
export function isBreakKey(event: KeyEventLike): boolean {
  return event.ctrlKey && !event.altKey && !event.metaKey
    && (event.key === 'Pause' || event.key === 'Break' || event.key === 'Cancel' || event.code === 'Pause');
}

export function canSendBreak(session: CliSessionView | undefined, reviewing: boolean): boolean {
  return !reviewing && session?.via === 'console' && session.grammar === 'nfos';
}
