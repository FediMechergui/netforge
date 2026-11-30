import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CliResult, CliSessionView, TraceEvent } from '@netforge/engine';

const harness = vi.hoisted(() => ({
  state: {} as Record<string, unknown>, output: '',
  key: undefined as undefined | ((event: { key: string; domEvent: KeyboardEvent }) => void),
  filter: undefined as undefined | ((event: KeyboardEvent) => boolean),
  listeners: new Map<string, EventListener>(),
  sendBreak: vi.fn(), cliExec: vi.fn(),
}));
vi.mock('@xterm/xterm', () => ({ Terminal: class {
  cols = 80; options = {}; loadAddon() {} open() {} focus() {} dispose() {} hasSelection() { return false; }
  write(text: string) { harness.output += text; }
  attachCustomKeyEventHandler(callback: (event: KeyboardEvent) => boolean) { harness.filter = callback; }
  onKey(callback: typeof harness.key) { harness.key = callback; return { dispose() {} }; }
  onData() { return { dispose() {} }; } onResize() { return { dispose() {} }; }
} }));
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit() {} } }));
vi.mock('../src/bridge/client', () => ({ engine: { sendBreak: harness.sendBreak, cliExec: harness.cliExec, cliClose: vi.fn(async () => {}) } }));
vi.mock('../src/store/store', () => {
  const useStore = Object.assign((selector: (state: Record<string, unknown>) => unknown) => selector(harness.state), {
    getState: () => harness.state, subscribe: () => () => {},
  });
  return { useStore, store: useStore };
});
import { ConsoleController, TerminalTab } from '../src/terminal/TerminalTab';
import { SessionCursor } from '../src/terminal/use-session-output';
import { canSendBreak, isBreakKey } from '../src/terminal/break';

let view: CliSessionView;
let controller: ConsoleController | undefined;
const flush = async () => { for (let i = 0; i < 15; i++) await Promise.resolve(); };
const key = (value: string) => harness.key!({ key: value, domEvent: { key: value === '\r' ? 'Enter' : value, ctrlKey: false, altKey: false, metaKey: false, shiftKey: false } as KeyboardEvent });

beforeEach(() => {
  harness.output = ''; harness.listeners.clear(); harness.sendBreak.mockReset(); harness.cliExec.mockReset();
  view = { id: 's', device: 'r', via: 'console', grammar: 'nfos', mode: 'user-exec', privilege: 1, prompt: 'R>', busy: false, history: [] };
  harness.state = { snapshot: { sessions: [view], devices: [{ id: 'r', name: 'R' }] }, events: [], timeline: { review: null, seeking: false } };
  vi.stubGlobal('document', { documentElement: {} });
  vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: () => '' }));
  class Observer { observe() {} disconnect() {} }
  vi.stubGlobal('ResizeObserver', Observer); vi.stubGlobal('MutationObserver', Observer);
  harness.sendBreak.mockImplementation(async () => {
    view.prompt = 'rommon 1 >'; view.mode = 'rommon'; view.busy = false;
    (harness.state.events as TraceEvent[]).push({ kind: 'cliPrompt', t: 1, session: 's', prompt: view.prompt, busy: false });
  });
});
afterEach(() => { controller?.dispose(); controller = undefined; vi.unstubAllGlobals(); });

function mount() {
  const host = { clientWidth: 0, clientHeight: 0, addEventListener: (name: string, listener: EventListener) => harness.listeners.set(name, listener), removeEventListener: (name: string) => harness.listeners.delete(name) } as unknown as HTMLElement;
  controller = new ConsoleController(host, 's', 'R', new SessionCursor('s'));
  return controller;
}

describe('physical console break', () => {
  it('maps Ctrl+Pause/Break, offers an accessible button and disables remote/review use', async () => {
    const ctrl = { key: 'Pause', ctrlKey: true, altKey: false, metaKey: false, shiftKey: false };
    expect(isBreakKey(ctrl)).toBe(true); expect(isBreakKey({ ...ctrl, ctrlKey: false })).toBe(false);
    expect(canSendBreak({ ...view, via: 'vty' }, false)).toBe(false);
    expect(canSendBreak(view, true)).toBe(false);
    expect(renderToStaticMarkup(createElement(TerminalTab, { tab: { session: 's', device: 'r', title: 'R' }, active: true }))).toContain('Send break');
    mount();
    const preventDefault = vi.fn();
    expect(harness.filter!({ ...ctrl, type: 'keydown', preventDefault } as unknown as KeyboardEvent)).toBe(false);
    await flush();
    expect(preventDefault).toHaveBeenCalled(); expect(harness.sendBreak).toHaveBeenCalledWith('s'); expect(harness.output).toContain('rommon 1 >');
    harness.state.timeline = { review: {}, seeking: false };
    await controller!.sendBreak();
    expect(harness.sendBreak).toHaveBeenCalledTimes(1);
  });

  it('bypasses a pending paste, discards queued keys and ignores its stale command result', async () => {
    mount();
    let finish: (result: CliResult) => void = () => { throw new Error('not started'); };
    harness.cliExec.mockImplementationOnce(() => new Promise<CliResult>((resolve) => { finish = resolve; }));
    harness.listeners.get('paste')!({ clipboardData: { getData: () => 'show version\nhostname Dangerous\n' }, preventDefault() {}, stopPropagation() {} } as unknown as Event);
    await flush();
    expect(harness.cliExec).toHaveBeenCalledWith('s', 'show version');
    key('x'); key('\r');
    await controller!.sendBreak();
    finish({ output: 'STALE RESULT', prompt: 'R>', mode: 'user-exec', busy: false });
    await flush();
    expect(harness.cliExec).toHaveBeenCalledTimes(1);
    expect(harness.output).not.toContain('STALE RESULT'); expect(harness.output).not.toContain('Dangerous');
    expect(harness.output).toContain('rommon 1 >');
  });
});
