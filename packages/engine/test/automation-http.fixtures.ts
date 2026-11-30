import type { Simulation } from '../src/contracts/simulation.js';
import { SEC } from '../src/contracts/time.js';
import { createScriptHost, type ScriptHostStateView } from '../src/protocols/script-host.js';
import { createStagedSimulation, NF_DEVHOST_TYPE } from './staged.world.js';

export const API_ADDRESS = '10.0.99.11';
export const API_AUTH: readonly [string, string] = ['Authorization', `Basic ${Buffer.from('admin:Lab-Pass1').toString('base64')}`];
export const API_URL = `https://${API_ADDRESS}/restconf/data/nf-native:native/hostname`;
const startup = (...sections: string[][]) => [...sections.flatMap((section) => [...section, '!']), 'end', ''].join('\n');

/** A real switch API and developer host, with a forwarding management access port after boot. */
export function automationHttpWorld(seed = 3322, stage: 'P3' | 'P3c' = 'P3'): Simulation {
  const sim = createStagedSimulation({ seed, stage, factories: { 'script-host': createScriptHost } });
  sim.addDevice({ id: 'dev', name: 'DEV', type: NF_DEVHOST_TYPE, startupConfig: startup(
    ['hostname DEV'], ['interface GigabitEthernet0', ' ip address 10.0.99.20 255.255.255.0']) });
  sim.addDevice({ id: 'sw', name: 'SW1', type: 'switch.nfc2960', startupConfig: startup(
    ['hostname SW1'], ['username admin privilege 15 secret Lab-Pass1'], ['ip http secure-server'],
    ['ip http authentication local'], ['restconf'], ['vlan 99', ' name MGMT'],
    ['interface FastEthernet0/1', ' switchport mode access', ' switchport access vlan 99', ' spanning-tree portfast'],
    ['interface Vlan99', ` ip address ${API_ADDRESS} 255.255.255.0`, ' no shutdown']) });
  sim.addLink({ a: { device: 'dev', port: 'GigabitEthernet0' }, b: { device: 'sw', port: 'FastEthernet0/1' } });
  sim.runUntil(60 * SEC);
  return sim;
}

export const httpCalls = (sim: Simulation): Record<string, Record<string, unknown>> =>
  sim.device('dev')!.processes.get('http-client')!.stateSnapshot().state['requests'] as Record<string, Record<string, unknown>>;
export const scriptState = (sim: Simulation): ScriptHostStateView =>
  sim.device('dev')!.processes.get('script-host')!.stateSnapshot().state as unknown as ScriptHostStateView;
export const saveFile = (sim: Simulation, path: string, content: string): void => {
  sim.hostRequest('dev', { app: 'file.write', path, content });
};
export const INVENTORY_YAML = `switches:
  vars: { user: admin, password: Lab-Pass1 }
  hosts:
    SW1: { address: ${API_ADDRESS} }
`;
export const PLAYBOOK_YAML = `- name: Configure the training switch
  hosts: switches
  tasks:
    - nf.hostname: { name: LAB-SW1 }
    - nf.vlan: { id: 10, name: SALES }
`;
