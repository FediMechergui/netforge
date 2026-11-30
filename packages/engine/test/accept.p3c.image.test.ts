import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { IMAGE_HEADER_BYTES, IMAGE_TRANSFER_SCALE } from '../src/contracts/storage.js';
import { TOPOLOGY_SCHEMA_ID_1_4 } from '../src/contracts/topology.js';
import { SEC } from '../src/contracts/time.js';
import { imageHeader } from '../src/io/schema.js';
import { tftpCodec, TFTP_OPCODE } from '../src/pdu/codecs/tftp.js';
import { createTftp, TFTP_BLOCK_BYTES } from '../src/protocols/tftp.js';
import { createStagedSimulation } from './staged.world.js';

const FILE = 'nf2900-15.9.bin', NOMINAL = 40 * 1024 * 1024;
const TRANSFER = Math.ceil(NOMINAL / IMAGE_TRANSFER_SCALE);
const CONTENT = imageHeader(NOMINAL) + '.'.repeat(TRANSFER - IMAGE_HEADER_BYTES);

describe('P3c image upgrade acceptance [S30]', () => {
  it('copies the scaled image in exact wire blocks, verifies its bytes, persists it, boots it and reports a missing image', () => {
    const make = () => createStagedSimulation({ seed: 3030, stage: 'P3c', factories: { tftp: createTftp } });
    const sim = make();
    sim.addDevice({ id: 'r', name: 'R1', type: 'router.nf2911', startupConfig: 'hostname R1\ninterface GigabitEthernet0/0\n ip address 10.0.0.1 255.255.255.0\n no shutdown\n' });
    sim.addDevice({ id: 's', name: 'SRV1', type: 'server.nfserver', startupConfig: 'interface GigabitEthernet0\n ip address 10.0.0.100 255.255.255.0\n!\nservice tftp on\n' });
    sim.addLink({ a: { device: 'r', port: 'GigabitEthernet0/0' }, b: { device: 's', port: 'GigabitEthernet0' } });
    sim.runFor(60 * SEC);
    sim.hostRequest('s', { app: 'file.write', path: FILE, content: CONTENT });
    const session = sim.cli.open('r', 'console');
    const cmd = (line: string) => { const result = sim.cli.exec(session, line); expect(result.error, `${line}: ${result.output}`).toBeUndefined(); return result.output; };
    cmd('enable');
    const blocks: { block: number; bytes: number }[] = [];
    const off = sim.onTrace((event) => {
      if (event.kind !== 'pduCreated' || event.device !== 's' || event.process !== 'udp') return;
      const pdu = sim.pdu(event.pdu.id)!, udp = pdu.layer('udp');
      if (!udp) return;
      const decoded = tftpCodec.decode(pdu.bytes, udp.offset + udp.headerLength, udp.length - udp.headerLength);
      if (decoded.error === undefined && decoded.fields.opcode === TFTP_OPCODE.data && decoded.fields.data instanceof Uint8Array) {
        blocks.push({ block: Number(decoded.fields.block), bytes: decoded.fields.data.length });
      }
    });
    cmd(`copy tftp://10.0.0.100/${FILE} flash:`); cmd(''); sim.runFor(15 * SEC); off();
    const count = Math.floor(TRANSFER / TFTP_BLOCK_BYTES) + 1;
    expect(blocks).toEqual(Array.from({ length: count }, (_, n) => ({ block: n + 1, bytes: n + 1 === count ? TRANSFER % TFTP_BLOCK_BYTES : TFTP_BLOCK_BYTES })));
    expect(blocks.reduce((total, block) => total + block.bytes, 0)).toBe(TRANSFER);
    expect(sim.device('r')!.readFile!('flash', FILE)).toMatchObject({ content: CONTENT, nominalBytes: NOMINAL });
    expect(cmd('dir flash:')).toContain(String(NOMINAL));
    expect(cmd(`verify /md5 flash:${FILE}`)).toContain(createHash('md5').update(CONTENT).digest('hex'));
    for (const line of ['configure terminal', `boot system flash:${FILE}`, 'end', 'copy running-config startup-config']) cmd(line);
    sim.setPower('r', false); sim.setPower('r', true); sim.runFor(60 * SEC);
    expect(cmd('show version')).toContain(`System image: flash:${FILE} (version 15.9)`);
    expect(cmd('show version')).toContain('Configuration register is 0x2102');
    const topology = sim.exportTopology(); expect(topology.schema).toBe(TOPOLOGY_SCHEMA_ID_1_4);
    const restored = make(); restored.loadTopology(topology); restored.runFor(60 * SEC);
    expect(restored.device('r')!.readFile!('flash', FILE)).toMatchObject({ content: CONTENT, nominalBytes: NOMINAL });
    const restoredSession = restored.cli.open('r', 'console'); restored.cli.exec(restoredSession, 'enable');
    expect(restored.cli.exec(restoredSession, 'show version').output).toContain(`flash:${FILE} (version 15.9)`);
    for (const line of ['configure terminal', `no boot system flash:${FILE}`, 'boot system flash:missing.bin', 'end', 'copy running-config startup-config']) cmd(line);
    sim.setPower('r', false); sim.setPower('r', true); sim.runFor(60 * SEC);
    expect(sim.device('r')!.rommon?.()?.reason).toBe('missing-image');
    expect(sim.device('r')!.stateSnapshots()).toEqual([]);
  });

  it.each(['P1', 'P2'] as const)('retains the older %s version output without P3 management lines', (profile) => {
    const sim = createStagedSimulation({ seed: 30, stage: 'P3c', profile });
    sim.addDevice({ id: 'r', name: 'R1', type: 'router.nf2911' }); sim.runFor(60 * SEC);
    const session = sim.cli.open('r', 'console'), result = sim.cli.exec(session, 'show version');
    expect(result.error).toBeUndefined();
    expect(result.output).not.toContain('System image:'); expect(result.output).not.toContain('Configuration register');
  });
});
