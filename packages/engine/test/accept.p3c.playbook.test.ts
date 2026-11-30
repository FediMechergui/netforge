import { describe, expect, it } from 'vitest';
import type { Simulation } from '../src/contracts/simulation.js';
import type { ScriptRunRow } from '../src/contracts/tables.js';
import { SEC } from '../src/contracts/time.js';
import type { TraceEvent } from '../src/contracts/trace.js';
import { SCRIPT_HOST_MAX_RUNS } from '../src/protocols/script-host.js';
import { replayJournal } from '../src/sim/replay.js';
import { createStagedCatalog } from './staged.world.js';
import { automationHttpWorld, INVENTORY_YAML, PLAYBOOK_YAML, saveFile, scriptState } from './automation-http.fixtures.js';

const run = (sim: Simulation) => sim.hostRequest('dev', { app: 'playbook.run', file: 'switches.yaml', inventory: 'inventory.yaml' }).requestId;
function ready() {
  const sim = automationHttpWorld(3322, 'P3c');
  saveFile(sim, 'switches.yaml', PLAYBOOK_YAML);
  saveFile(sim, 'inventory.yaml', INVENTORY_YAML);
  return sim;
}

describe('playbook daemon and console', () => {
  it('changes the real switch through RESTCONF, then reports no changes on a repeat run', () => {
    const sim = ready();
    const events: TraceEvent[] = []; const off = sim.onTrace((event) => events.push(event));
    const first = run(sim); sim.runFor(10 * SEC);
    const a = scriptState(sim).runs.find((entry) => entry.token === first)!;
    expect(a).toMatchObject({ kind: 'playbook', state: 'completed', recap: [{ host: 'SW1', changed: 2, ok: 0, failed: 0, unreachable: 0 }] });
    expect(a.requests.map((entry) => entry.method)).toEqual(['GET', 'PUT', 'GET', 'PUT']);
    expect(a.output).toContain('=== summary\n    SW1   ok 0, changed 2, failed 0, unreachable 0');
    const writes = events.filter((e) => e.kind === 'tableWrite' && e.table === 'script-runs');
    expect(writes).toHaveLength(2);
    const second = run(sim); sim.runFor(10 * SEC);
    expect(scriptState(sim).runs.find((entry) => entry.token === second)).toMatchObject({ state: 'completed', recap: [{ changed: 0, ok: 2, failed: 0, unreachable: 0 }] });
    const row = sim.device('dev')!.tables.get<ScriptRunRow>('script-runs')!.rows().at(-1)!;
    expect(row).toMatchObject({ kind: 'playbook', state: 'completed', requests: 2, recap: [{ host: 'SW1', changed: 0, ok: 2 }] });
    off();
  });

  it('finishes other hosts while reporting authentication failures and unreachable hosts separately', () => {
    const sim = ready();
    saveFile(sim, 'inventory.yaml', `${INVENTORY_YAML}    BAD: { address: 10.0.99.11, password: wrong }\n    LOST: { address: 10.0.99.99 }\n`);
    run(sim); sim.runFor(60 * SEC);
    const result = scriptState(sim).runs[0]!;
    expect(result.state).toBe('failed');
    expect(result.recap).toEqual([
      { host: 'SW1', ok: 0, changed: 2, failed: 0, unreachable: 0 },
      { host: 'BAD', ok: 0, changed: 0, failed: 1, unreachable: 0 },
      { host: 'LOST', ok: 0, changed: 0, failed: 0, unreachable: 1 },
    ]);
  });

  it('rejects invalid files and inventory before sending requests or creating run rows', () => {
    const sim = ready();
    saveFile(sim, 'switches.yaml', '- hosts: missing\n  tasks:\n    - nf.hostname: { name: X }\n');
    run(sim);
    expect(scriptState(sim)).toMatchObject({ runs: [], started: 0 });
    expect(scriptState(sim).refused[0]?.reason).toContain('missing');
    saveFile(sim, 'inventory.yaml', 'invalid: ['); run(sim);
    expect(scriptState(sim).refused.at(-1)?.reason).toContain('inventory.yaml');
    expect(sim.device('dev')!.tables.get<ScriptRunRow>('script-runs')!.rows()).toEqual([]);
  });

  it('supports the default inventory, quoted names and console cancellation without accepting late results', () => {
    const sim = ready(); const session = sim.cli.open('dev', 'console');
    const events: TraceEvent[] = []; sim.onTrace((event) => events.push(event));
    expect(sim.cli.exec(session, 'playbook switches.yaml').error).toBeUndefined();
    expect(scriptState(sim).runs[0]?.state).toBe('running');
    sim.cli.interrupt(session);
    const stopped = structuredClone(scriptState(sim).runs[0]);
    expect(stopped?.state).toBe('stopped');
    sim.runFor(10 * SEC);
    expect(scriptState(sim).runs[0]).toEqual(stopped);
    saveFile(sim, 'school inventory.yaml', INVENTORY_YAML);
    expect(sim.cli.exec(session, 'playbook switches.yaml -i "school inventory.yaml"').error).toBeUndefined();
    sim.runFor(10 * SEC);
    expect(scriptState(sim).runs.at(-1)?.state).toBe('completed');
    expect(events.filter((event) => event.kind === 'cliOutput').map((event) => event.text).join('')).toContain('=== summary\n    SW1   ok 0, changed 2, failed 0, unreachable 0');
  });

  it('shares the active-run cap with Python and is deterministic for the same inputs', () => {
    const sim = ready(); saveFile(sim, 'wait.py', 'import time\ntime.sleep(30)\n');
    sim.hostRequest('dev', { app: 'script.run', file: 'wait.py' });
    for (let n = 0; n < SCRIPT_HOST_MAX_RUNS; n++) run(sim);
    expect(scriptState(sim).runs).toHaveLength(SCRIPT_HOST_MAX_RUNS);
    expect(scriptState(sim).refused.at(-1)?.reason).toContain('already runs');
    const execute = () => { const world = ready(); run(world); world.runFor(10 * SEC); return JSON.stringify({ view: scriptState(world), journal: world.journal(), trace: world.traceQuery({ from: 0, limit: 10000 }) }); };
    expect(execute()).toBe(execute());
  });

  it('replays file writes and both idempotent runs with the same state and trace', () => {
    const sim = ready();
    run(sim); sim.runFor(10 * SEC);
    run(sim); sim.runFor(10 * SEC);
    const replay = replayJournal(sim.journal(), sim.position(), { catalog: createStagedCatalog({ stage: 'P3c' }), traceCapacity: 10000 });
    expect(replay.snapshot()).toEqual(sim.snapshot());
    expect(scriptState(replay)).toEqual(scriptState(sim));
    expect(replay.traceQuery({ from: 0, limit: 10000 })).toEqual(sim.traceQuery({ from: 0, limit: 10000 }));
  });
});
