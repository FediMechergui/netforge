import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { AVAILABILITY_CASES, availabilityFrame, type AvailabilityReport } from '@netforge/engine/pure';
import { AvailabilityDiagram } from '../src/concept/availability/AvailabilityDiagram';
import { AvailabilityTool, reportForDownload } from '../src/concept/availability/AvailabilityTool';

const state = vi.hoisted(() => ({lab: {active: {name: ''}}, epoch: 1}));
vi.mock('../src/store/store', () => ({useStore: (read: (s: typeof state) => unknown) => read(state)}));
vi.mock('../src/bridge/client', () => ({engine: {}}));

describe('Availability comparison', () => {
  it('offers free exploration outside the lab, with no way to write or export a report', () => {
    state.lab.active.name = '';
    const html = renderToStaticMarkup(createElement(AvailabilityTool));
    expect(html).toContain('Explore freely');
    expect(html).toContain('Run comparison');
    expect(html).not.toContain('Save decision');
    expect(html).not.toContain('Export report');
  });
  it('starts the lab with no answer selected and names the time control', () => {
    state.lab.active.name = 'encor-availability-model';
    const html = renderToStaticMarkup(createElement(AvailabilityTool));
    expect(html).toContain('0 of 5 saved');
    expect(html).toContain('aria-label="Model second"');
    expect(html.match(/type="radio"/g)).toHaveLength(6);
    expect(html).not.toContain('checked=');
    expect(html).toContain('Run this comparison before saving.');
  });
  for (const study of AVAILABILITY_CASES) {
    it('describes each ' + study.id + ' event in words for both designs', () => {
      for (const second of study.checkpoints) for (const alternative of [true, false]) {
        const f = availabilityFrame(study.id, alternative, second);
        const html = renderToStaticMarkup(createElement(AvailabilityDiagram, {study, second, alternative}));
        expect(html).toContain('role="img"');
        expect(html).toContain('data-path="' + f.path + '"');
        expect(html).toContain(f.detail);
        expect(html).toContain(f.path === 'unsafe' ? 'Unsafe' : f.path === 'lost' ? 'Interrupted' : 'Delivered');
        expect(html).toContain(f.interconnect === 'down' && study.id === 'stack' ? 'Offline' : f.right);
      }
    });
  }
  it('preserves the saved decision, including a wrong answer, in an annotated report', () => {
    const report: AvailabilityReport = {format: 'netforge.availability/1', author: 'designer', at: 0, sha256: 'test',
      answers: [{id: 'stack', outcome: 0, reason: 1, second: 6, observed: availabilityFrame('stack', false, 6),
        compared: availabilityFrame('stack', true, 6)}]};
    const data = reportForDownload(report);
    expect(data.report).toEqual(report);
    expect(data.comparisons[0]?.selected).toEqual(AVAILABILITY_CASES[0]?.choices[0]);
    expect(data.comparisons[0]?.timeline[6]?.baseline).toEqual(report.answers[0]?.observed);
    expect(data.comparisons[0]?.timeline[6]?.alternative).toEqual(report.answers[0]?.compared);
  });
});
