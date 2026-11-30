import { describe, expect, it } from 'vitest';
import type { TableSnapshot } from '@netforge/engine';
import { learnedVoiceVlan } from '../src/desktop/apps/phone-voice';
import { device, port } from './canvas-fixtures';
const table = (name: TableSnapshot['name'], rows: TableSnapshot['rows']): TableSnapshot => ({ name, title: name, columns: [], rows });
describe('phone voice VLAN discovery', () => {
  it('uses uplink CDP before LLDP-MED and reports the neighbour', () => {
    const phone = device('phone', 0, 0, [port('Fa0', { group: 'uplink' }), port('Fa1')], { capabilities: ['host', 'switching', 'voice-endpoint'] });
    phone.tables.extra = [table('cdp-neighbours', [{ localPort: 'Fa1', voiceVlan: 99 }, { localPort: 'Fa0', voiceVlan: 150, deviceId: 'SW1' }]), table('lldp-neighbours', [{ localPort: 'Fa0', medVlan: 160, systemName: 'SW2' }])];
    expect(learnedVoiceVlan(phone)).toEqual({ vlan: 150, source: 'CDP', neighbor: 'SW1', port: 'Fa0' });
    phone.tables.extra.shift(); expect(learnedVoiceVlan(phone)?.source).toBe('LLDP-MED');
    phone.tables.extra = []; expect(learnedVoiceVlan(phone)).toBeUndefined();
  });
  it('does not treat a non-phone neighbour advertisement as a learned voice setting', () => {
    const pc = device('pc', 0, 0, [port('Gi0', { group: 'uplink' })]);
    pc.tables.extra = [table('cdp-neighbours', [{ localPort: 'Gi0', voiceVlan: 150 }])];
    expect(learnedVoiceVlan(pc)).toBeUndefined();
  });
});
