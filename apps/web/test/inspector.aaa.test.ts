import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { AaaView } from '@netforge/engine';
import { AccessHistory, matchAccounting } from '../src/inspector/AccessEvidence';

function record(sequence: number, operation: 'Start' | 'Stop', session: string, peer = '10.41.2.1') {
  return {sequence, operation, session, user: 'observer', result: 'recorded', peer, at: sequence * 1e9};
}
const history = [record(1, 'Start', 'one'), record(2, 'Start', 'two'), record(3, 'Stop', 'two'),
  record(4, 'Stop', 'one', '10.41.2.5'), record(5, 'Stop', 'one'), record(6, 'Start', 'three')];
describe('RADIUS record inspector', () => {
  it('matches by session, account and peer even when two sessions overlap', () => {
    const pairs = matchAccounting(history);
    expect(pairs.get(5)).toBe('Paired with start #1 · 4.000 s');
    expect(pairs.get(3)).toBe('Paired with start #2 · 1.000 s');
    expect(pairs.get(4)).toBe('No matching start in history');
    expect(pairs.get(6)).toBe('No matching stop in history');
  });
  it('names all filter controls and keeps an unmatched record visible', () => {
    const state: AaaView = {enabled: false, methods: [], servers: [], clients: ['10.41.2.1'],
      accounting: false, timeout: 2, pending: 0, discarded: 0, history};
    const html = renderToStaticMarkup(createElement(AccessHistory, {state, name: 'AUTH'}));
    expect(html).toContain('aria-label="Filter by account"');
    expect(html).toContain('aria-label="Filter access records"');
    expect(html).toContain('No matching stop in history');
    expect(html).toContain('Export records');
  });
});
