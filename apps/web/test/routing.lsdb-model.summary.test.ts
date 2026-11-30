import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { OspfLsaRow } from '@netforge/engine';
import { lsaBody, lsaDetail, lsaTypeLabel, deriveDeviceLsdb } from '../src/routing/lsdb-model';
import { LsaDetail } from '../src/routing/LsaDetail';
import { device, snapshot } from './canvas-fixtures';

const row = (type: 3 | 4): OspfLsaRow => ({ key: `0.0.0.1|${type}|${type === 3 ? '10.2.0.0' : '3.3.3.3'}|2.2.2.2`, scope: '0.0.0.1', type, lsid: type === 3 ? '10.2.0.0' : '3.3.3.3', advRouter: '2.2.2.2', mask: type === 3 ? '255.255.255.0' : '0.0.0.0', metric: 12, seq: 0x80000001, ageAtInstall: 0, checksum: 1, length: 28, options: 2, updatedAt: 0, installedAt: 0, self: false });
describe('inter-area LSA details', () => {
  it('labels and explains both summary kinds without interpreting an ASBR ID as a network', () => {
    expect(lsaTypeLabel(3)).toBe('Network summary'); expect(lsaTypeLabel(4)).toBe('ASBR summary');
    expect(lsaBody(row(3))).toMatchObject({ kind: 'summary', destination: '10.2.0.0/24', metric: 12, asbr: false });
    expect(lsaBody(row(4))).toMatchObject({ kind: 'summary', destination: '3.3.3.3', asbr: true });
  });
  it('keeps type 3 before type 4 in the database and renders their bodies', () => {
    const dev = device('r1', 0, 0, []);
    dev.tables.extra = [{ name: 'ospf-lsdb', title: 'LSDB', columns: [], rows: [{ ...row(4) }, { ...row(3) }] }];
    expect(deriveDeviceLsdb(dev).lsas.map((lsa) => lsa.type)).toEqual([3, 4]);
    const detail = lsaDetail(snapshot([dev]), 'r1', row(3).key, 0)!;
    expect(renderToStaticMarkup(createElement(LsaDetail, { detail }))).toContain('O IA');
  });
});
