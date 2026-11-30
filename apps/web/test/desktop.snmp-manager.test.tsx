import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DeviceSnapshot } from '@netforge/engine';
const state = vi.hoisted(() => ({} as Record<string, unknown>));
vi.mock('../src/bridge/client', () => ({ engine: { hostRequest: vi.fn(), configure: vi.fn() } }));
vi.mock('../src/store/store', () => ({ useStore: (select: (s: Record<string, unknown>) => unknown) => select(state) }));
import { SnmpManagerApp, SnmpResultTable, DEFAULT_SNMP_FORM, snmpRequestOf, snmpValueLabel } from '../src/desktop/apps/SnmpManagerApp';
import { device, snapshot } from './canvas-fixtures';

beforeEach(() => { state['epoch'] = 1; state['timeline'] = { review: null }; });
describe('SNMP manager desktop', () => {
  it('sends typed operations, bounds bulk and integer values, and preserves intentional text spaces', () => {
    expect(snmpRequestOf({ ...DEFAULT_SNMP_FORM, target: ' 10.0.0.1 ' })).toMatchObject({ app: 'snmp', version: '2c', op: 'get', target: '10.0.0.1' });
    expect(snmpRequestOf({ ...DEFAULT_SNMP_FORM, target: 'router.lab', op: 'set', value: ' Ops ' }).value).toEqual({ type: 'octets', value: ' Ops ' });
    for (const patch of [{ oid: 'bad' }, { community: '' }, { op: 'getbulk' as const, maxRepetitions: '33' }, { op: 'set' as const, valueType: 'integer' as const, value: '1.5' }, { op: 'set' as const, valueType: 'counter64' as const, value: '18446744073709551616' }]) expect(() => snmpRequestOf({ ...DEFAULT_SNMP_FORM, target: '10.0.0.1', ...patch })).toThrow();
    expect(snmpRequestOf({ ...DEFAULT_SNMP_FORM, target: '10.0.0.1', op: 'set', valueType: 'counter64', value: '18446744073709551615' }).value).toEqual({ type: 'counter64', value: '18446744073709551615' });
  });
  it('shows typed values, exceptions and errors as text', () => {
    expect(snmpValueLabel('1.3.6.1.2.1.2.2.1.6.1', { type: 'octets', value: '\x00\x12\x34\x56\x78\xff' })).toBe('00:12:34:56:78:ff');
    expect(snmpValueLabel('1.3.6.1.2.1.2.2.1.7.1', { type: 'integer', value: 2 })).toContain('down');
    const html = renderToStaticMarkup(createElement(SnmpResultTable, { result: { kind: 'snmp.result', token: 'r_1', ok: false, error: 'noAccess', errorIndex: 1, varbinds: [{ oid: '1.2.3', value: { type: 'octets', value: '<script>bad</script>' } }, { oid: '1.2.4', value: { type: 'noSuchObject' } }] } }));
    expect(html).toContain('noAccess'); expect(html).toContain('Varbind 1'); expect(html).toContain('noSuchObject'); expect(html).not.toContain('<script>');
  });
  it('builds v3 security levels without leaking unused community or credentials into the request', () => {
    const form = { ...DEFAULT_SNMP_FORM, version: '3' as const, target: '10.0.0.1', userName: 'monitor', authKey: 'auth-secret', privKey: 'priv-secret' };
    expect(snmpRequestOf(form)).toMatchObject({ version: '3', user: { name: 'monitor', level: 'authPriv', authProto: 'md5', authKey: 'auth-secret', privKey: 'priv-secret' } });
    expect(snmpRequestOf(form)).not.toHaveProperty('community');
    expect(snmpRequestOf({ ...form, level: 'noAuthNoPriv' }).user).toEqual({ name: 'monitor', level: 'noAuthNoPriv' });
    expect(snmpRequestOf({ ...form, level: 'authNoPriv', authProto: 'sha' }).user).not.toHaveProperty('privKey');
    for (const patch of [{ userName: '' }, { userName: 'x'.repeat(33) }, { authKey: 'short' }, { privKey: 'é'.repeat(33) }]) expect(() => snmpRequestOf({ ...form, ...patch })).toThrow();
  });
  it('renders the operations and trap listener, disabling writes while reviewing', () => {
    const dev: DeviceSnapshot = device('nms', 0, 0, [], { processes: [{ process: 'snmp-manager', state: { listening: true, pending: [], results: [] } }], gui: ['desktop.snmp-manager'] });
    state['snapshot'] = snapshot([dev]);
    const render = () => renderToStaticMarkup(createElement(SnmpManagerApp, { deviceId: 'nms', windowId: 1 }));
    const html = render();
    expect(html).toContain('GETBULK'); expect(html).toContain('WALK'); expect(html).toContain('SET'); expect(html).toContain('Listening on UDP 162');
    state['timeline'] = { review: { atLive: false, t: 1 } };
    expect(render()).toContain('Return to now');
  });
});
