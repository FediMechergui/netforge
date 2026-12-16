import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { OspfLsaRow } from '@netforge/engine';
import { lsaBody, lsaDetail, lsaTypeLabel, deriveDeviceLsdb, lsasOfArea, routersOfScope } from '../src/routing/lsdb-model';
import { LsaDetail } from '../src/routing/LsaDetail';
import { device, snapshot } from './canvas-fixtures';

const row = (type: 3 | 4): OspfLsaRow => ({ key: `0.0.0.1|${type}|${type === 3 ? '10.2.0.0' : '3.3.3.3'}|2.2.2.2`, scope: '0.0.0.1', type, lsid: type === 3 ? '10.2.0.0' : '3.3.3.3', advRouter: '2.2.2.2', mask: type === 3 ? '255.255.255.0' : '0.0.0.0', metric: 12, seq: 0x80000001, ageAtInstall: 0, checksum: 1, length: 28, options: 2, updatedAt: 0, installedAt: 0, self: false });
describe('inter-area LSA details', () => {
  it('labels and explains both summary kinds without interpreting an ASBR ID as a network', () => {
    expect(lsaTypeLabel(3)).toBe('Network summary'); expect(lsaTypeLabel(4)).toBe('ASBR summary');
    expect(lsaBody(row(3))).toMatchObject({ kind: 'summary', destination: '10.2.0.0/24', metric: 12, asbr: false });
    expect(lsaBody(row(4))).toMatchObject({ kind: 'summary', destination: '3.3.3.3', asbr: true });
  });
  it('separates the original NSSA advertisement from the translation at an area border', () => {
    const local = device('branch', 0, 0, []), border = device('border', 1, 0, []);
    const link = { port: 'Gi0/0', area: '0.0.0.1', areaType: 'nssa', routerId: '2.2.2.2', state: 'point-to-point' };
    const type7: OspfLsaRow = { ...row(3), type: 7, key: '0.0.0.1|7|10.2.0.0|2.2.2.2', options: 8, length: 36,
      external: { e2: true, forward: '10.30.12.1', tag: 230 } };
    const type5 = { ...type7, key: 'as|5|10.2.0.0|1.1.1.1', advRouter: '1.1.1.1', scope: 'as', type: 5, options: 2 };
    local.tables.extra = [
      { name: 'ospf-interfaces', title: 'Interfaces', columns: [], rows: [link] },
      { name: 'ospf-lsdb', title: 'LSDB', columns: [], rows: [{ ...type7 }] },
    ];
    border.tables.extra = [
      { name: 'ospf-interfaces', title: 'Interfaces', columns: [], rows: [{ ...link, routerId: '1.1.1.1' },
        { port: 'Gi0/1', area: '0.0.0.0', routerId: '1.1.1.1', state: 'point-to-point' }] },
      { name: 'ospf-lsdb', title: 'LSDB', columns: [], rows: [{ ...type7 }, type5] },
    ];
    const view = snapshot([local, border]), db = deriveDeviceLsdb(border);
    expect(lsasOfArea(db, link.area)).toEqual([type7]);
    expect(lsasOfArea(db, '0.0.0.0')).toEqual([type5]);
    expect(routersOfScope(view, 'as').map(r => r.id)).toEqual(['border']);
    expect(routersOfScope(view, link.area)).toHaveLength(2);
    expect(lsaTypeLabel(7)).toBe('NSSA external');
    expect(lsaBody(type7)).toMatchObject({ kind: 'external', metricType: 'N2', propagate: true, tag: 230, forward: '10.30.12.1' });
    const detail = lsaDetail(view, 'border', type7.key, 0)!;
    expect(renderToStaticMarkup(createElement(LsaDetail, { detail }))).toContain('P bit set');
    const closed = { ...detail, body: lsaBody({ ...type7, options: 0 }) };
    expect(renderToStaticMarkup(createElement(LsaDetail, { detail: closed }))).toContain('P bit clear');
  });

  it('keeps type 3 before type 4 in the database and renders their bodies', () => {
    const dev = device('r1', 0, 0, []);
    dev.tables.extra = [{ name: 'ospf-lsdb', title: 'LSDB', columns: [], rows: [{ ...row(4) }, { ...row(3) }] }];
    expect(deriveDeviceLsdb(dev).lsas.map((lsa) => lsa.type)).toEqual([3, 4]);
    const detail = lsaDetail(snapshot([dev]), 'r1', row(3).key, 0)!;
    expect(renderToStaticMarkup(createElement(LsaDetail, { detail }))).toContain('O IA');
  });
});
