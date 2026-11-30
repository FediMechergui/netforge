import { describe, expect, it } from 'vitest';
import type { DeviceSnapshot, TableSnapshot } from '@netforge/engine';
import { buildOspfOverlay, deriveDeviceOspf, deriveDeviceOspf6 } from '../src/canvas/overlays/ospf-model';
import { ospfDeviceFacts } from '../src/canvas/ospf';
import { sanitizePersistedUi } from '../src/store/persist';
import { device, port, snapshot } from './canvas-fixtures';
const table = (name: TableSnapshot['name'], rows: TableSnapshot['rows']): TableSnapshot => ({ name, title: name, columns: [], rows });
function router(): DeviceSnapshot {
  const d = device('r', 0, 0, [port('Gi0'), port('Gi1')]);
  d.tables.extra = [table('ospf-interfaces', [
    { port: 'Gi0', routerId: '1.1.1.1', area: '0.0.0.0', state: 'point-to-point', networkType: 'point-to-point', cost: 1, stateSince: 0 },
    { port: 'Gi1', routerId: '1.1.1.1', area: '0.0.0.1', state: 'point-to-point', networkType: 'point-to-point', cost: 2, stateSince: 0 },
  ]), table('ospf6-interfaces', [{ port: 'Gi0', routerId: '6.6.6.6', area: '0.0.0.6', state: 'point-to-point', type: 'point-to-point', cost: 6, updatedAt: 0 }]), table('ospf6-neighbors', [{ port: 'Gi0', routerId: '2.2.2.2', state: 'full' }])];
  d.processes = [{ process: 'ospfv3', state: { process: { routerId: '6.6.6.6' } } }]; return d;
}
describe('OSPF address families and area-border marks', () => {
  it('requires an active backbone and retains the ABR mark when filtering to one area', () => {
    const d = router();
    const model = buildOspfOverlay(snapshot([d]), { now: 0, area: '0.0.0.1' });
    expect(model.abrs).toEqual(['r']); expect(ospfDeviceFacts(model).get('r')?.short).toContain('ABR');
    d.tables.extra![0]!.rows[0]!['state'] = 'down';
    expect(deriveDeviceOspf(d).abr).toBeUndefined();
    d.tables.extra![0]!.rows[0]!['state'] = 'point-to-point'; d.tables.extra![0]!.rows[0]!['area'] = '0.0.0.2';
    expect(deriveDeviceOspf(d).abr).toBeUndefined();
  });
  it('uses independent OSPFv3 interfaces, neighbour counts and router identity', () => {
    const d = router(), v6 = deriveDeviceOspf6(d);
    expect(v6.routerId).toBe('6.6.6.6'); expect(v6.interfaces.get('Gi0')).toMatchObject({ cost: 6, neighbors: 1, adjacent: 1 });
    const model = buildOspfOverlay(snapshot([d]), { now: 0, family: 6 });
    expect(model.areas).toEqual(['0.0.0.6']); expect(model.abrs).toEqual([]); expect(ospfDeviceFacts(model).get('r')?.text).toContain('OSPFv3');
  });
  it('restores only supported persisted families and defaults older records to IPv4', () => {
    expect(sanitizePersistedUi({ topoOverlays: { ospfFamily: 6 } }).topoOverlays.ospfFamily).toBe(6);
    expect(sanitizePersistedUi({ topoOverlays: { ospfFamily: 7 } }).topoOverlays.ospfFamily).toBe(4);
    expect(sanitizePersistedUi({}).topoOverlays.ospfFamily).toBe(4);
  });
});
