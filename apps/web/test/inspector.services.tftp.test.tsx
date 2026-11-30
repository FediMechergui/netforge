import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
const state = vi.hoisted(() => ({ epoch: 1, timeline: { review: null } } as Record<string, unknown>));
vi.mock('../src/bridge/client', () => ({ engine: { hostRequest: vi.fn(), configure: vi.fn(), exportTopology: vi.fn() } }));
vi.mock('../src/store/store', () => ({ store: { getState: () => state }, useStore: (select: (s: Record<string, unknown>) => unknown) => select(state) }));
import { TftpServices, tftpFlashCommand, tftpFlashExports } from '../src/inspector/TftpServices';
import { device } from './canvas-fixtures';

beforeEach(() => { state['timeline'] = { review: null }; });
describe('TFTP Services', () => {
  it('lists actual stored files and transfers, offers root editing, and disables writes while reviewing', () => {
    const dev = device('s', 0, 0, [], { capabilities: ['host', 'server'], storage: [{ fs: 'files', files: [{ fs: 'files', path: 'backup.cfg', size: 512, modifiedAt: 0 }] }], processes: [{ process: 'tftp', state: { listening: true, served: 2, stored: 1, transfers: [{ token: 't1', file: 'backup.cfg', peer: '10.0.0.1', op: 'get', bytes: 256, phase: 'active' }], results: [{ token: 't0', ok: false, error: '<timeout>' }] } }] });
    const render = () => renderToStaticMarkup(createElement(TftpServices, { device: dev }));
    const html = render();
    expect(html).toContain('Listening on UDP 69'); expect(html).toContain('Edit backup.cfg'); expect(html).toContain('256 bytes'); expect(html).toContain('Stop TFTP'); expect(html).toContain('&lt;timeout&gt;');
    expect(html).not.toContain('Serve flash file');
    state['timeline'] = { review: { atLive: false, t: 1 } };
    expect(render()).toContain('Return to now'); expect(render()).toContain('disabled=""');
  });
  it('offers the first file upload on an empty server with no storage snapshot', () => {
    const dev = device('s', 0, 0, [], { capabilities: ['host', 'server'], processes: [{ process: 'tftp', state: { listening: true } }] });
    const html = renderToStaticMarkup(createElement(TftpServices, { device: dev }));
    expect(html).toContain('No files stored.'); expect(html).toContain('File name'); expect(html).toContain('Save file');
    expect(html).not.toContain('Serve flash file');
  });
  it('reads flash exports and produces bounded commands with safely quoted file names', () => {
    const config = 'tftp-server flash:backup.cfg\n!\ninterface Gi0/0\n description tftp-server flash:ignored\n!\nend\n';
    expect(tftpFlashExports(config)).toEqual(['flash:backup.cfg']);
    expect(tftpFlashCommand('backup.cfg', true)).toBe('tftp-server flash:backup.cfg');
    expect(tftpFlashCommand('flash:backup.cfg', false)).toBe('no tftp-server flash:backup.cfg');
    expect(tftpFlashCommand('my backup.cfg', true)).toBe('tftp-server "flash:my backup.cfg"');
    for (const name of ['', '../outside', 'a\nb', 'a'.repeat(256)]) expect(() => tftpFlashCommand(name, true)).toThrow();
    const dev = device('r', 0, 0, [], { runningConfig: config, processes: [{ process: 'tftp', state: { listening: true } }] });
    const html = renderToStaticMarkup(createElement(TftpServices, { device: dev }));
    expect(html).toContain('Stop serving flash:backup.cfg'); expect(html).toContain('Serve flash file'); expect(html).not.toContain('Replace file');
  });
});
