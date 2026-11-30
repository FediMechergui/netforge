import { describe, expect, it } from 'vitest';
import { SEC } from '../src/contracts/time.js';
import { createSnmpAgent, snmpAgentConfigOf } from '../src/protocols/snmp-agent.js';
import { createSnmpManager } from '../src/protocols/snmp-manager.js';
import { readSnmpV3Config } from '../src/protocols/snmp-config.js';
import { createStagedSimulation } from './staged.world.js';

const SYS_NAME = '1.3.6.1.2.1.1.5.0';
function world() {
  const sim = createStagedSimulation({ seed: 33, stage: 'P3c', factories: { 'snmp-agent': createSnmpAgent, 'snmp-manager': createSnmpManager } });
  sim.addDevice({ id: 'r', type: 'router.nf2911', name: 'R1', startupConfig: 'hostname R1\ninterface GigabitEthernet0/0\n ip address 10.0.0.1 255.255.255.0\n no shutdown\n' });
  sim.addDevice({ id: 's', type: 'server.nfserver', name: 'NMS', startupConfig: 'interface GigabitEthernet0\n ip address 10.0.0.100 255.255.255.0\n' });
  sim.addLink({ a: { device: 'r', port: 'GigabitEthernet0/0' }, b: { device: 's', port: 'GigabitEthernet0' } });
  sim.runFor(60 * SEC);
  const router = sim.cli.open('r', 'console'), manager = sim.cli.open('s', 'console');
  sim.cli.exec(router, 'enable');
  const cmd = (line: string, session = router) => { const out = sim.cli.exec(session, line); expect(out.error, `${line}: ${out.output}`).toBeUndefined(); return out; };
  const operation = (line: string) => {
    const cursor = sim.trace(0).next;
    cmd(line, manager); sim.runFor(7 * SEC);
    expect(sim.cli.session(manager)!.busy).toBe(false);
    return sim.trace(cursor).events.flatMap((e) => e.kind === 'cliOutput' && e.session === manager ? [e.text] : []).join('');
  };
  return { sim, router, manager, cmd, operation };
}

describe('SNMP console workflow', () => {
  it('performs GET, typed SET and subtree WALK with the configured permissions', () => {
    const w = world();
    for (const line of ['configure terminal', 'snmp-server community RO ro', 'snmp-server community RW rw', 'snmp-server location Science lab', 'end']) w.cmd(line);
    expect(w.operation(`snmpget -v2c -c RO 10.0.0.1 ${SYS_NAME}`)).toContain('R1');
    expect(w.operation(`snmpset -v2c -c RO 10.0.0.1 ${SYS_NAME} s Denied`)).toContain('noAccess');
    expect(w.operation(`snmpset -v2c -c RW 10.0.0.1 ${SYS_NAME} s Campus`)).toContain('Campus');
    expect(w.sim.device('r')!.hostname).toBe('Campus');
    expect(w.operation('snmpwalk -v2c -c RO 10.0.0.1 1.3.6.1.2.1.2.2.1.2')).toContain('GigabitEthernet0/0');
    expect(w.cmd('show snmp').output).toContain('Science lab');
    expect(w.sim.cli.exec(w.manager, `snmpset -v2c -c RW 10.0.0.1 ${SYS_NAME} i 2147483648`).error).toBeDefined();
  });

  it('keeps encrypted communities usable, merges trap classes, and removes users and receivers', () => {
    const w = world();
    w.cmd('service snmptrap on', w.manager);
    for (const line of ['configure terminal', 'snmp-server community RO ro', 'snmp-server host 10.0.0.100 traps version 2c TRAPS', 'snmp-server enable traps snmp linkup coldstart', 'snmp-server enable traps snmp linkdown', 'no snmp-server enable traps snmp linkup', 'snmp-server group SEC v3 priv', 'snmp-server user alice SEC v3 auth sha authenticationKey priv aes 128 privacyKey', 'service password-encryption', 'end']) w.cmd(line);
    const root = () => w.sim.device('r')!.running.root;
    expect(snmpAgentConfigOf(root())).toMatchObject({ communities: [{ name: 'RO', access: 'ro' }], hosts: [{ address: '10.0.0.100', community: 'TRAPS' }] });
    expect(new Set(snmpAgentConfigOf(root()).traps)).toEqual(new Set(['coldStart', 'linkDown']));
    expect(readSnmpV3Config(root()).users).toMatchObject([{ name: 'alice', group: 'SEC', level: 'authPriv', authKey: 'authenticationKey', privKey: 'privacyKey' }]);
    expect(w.sim.device('r')!.running.render()).not.toContain('authenticationKey');
    expect(w.operation(`snmpget -v2c -c RO 10.0.0.1 ${SYS_NAME}`)).toContain('R1');
    expect(w.cmd('show snmp user').output).toContain('alice');
    expect(w.cmd('show snmp user').output).not.toContain('privacyKey');
    for (const line of ['configure terminal', 'no snmp-server community RO', 'no snmp-server user alice', 'no snmp-server group SEC', 'no snmp-server host 10.0.0.100', 'no snmp-server enable traps', 'end']) w.cmd(line);
    expect(snmpAgentConfigOf(root())).toMatchObject({ communities: [], hosts: [], traps: [] });
    expect(readSnmpV3Config(root())).toEqual({ groups: [], users: [] });
  });

  it('rejects incomplete USM users and cancels a manager job without leaving the terminal busy', () => {
    const w = world(); w.cmd('configure terminal');
    w.cmd('snmp-server group SEC v3 priv');
    for (const line of ['snmp-server user alice SEC v3', 'snmp-server user alice SEC v3 auth md5 short priv aes 128 goodpass', 'snmp-server user alice MISSING v3']) expect(w.sim.cli.exec(w.router, line).error).toBeDefined();
    expect(readSnmpV3Config(w.sim.device('r')!.running.root).users).toEqual([]);
    expect(w.cmd(`snmpget -v2c -c RO 10.0.0.99 ${SYS_NAME}`, w.manager).busy).toBe(true);
    w.sim.cli.interrupt(w.manager); w.sim.runFor(7 * SEC);
    expect(w.sim.cli.session(w.manager)!.busy).toBe(false);
    expect(w.sim.device('s')!.processes.get('snmp-manager')!.stateSnapshot().state['pending']).toEqual([]);
  });

  it('does not expose the community in debug output received by an unprivileged console', () => {
    const w = world(), secret = 'PrivateCommunityKey';
    for (const line of ['configure terminal', `snmp-server community ${secret} ro`, 'service password-encryption', 'end', 'debug snmp']) w.cmd(line);
    const guest = w.sim.cli.open('r', 'console'), cursor = w.sim.trace(0).next;
    expect(w.sim.cli.session(guest)!.privilege).toBe(1);
    w.operation(`snmpset -v2c -c ${secret} 10.0.0.1 ${SYS_NAME} s Denied`);
    const output = w.sim.trace(cursor).events.flatMap((e) => e.kind === 'cliOutput' && e.session === guest ? [e.text] : []).join('');
    expect(output).toContain('read-only'); expect(output).not.toContain(secret);
  });
});
