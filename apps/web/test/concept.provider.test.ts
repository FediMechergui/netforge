import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {describe, expect, it, vi} from 'vitest';
import {PROVIDER_IDS, providerPair, type ProviderReport} from '@netforge/engine/pure';
import {ProviderTool, providerDownload} from '../src/concept/provider/ProviderTool';
import {ProviderDiagram} from '../src/concept/provider/ProviderDiagram';

const state = vi.hoisted(() => ({lab:{active:{name:''}}, epoch:1}));
vi.mock('../src/store/store', () => ({useStore: (read: (s: typeof state) => unknown) => read(state)}));
vi.mock('../src/bridge/client', () => ({engine:{}}));

describe('Provider label explorer', () => {
  it('allows free exploration without changing a different exercise', () => {
    state.lab.active.name = 'encor-availability-model';
    const html = renderToStaticMarkup(createElement(ProviderTool));
    expect(html).toContain('Run traces');
    expect(html).not.toContain('Export report');
    expect(html).not.toContain('Save evidence');
  });
  it('starts the lab without an answer and names each selectable operation', () => {
    state.lab.active.name = 'encor-provider-labels';
    const html = renderToStaticMarkup(createElement(ProviderTool));
    expect(html).toContain('0 of 6 saved');
    expect(html).toContain('aria-label="Step 3 at P2"');
    expect(html).toContain('Output of A at step 1');
    expect(html.match(/type="radio"/g)).toHaveLength(3);
    expect(html).not.toContain('checked=');
  });
  it('holds the final state of the shorter path and distinguishes drops from delivery', () => {
    for (const id of PROVIDER_IDS) {
      const [a,b] = providerPair(id);
      const html = renderToStaticMarkup(createElement(ProviderDiagram, {path:a,step:b.hops.length-1,playing:false,name:'A'}));
      expect(html).toContain(a.hops.at(-1)!.lookup);
      expect(html).toContain(a.hops.at(-1)!.next === null ? 'No output' : '500 B');
      if (a.hops.length < b.hops.length) expect(html).toContain('· End');
    }
  });
  it('includes the extra lookup, recorded step and explanation in an export', () => {
    const [a,b] = providerPair('pop');
    const report: ProviderReport = {format:'netforge.provider/1',author:'designer',at:0,sha256:'example',
      answers:[{id:'pop',step:2,output:'240',reason:2,evidence:[a.hops[2]!,b.hops[2]!]}]};
    const data = providerDownload(report);
    expect(data.traces[0]?.paths[1].hops).toHaveLength(5);
    expect(data.traces[0]).toMatchObject({operation:3,output:'240'});
    expect(data.traces[0]?.explanation).toContain('PE-E still needs');
  });
});
