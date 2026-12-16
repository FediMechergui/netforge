import { describe, expect, it } from 'vitest';
import { SEC } from '../src/contracts/time.js';
import { md5Hex } from '../src/core/md5.js';
import { imageHeader, MAX_TOPOLOGY_FILES_PER_DEVICE } from '../src/io/schema.js';
import { createTftp, TFTP_DALLY_NS } from '../src/protocols/tftp.js';
import { createStagedSimulation } from './staged.world.js';

function world() {
  const sim = createStagedSimulation({ seed: 29, stage: 'P3c', factories: { tftp: createTftp } });
  sim.addDevice({ id: 'r', type: 'router.nf2911', name: 'R1', startupConfig: 'hostname R1\ninterface GigabitEthernet0/0\n ip address 10.0.0.1 255.255.255.0\n no shutdown\n' });
  sim.addDevice({ id: 's', type: 'server.nfserver', name: 'SRV1', startupConfig: 'interface GigabitEthernet0\n ip address 10.0.0.100 255.255.255.0\n' });
  sim.addLink({ a: { device: 'r', port: 'GigabitEthernet0/0' }, b: { device: 's', port: 'GigabitEthernet0' } }); sim.runFor(60 * SEC);
  const session = sim.cli.open('r', 'console'), host = sim.cli.open('s', 'console'); sim.cli.exec(session, 'enable');
  const cmd = (line: string, id = session) => { const out = sim.cli.exec(id, line); expect(out.error, `${line}: ${out.output}`).toBeUndefined(); return out; };
  return { sim, session, host, cmd };
}
describe('file transfer and image commands', () => {
  it('backs up through prompted TFTP, restores by URL as a merge, and exposes server file tools', () => {
    const w = world(); w.cmd('service tftp on', w.host);
    const original = w.sim.device('r')!.running.render();
    expect(w.cmd('copy running-config tftp:').input?.prompt).toContain('remote host');
    expect(w.cmd('10.0.0.100').input?.prompt).toContain('Destination filename');
    expect(w.cmd('r1-backup').busy).toBe(true); w.sim.runFor(5 * SEC);
    expect(w.sim.cli.session(w.session)?.busy).toBe(false);
    expect(w.sim.device('s')!.readFile!('files', 'r1-backup')!.content).toBe(original);
    expect(w.cmd('dir', w.host).output).toContain('r1-backup'); expect(w.cmd('type r1-backup', w.host).output).toContain('hostname R1');
    for (const line of ['configure terminal', 'hostname Broken', 'interface Loopback9', 'description preserve this extra interface', 'end']) w.cmd(line);
    w.cmd('copy tftp://10.0.0.100/r1-backup running-config'); w.sim.runFor(5 * SEC);
    expect(w.sim.device('r')!.hostname).toBe('R1'); expect(w.sim.device('r')!.running.render()).toContain('preserve this extra interface');
    w.cmd('copy tftp://10.0.0.100/r1-backup startup-config'); w.sim.runFor(5 * SEC);
    expect(w.sim.device('r')!.startup!.render()).toBe(original);
    w.cmd('del r1-backup', w.host); expect(w.sim.device('s')!.readFile!('files', 'r1-backup')).toBeUndefined();
  });
  it('transfers a backup between a simulated TFTP server and the USB volume without touching internal flash', () => {
    const w = world();
    w.cmd('service tftp on', w.host);
    const device = w.sim.device('r')!, before = device.running.render();
    w.cmd('copy running-config usbflash0:local.cfg');
    expect(w.cmd('copy usbflash0:local.cfg tftp://10.0.0.100/offsite.cfg').busy).toBe(true);
    w.sim.runFor(5 * SEC);
    expect(w.sim.device('s')!.readFile!('files', 'offsite.cfg')?.content).toBe(before);
    w.cmd('delete usbflash0:local.cfg');
    expect(w.cmd('copy tftp://10.0.0.100/offsite.cfg usbflash0:restored.cfg').busy).toBe(true);
    w.sim.runFor(5 * SEC);
    expect(device.readFile!('usbflash0', 'restored.cfg')?.content).toBe(before);
    expect(device.files!('flash')).toHaveLength(0);
    expect(device.running.render()).toBe(before);
  });
  it('copies, lists, hashes and deletes local files without changing the configuration register text', () => {
    const w = world(); const config = w.sim.device('r')!.running.render();
    w.cmd('copy running-config flash:backup.cfg');
    expect(w.cmd('dir').output).toContain('backup.cfg'); expect(w.cmd('show file systems').output).toContain('nvram:');
    expect(w.cmd('verify /md5 flash:backup.cfg').output).toContain(md5Hex(config));
    w.cmd('configure terminal'); w.cmd('config-register 0x2142'); w.cmd('end');
    expect(w.cmd('show running-config').output).not.toContain('config-register');
    expect(w.cmd('show version').output).toContain('will be 0x2142 at the next reload');
    w.cmd('delete flash:backup.cfg'); expect(w.sim.device('r')!.readFile!('flash', 'backup.cfg')).toBeUndefined();
    expect(w.sim.cli.exec(w.session, `delete flash:${w.sim.device('r')!.model.storage!.image.file}`).error).toBeDefined();
  });
  it('transfers an image with its nominal size and boots its selected version', () => {
    const w = world(), nominal = 4 * 1024 * 1024;
    const content = imageHeader(nominal) + 'x'.repeat(Math.ceil(nominal / 1024) - 16);
    w.sim.device('s')!.applyActions('cli', [{ type: 'storage', op: 'write', fs: 'files', path: 'nf2900-16.1.bin', file: { content } }], w.sim.now);
    w.cmd('service tftp on', w.host); w.cmd('copy tftp://10.0.0.100/nf2900-16.1.bin flash:');
    w.cmd(''); w.sim.runFor(5 * SEC);
    expect(w.sim.device('r')!.readFile!('flash', 'nf2900-16.1.bin')!.nominalBytes).toBe(nominal);
    expect(w.cmd('dir flash:').output).toContain(String(nominal));
    expect(w.cmd('verify /md5 flash:nf2900-16.1.bin').output).toContain(md5Hex(content));
    for (const line of ['configure terminal', 'boot system flash:nf2900-16.1.bin', 'end', 'copy running-config startup-config']) w.cmd(line);
    w.sim.setPower('r', false); w.sim.setPower('r', true); w.sim.runFor(60 * SEC);
    expect(w.cmd('show version').output).toContain('flash:nf2900-16.1.bin (version 16.1)');
  });
  it('cancels a transfer, frees the terminal and prevents late results from storing a file', () => {
    const w = world();
    expect(w.cmd('copy tftp://10.0.0.99/missing flash:missing').busy).toBe(true);
    w.sim.cli.interrupt(w.session); expect(w.sim.cli.session(w.session)!.busy).toBe(false);
    w.sim.runFor(15 * SEC); expect(w.sim.device('r')!.readFile!('flash', 'missing')).toBeUndefined();
  });

  it('restores encoded credentials without hashing or encoding them again and applies explicit negations', () => {
    const w = world(), password = 'A-long-console-password-for-round-trip';
    for (const line of ['configure terminal', 'enable secret recovery-pass', 'username operator privilege 15 secret user-pass', 'service password-encryption', 'line con 0', `password ${password}`, 'exit', 'interface GigabitEthernet0/0', 'ip ospf message-digest-key 8 md5 shared  eight', 'end', 'copy running-config flash:credentials.cfg']) w.cmd(line);
    const saved = w.sim.device('r')!.running.render();
    for (const line of ['configure terminal', 'enable secret changed', 'username operator privilege 15 secret changed', 'line con 0', 'password changed', 'end']) w.cmd(line);
    w.cmd('copy flash:credentials.cfg running-config');
    expect(w.sim.device('r')!.running.render()).toBe(saved);
    w.cmd('disable'); expect(w.cmd('enable').input?.kind).toBe('secret'); w.cmd('recovery-pass');
    expect(w.sim.cli.session(w.session)!.mode).toBe('priv-exec');
    w.sim.device('r')!.applyActions('cli', [{ type: 'storage', op: 'write', fs: 'flash', path: 'remove.cfg', file: { content: 'no username operator\ninterface GigabitEthernet0/0\n no ip ospf message-digest-key 8\nend\n' } }], w.sim.now);
    w.cmd('copy flash:remove.cfg running-config');
    expect(w.sim.device('r')!.running.render()).not.toContain('username operator');
    expect(w.sim.device('r')!.running.render()).not.toContain('message-digest-key');
    expect(w.sim.cli.configure('r', ['copy startup-config running-config']).ok).toBe(false);
  });

  it('rejects storage exhaustion before acknowledging success and permits replacement at the file limit', () => {
    const w = world(); w.cmd('service tftp on', w.host);
    const server = w.sim.device('s')!;
    server.applyActions('cli', Array.from({ length: MAX_TOPOLOGY_FILES_PER_DEVICE }, (_, n) => ({ type: 'storage' as const, op: 'write' as const, fs: 'files' as const, path: `file${n}`, file: { content: 'kept' } })), w.sim.now);
    const cursor = w.sim.trace(0).next;
    w.cmd('copy running-config tftp://10.0.0.100/overflow'); w.sim.runFor(5 * SEC);
    expect(server.readFile!('files', 'overflow')).toBeUndefined();
    const output = w.sim.trace(cursor).events.flatMap((e) => e.kind === 'cliOutput' && e.session === w.session ? [e.text] : []).join('');
    expect(output).toContain('256'); expect(output).not.toContain('copied');
    w.cmd('copy running-config tftp://10.0.0.100/file0'); w.sim.runFor(5 * SEC);
    expect(server.readFile!('files', 'file0')!.content).toBe(w.sim.device('r')!.running.render());
    for (const name of ['.', '..', `bad${String.fromCharCode(127)}name`]) expect(w.sim.cli.exec(w.session, `copy running-config flash:${name}`).error).toBeDefined();
  });

  it('retains the port 69 listener after its 69th transfer and resolves a configured host name', () => {
    const w = world(); w.cmd('service tftp on', w.host);
    for (const line of ['configure terminal', 'ip host backup.lab.nf 10.0.0.100', 'end']) w.cmd(line);
    for (let n = 0; n < 70; n++) {
      w.cmd(`copy running-config tftp://backup.lab.nf/file${n}`); w.sim.runFor(TFTP_DALLY_NS + SEC / 10);
      expect(w.sim.cli.session(w.session)!.busy).toBe(false);
      expect(w.sim.device('s')!.readFile!('files', `file${n}`)?.content, `transfer ${n}`).toBe(w.sim.device('r')!.running.render());
    }
  });
});
