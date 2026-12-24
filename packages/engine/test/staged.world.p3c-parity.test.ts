import { describe, expect, it } from 'vitest';
import { CAPABILITIES, CAPABILITY_PROCESSES, PROCESS_ORDER } from '../src/contracts/catalog.js';
import { STAGED_PROCESS_TABLES } from '../src/contracts/tables.js';
import { ALL_MODEL_INPUTS, ALL_MODELS, CATALOG_STAGE } from '../src/device/catalog.js';
import { defineModel } from '../src/device/catalog/define.js';
import { PROCESS_FACTORIES } from '../src/protocols/index.js';
import {
  createStagedCatalog, P3C_CAPABILITY_PROCESS_ROWS, P3C_DAEMONS,
  P3C_PROCESS_ORDER, P3C_STAGED_PROCESS_TABLES, P3C_STORAGE,
} from './staged.world.js';

describe('P3c staged acceptance is the activated catalog', () => {
  it('matches every model, process position, table, GUI panel and storage capacity', () => {
    expect(CATALOG_STAGE).toBe('P4');
    expect(PROCESS_ORDER).toEqual([...P3C_PROCESS_ORDER, 'ipfix', 'ftp-client', 'ftp-server']);
    const staged = createStagedCatalog({ stage: 'P3c' });
    const historical = ALL_MODEL_INPUTS.map((input) => defineModel(input, 'P3c'));
    expect(staged.list()).toEqual(historical);
    for (const model of ALL_MODELS) {
      const previous = staged.get(model.type)!;
      const eligible = model.cli.shell !== 'none' && (model.capabilities.includes('routing') || model.capabilities.includes('managed-switch'));
      const processes = [...previous.processes];
      if (eligible) processes.push('ipfix');
      if (model.capabilities.includes('host')) processes.push('ftp-client');
      if (model.capabilities.includes('server')) processes.push('ftp-server');
      const gui = model.capabilities.includes('host') ? [...previous.gui, 'desktop.ftp'] : previous.gui;
      const broadband = processes.includes('ppp') && model.capabilities.includes('routing') && !model.capabilities.includes('nat-gateway');
      const tables = [...previous.tables];
      if (broadband) tables.splice(tables.indexOf('ppp') + 1, 0, 'pppoe-sessions');
      const virtualFamilies = broadband ? [...previous.virtualFamilies,
        { family: 'Dialer', short: 'Di', role: 'pppoe', min: 0, max: 255, defaultAdminUp: true },
        { family: 'Virtual-Access', short: 'Vi', role: 'pppoe', min: 1, max: 255, defaultAdminUp: true },
      ] : previous.virtualFamilies;
      const portOwners = broadband ? { ...previous.portOwners, pppoe: 'ppp' } : previous.portOwners;
      expect(model, model.type).toEqual({ ...previous, processes, gui, tables, virtualFamilies, portOwners });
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
