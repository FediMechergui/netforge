import type { LabStatus, LabTrafficTrial } from '@netforge/engine';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { TrafficReport } from '../src/labs/TrafficReport';
import { trafficSummary } from '../src/labs/traffic';
import { store } from '../src/store/store';
import type { EngineBatch } from '../src/bridge/protocol';

const trial = (outcome: LabTrafficTrial['outcome'], workload: LabTrafficTrial['workload'] = 'red'): LabTrafficTrial =>
  ({ from: 'DESK', server: 'LIBRARY', workload, path: '/loans', outcome });
const check = (...trials: LabTrafficTrial[]): LabStatus => ({
  lab: 'def-capstone', checkedAt: 0, total: 100, score: 15,
  results: [{task: 'private', pass: false, points: 0, misconception: 'private-feedback',
    assertions: trials.map((trial, index) => ({trial, index, pass: false, detail: 'private-detail'}))}],
});

describe('Traffic report', () => {
  it('counts server arrivals independently of marks and treats missing observations as unknown', () => {
    const status = check(trial('served'), trial('reached'), trial('unverified'), trial('blocked'),
      trial('reached', 'service'), trial('served', 'service'), trial('blocked', 'service'));
    const data = trafficSummary(status);
    expect(data).toMatchObject({bluePoints: 15, redPoints: 2, drillTotal: 4, blocked: 1, serviceTotal: 3, served: 1, unverified: 1});
    expect(JSON.stringify(data)).not.toContain('private-');
    const html = renderToStaticMarkup(createElement(TrafficReport, {status}));
    expect(html).toContain('1 unverified');
    expect(html).toContain('1 of 4 drill requests blocked');
    expect(html).not.toContain('private-');
  });

  it('leaves ordinary labs alone and ignores a different lab’s baseline', () => {
    expect(renderToStaticMarkup(createElement(TrafficReport, {status: check()}))).toBe('');
    const status = check(trial('blocked'));
    const baseline = trafficSummary({...status, lab: 'different'})!;
    expect(renderToStaticMarkup(createElement(TrafficReport, {status, baseline}))).not.toContain('First check');
  });

  it('saves the first explicit check through automatic changes and discards it on reload', () => {
    const apply = (epoch: number, lab: LabStatus) => store.getState().applyBatch({
      epoch, now: 0, playing: false, rate: 1, effectiveRate: 1, dropped: 0, events: [], lab,
      snapshot: {now: 0, seed: 1, topologyVersion: 1, devices: [], links: [], inflight: [], sessions: [], pduCount: 0, pendingEvents: 0},
    } as EngineBatch);
    apply(970, check(trial('unverified')));
    expect(store.getState().lab.trafficBaseline).toBeUndefined();
    const first = check(trial('served'));
    store.getState().setLab({status: first, checking: false});
    const latest = check(trial('blocked'));
    apply(970, latest);
    store.getState().setLab({status: latest});
    expect(store.getState().lab.trafficBaseline).toEqual(trafficSummary(first));
    apply(971, latest);
    expect(store.getState().lab.trafficBaseline).toBeUndefined();
  });
});
