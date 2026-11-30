import { describe, expect, it } from 'vitest';
import { CAPABILITIES, CAPABILITY_PROCESSES, PROCESS_ORDER } from '../src/contracts/catalog.js';
import { STAGED_PROCESS_TABLES } from '../src/contracts/tables.js';
import { ALL_MODELS, CATALOG_STAGE } from '../src/device/catalog.js';
import { PROCESS_FACTORIES } from '../src/protocols/index.js';
import {
  createStagedCatalog, P3C_CAPABILITY_PROCESS_ROWS, P3C_DAEMONS,
  P3C_PROCESS_ORDER, P3C_STAGED_PROCESS_TABLES, P3C_STORAGE,
} from './staged.world.js';

describe('P3c staged acceptance is the activated catalog', () => {
  it('matches every model, process position, table, GUI panel and storage capacity', () => {
    expect(CATALOG_STAGE).toBe('P3c');
    expect(PROCESS_ORDER).toEqual(P3C_PROCESS_ORDER);
    const staged = createStagedCatalog({ stage: 'P3c' });
    expect(staged.list()).toEqual(ALL_MODELS);
    for (const model of ALL_MODELS) {
      expect(staged.get(model.type), model.type).toEqual(model);
      expect(model.storage, model.type).toEqual(P3C_STORAGE[model.type]);
      if (model.cli.shell === 'none') expect(model.processes.filter((p) => P3C_DAEMONS.includes(p)), model.type).toEqual([]);
    }
  });
  it('keeps independently specified capability rows and registered real factories', () => {
    for (const cap of CAPABILITIES) expect(CAPABILITY_PROCESSES[cap].filter((r) => r.since === 'P3c'), cap).toEqual(P3C_CAPABILITY_PROCESS_ROWS[cap] ?? []);
    expect(STAGED_PROCESS_TABLES.filter((r) => r.since === 'P3c')).toEqual(P3C_STAGED_PROCESS_TABLES);
    for (const name of P3C_DAEMONS) expect(PROCESS_FACTORIES[name]!().name).toBe(name);
    const old = createStagedCatalog({ stage: 'P3' });
    for (const model of old.list()) {
      expect(model.storage).toBeUndefined();
      expect(model.processes.filter((p) => P3C_DAEMONS.includes(p))).toEqual([]);
      expect(model.tables).not.toContain('storm-control');
    }
  });
});
