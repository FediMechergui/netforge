import { describe, expect, it } from 'vitest';
import { SEC } from '../src/contracts/time.js';
import { createTftp } from '../src/protocols/tftp.js';
import { createStagedSimulation } from './staged.world.js';

describe('Services edits the server TFTP root through the journaled host API', () => {
  it('writes, exports, serves, replaces and deletes a real backup without a script-host daemon', () => {
    const sim = createStagedSimulation({ seed: 3629, stage: 'P3c', factories: { tftp: createTftp } });
    sim.addDevice({ id: 's', name: 'SERVER', type: 'server.nfserver', startupConfig: 'interface GigabitEthernet0\n ip address 10.0.0.2 255.255.255.0\n!\nservice tftp on\n!\nend\n' });
    sim.addDevice({ id: 'r', name: 'R', type: 'router.nf2911', startupConfig: 'hostname R\n!\ninterface GigabitEthernet0/0\n ip address 10.0.0.1 255.255.255.0\n no shutdown\n!\nend\n' });
    sim.addLink({ a: { device: 's', port: 'GigabitEthernet0' }, b: { device: 'r', port: 'GigabitEthernet0/0' } }); sim.runFor(60 * SEC);
    expect(sim.device('s')!.processes.has('script-host')).toBe(false);
    expect(() => sim.hostRequest('s', { app: 'file.write', path: '../bad', content: 'bad' })).toThrow('file name');
    const content = 'hostname RESTORED\n!\nend\n';
    expect(sim.hostRequest('s', { app: 'file.write', path: 'backup.cfg', content }).requestId).toBe('r_1');
    expect(sim.exportTopology().devices.find((d) => d.id === 's')!.files).toEqual([{ path: 'backup.cfg', content }]);
    const session = sim.cli.open('r', 'console'); sim.cli.exec(session, 'enable');
    expect(sim.cli.exec(session, 'copy tftp://10.0.0.2/backup.cfg running-config').error).toBeUndefined(); sim.runFor(15 * SEC);
    expect(sim.device('r')!.running.render()).toContain('hostname RESTORED');
    sim.hostRequest('s', { app: 'file.write', path: 'backup.cfg', content: 'café' });
    expect(sim.device('s')!.dir!('files')!.files[0]).toMatchObject({ path: 'backup.cfg', size: 5 });
    sim.hostRequest('s', { app: 'file.delete', path: 'backup.cfg' });
    expect(sim.device('s')!.dir!('files')!.files).toEqual([]);
    expect(() => sim.hostRequest('r', { app: 'file.write', path: 'backup.cfg', content })).toThrow('script-host');
  });
});
