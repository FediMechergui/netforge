import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {describe, expect, it, vi} from 'vitest';
import {OVERLAY_CASES, OVERLAY_LABS, traceOverlay, type OverlayReport} from '@netforge/engine/pure';
import {OverlayTool, overlayDownload} from '../src/concept/overlay/OverlayTool';
import {OverlayDiagram} from '../src/concept/overlay/OverlayDiagram';

const state = vi.hoisted(() => ({lab:{active:{name:''}}, epoch:1}));
vi.mock('../src/store/store', () => ({useStore:(read:(s:typeof state) => unknown) => read(state)}));
vi.mock('../src/bridge/client', () => ({engine:{}}));

for (const mode of ['overlay','fabric'] as const) describe(mode + ' explorer', () => {
  it('allows exploration without grading a different lab', () => {
    state.lab.active.name = OVERLAY_LABS[mode === 'fabric' ? 'overlay' : 'fabric'].name;
    const html = renderToStaticMarkup(createElement(OverlayTool,{mode}));
    expect(html).toContain('Run change');
    expect(html).not.toContain('Export report');
    expect(html).not.toContain('Save evidence');
  });
  it('starts with the reference, five cases and no saved answers', () => {
    state.lab.active.name = OVERLAY_LABS[mode].name;
    const html = renderToStaticMarkup(createElement(OverlayTool,{mode}));
    expect(html).toContain('0 of 5 saved');
    for (const c of OVERLAY_CASES[mode]) expect(html).toContain(c.label);
    expect(html).toContain('Observed value at step 1');
    expect(html.match(/type="radio"/g)).toHaveLength(3);
    expect(html).not.toContain('checked=');
  });
  it('describes every observed step including drops and tunnel fields', () => {
    for (const c of OVERLAY_CASES[mode]) for (const input of [c.before,c.after]) {
      const trace = traceOverlay(input);
      for (const step of trace.steps) {
        const html = renderToStaticMarkup(createElement(OverlayDiagram,{trace, step, playing:true}));
        expect(html).toContain(step.title);
        expect(html).toContain(step.field + ' · ' + step.value);
        expect(html).toContain('data-plane="' + step.plane + '"');
        if (step.value === 'DROP') expect(html).toContain('data-failed="true"');
        if (step.packet) expect(html).toContain('<dd>' + step.packet.udp + '</dd>');
        if (step.packet?.sgt) expect(html).toContain('<dd>' + step.packet.sgt + '</dd>');
      }
    }
  });
  it('exports the matching reference and changed paths with recorded explanations', () => {
    const c = OVERLAY_CASES[mode][2]!;
    const evidence = traceOverlay(c.after).steps.at(-1)!;
    const step = traceOverlay(c.after).steps.length - 1;
    const report: OverlayReport = {format:'netforge.overlay/1', mode, author:'designer', at:0, sha256:'example',
      answers:[{id:c.id, step, output:'DROP', reason:1, evidence}]};
    const data = overlayDownload(report);
    expect(data.traces[0]).toMatchObject({operation:step+1, output:'DROP', explanation:c.reasons[1]});
    expect(data.traces[0]?.reference.steps.at(-1)?.action).toBe('deliver');
    expect(data.traces[0]?.changed.steps[step]).toEqual(evidence);
  });
});
