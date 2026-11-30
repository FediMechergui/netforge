import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { createSimulation } from '@netforge/engine';
import { ccna3RestconfChange, RESTCONF_LAB_SECRET } from '../../../packages/engine/src/sim/scenarios/ccna3/automation';
vi.mock('../src/bridge/client', () => ({ engine: {} }));
vi.mock('../src/store/store', () => ({ useStore: () => undefined }));
import { ApiResponseView, DEFAULT_API_FORM, apiRequestOf, apiResponseOf } from '../src/desktop/apps/ApiClientApp';

describe('API client on lesson 38', () => {
  it('reads and changes a VLAN through the GUI request path and displays the real response', () => {
    const sim = createSimulation({ seed: 2738 }); sim.loadTopology(ccna3RestconfChange.build()); sim.runFor(100_000_000_000);
    const pc = sim.snapshot().devices.find((d) => d.name === 'PC1')!.id;
    const url = 'https://10.0.99.13/restconf/data/nf-native:native/vlan/vlan-list=30';
    const form = { ...DEFAULT_API_FORM, url, auth: 'basic' as const, user: 'admin', password: RESTCONF_LAB_SECRET, method: 'PUT' as const, headers: 'Content-Type: application/yang-data+json', body: '{"nf-native:vlan-list":[{"id":30,"name":"VOICE"}]}' };
    const token = sim.hostRequest(pc, apiRequestOf(form)).requestId; sim.runFor(5_000_000_000);
    expect(apiResponseOf(sim.snapshot().devices.find((d) => d.id === pc)!, token)?.status).toBe(201);
    const get = sim.hostRequest(pc, apiRequestOf({ ...form, method: 'GET', body: '' })).requestId; sim.runFor(5_000_000_000);
    const response = apiResponseOf(sim.snapshot().devices.find((d) => d.id === pc)!, get)!;
    expect(response.status).toBe(200); expect(response.body).toContain('VOICE');
    expect(renderToStaticMarkup(createElement(ApiResponseView, { response }))).toContain('VOICE');
  });
});
