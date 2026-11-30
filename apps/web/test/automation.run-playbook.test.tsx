import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { HostAppRequest, ScriptRunView } from '@netforge/engine';
const mock = vi.hoisted(() => ({ state: { epoch: 1, timeline: { review: null as unknown } }, hostRequest: vi.fn() }));
vi.mock('../src/bridge/client', () => ({ engine: { hostRequest: mock.hostRequest } }));
vi.mock('../src/terminal/TerminalTab', () => ({ TerminalTab: () => null }));
vi.mock('../src/store/store', () => ({ useStore: (fn: (state: unknown) => unknown) => fn(mock.state), store: { getState: () => mock.state }, DESKTOP_WINDOW_DEFAULT: { w: 520, h: 380 } }));
import { AutomationWorkspace, RunView } from '../src/automation/AutomationWorkspace';
import { runHostPlaybook, scriptHostView } from '../src/automation/workspace-model';
import { YamlHighlight, yamlNewlineEdit, yamlSyntaxMarks } from '../src/automation/yaml-highlight';
import { automationHttpWorld, INVENTORY_YAML, PLAYBOOK_YAML } from '../../../packages/engine/test/automation-http.fixtures';
import { device } from './canvas-fixtures';

beforeEach(() => { mock.state.epoch = 1; mock.state.timeline.review = null; mock.hostRequest.mockReset().mockResolvedValue({ requestId: 'r_3' }); });
describe('playbook workspace', () => {
  it('saves the edited book and inventory in order before running, and stops if the world changes', async () => {
    expect(await runHostPlaybook('dev', 'tasks.yaml', 'inventory.yaml', { 'tasks.yaml': PLAYBOOK_YAML, 'inventory.yaml': INVENTORY_YAML, 'other.py': 'ignored' })).toBe('r_3');
    expect(mock.hostRequest.mock.calls.map((call) => call[1].app)).toEqual(['file.write', 'file.write', 'playbook.run']);
    expect(mock.hostRequest).toHaveBeenLastCalledWith('dev', { app: 'playbook.run', file: 'tasks.yaml', inventory: 'inventory.yaml' });
    mock.hostRequest.mockClear().mockImplementation(async () => { mock.state.epoch++; return { requestId: 'r_4' }; });
    await expect(runHostPlaybook('dev', 'tasks.yaml', 'inventory.yaml', { 'tasks.yaml': PLAYBOOK_YAML })).rejects.toThrow('world changed');
    expect(mock.hostRequest).toHaveBeenCalledTimes(1);
    mock.hostRequest.mockClear(); mock.state.timeline.review = { atLive: false, t: 1 };
    await expect(runHostPlaybook('dev', 'tasks.yaml', 'inventory.yaml')).rejects.toThrow('Return to now');
    expect(mock.hostRequest).not.toHaveBeenCalled();
  });
  it('runs on a real host and carries the recap through the snapshot reader and rendered workspace', async () => {
    const sim = automationHttpWorld();
    mock.hostRequest.mockImplementation(async (id: string, req: HostAppRequest) => sim.hostRequest(id, req));
    const token = await runHostPlaybook('dev', 'tasks.yaml', 'inventory.yaml', { 'tasks.yaml': PLAYBOOK_YAML, 'inventory.yaml': INVENTORY_YAML }); sim.runFor(10_000_000_000);
    const dev = sim.snapshot().devices.find((entry) => entry.id === 'dev')!;
    const run = scriptHostView(dev)!.runs.find((entry) => entry.token === token)!;
    expect(run).toMatchObject({ kind: 'playbook', state: 'completed', recap: [{ host: 'SW1', changed: 2 }] });
    expect(renderToStaticMarkup(createElement(RunView, { run, outputId: 'out' }))).toContain('Host results');
    const html = renderToStaticMarkup(createElement(AutomationWorkspace, { device: dev, initialLoaded: { 'inventory.yaml': INVENTORY_YAML, 'tasks.yaml': PLAYBOOK_YAML } }));
    expect(html).toContain('Run playbook'); expect(html).toContain('Inventory file'); expect(html).toContain('py-name');
  });
  it('preserves source text while highlighting YAML and reports the runner parser errors', () => {
    expect(yamlSyntaxMarks(PLAYBOOK_YAML)).toEqual([]);
    expect(yamlSyntaxMarks('hosts: [')).toHaveLength(1);
    const source = '# comment\nname: "<script>"\nenabled: true\nvalue: 42\n';
    const html = renderToStaticMarkup(createElement(YamlHighlight, { source }));
    expect(html).toContain('py-comment'); expect(html).toContain('py-keyword'); expect(html).not.toContain('<script>');
    expect(yamlNewlineEdit('  hosts:', 8, 8).insert).toBe('\n    ');
    expect(yamlNewlineEdit('  - one', 7, 7).insert).toBe('\n  - ');
    const run: ScriptRunView = { kind: 'playbook', run: 'r1', token: 't1', file: 'tasks.yaml', argv: [], state: 'failed', startedAt: 0, output: '', steps: 1, slices: 1, sleptNs: 0, requests: [], recap: [{ host: '<script>', ok: 0, changed: 0, failed: 1, unreachable: 0 }] };
    const dev = device('dev', 0, 0, [], { processes: [{ process: 'script-host', state: { runs: [run] } }] });
    expect(scriptHostView(dev)!.runs[0]!.recap).toEqual(run.recap);
    expect(renderToStaticMarkup(createElement(RunView, { run, outputId: 'out' }))).not.toContain('<script>');
  });
});
