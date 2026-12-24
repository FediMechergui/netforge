import {describe, expect, it} from 'vitest';
import {createSimulation} from '../src/sim/simulation.js';
import {topology, device, link, PC, SERVER, MASK24} from '../src/sim/scenarios/kit.js';
import {pcConfig} from '../src/sim/scenarios/templates.js';
import {SEC} from '../src/contracts/time.js';
import type {HostAppRequest} from '../src/contracts/simulation.js';
import {FtpLines, ftpBytes, passivePort, passiveReply} from '../src/core/ftp.js';
import {ftpCodec} from '../src/pdu/codecs/ftp.js';
import {FtpClientSession, FtpServerSession} from '../src/protocols/ftp-session.js';
import {FtpFile, FTP_MAX_BYTES} from '../src/protocols/ftp-data.js';

const ipv4 = '10.77.1.20';
const content = 'NetForge café.\r\n'.repeat(210);
const request: Extract<HostAppRequest, {app: 'ftp.transfer'}> = {
  app: 'ftp.transfer', op: 'get', server: ipv4, user: 'staff', password: 'training7', remote: 'session.txt', local: 'local.txt',
};

function open(source = content) {
  const sim = createSimulation({seed: 725});
  const pc = device('pc', PC, 'DESK', 120, 120, pcConfig('DESK', '10.77.1.11', MASK24, '10.77.1.1'));
  pc.files = [{path: 'reply.txt', content: 'Received.'}, {path: 'local.txt', content: 'original'}];
  const server = device('server', SERVER, 'FILES', 480, 120, pcConfig('FILES', ipv4, MASK24, '10.77.1.1'));
  server.files = [{path: 'session.txt', content: source}, {path: 'empty', content: ''}];
  sim.loadTopology(topology(725, [pc, server], [link('direct', 'pc', 'GigabitEthernet0', 'server', 'GigabitEthernet0')], [], 'FTP', {profile:'P3'}));
  sim.runToIdle();
  const session = sim.cli.open('server', 'console');
  const config = (line: string) => expect(sim.cli.exec(session, line).error, line).toBeUndefined();
  const host = (id: string) => sim.devices().find(d => d.id === id)!;
  const file = (id: string, path: string) => host(id).readFile?.('files', path)?.content;
  const state = (id: string, name: string) => host(id).stateSnapshots().find(p => p.process === name)!.state;
  const origin = () => state('server', 'ftp-server');
  const client = () => state('pc', 'ftp-client').requests as Record<string, {phase: string; replies: number[]; bytes: number; listing?: string[]}>;
  expect(origin().listening).toBe(false);
  config('ftp-user staff training7 write');
  config('ftp-user ledger training7 read');
  config('service ftp on');
  sim.runToIdle();
  const transfer = (change: Partial<typeof request> = {}) => {
    const {requestId} = sim.hostRequest('pc', {...request, ...change});
    sim.runFor(3 * SEC);
    return client()[requestId]!;
  };
  return {sim, config, file, origin, client, transfer};
}

describe('Passive FTP over simulated TCP', () => {
  it('splits records across every byte boundary and preserves coalesced replies', () => {
    const records = [{command: 'USER', argument: 'staff'}, {command: 'PASS', argument: 'training7'},
      {code: 230, message: 'Ready.'}, {command: 'PASV', argument: ''}, passiveReply(ipv4, 50000)];
    const bytes = Uint8Array.from(records.flatMap(record => [...ftpBytes(record)]));
    for (let i = 0; i <= bytes.length; i++) {
      const stream = new FtpLines();
      const a = stream.read(bytes.slice(0,i)), b = stream.read(bytes.slice(i));
      expect([a.invalid, b.invalid, stream.partial]).toEqual([false,false,false]);
      expect([...a.records, ...b.records]).toEqual(records);
    }
    expect(new FtpLines().read(new Uint8Array(511).fill(65)).invalid).toBe(true);
    expect(() => ftpBytes({command: 'USER', argument: 'a\r\nQUIT'})).toThrow();
    const password = ftpBytes(records[1]!);
    const layer = ftpCodec.decode(password, 0, password.length);
    expect(layer.fields).toEqual({command: 'PASS'});
    expect(ftpCodec.summarize(layer.fields)).toBe('FTP PASS');
    const file = new FtpFile();
    expect(file.append(new Uint8Array(FTP_MAX_BYTES))).toBe(true);
    expect(file.append(new Uint8Array([0]))).toBe(false);
    expect(file.length).toBe(FTP_MAX_BYTES);
  });

  it('limits passive data connections to the control peer, once per transfer', () => {
    const server = new FtpServerSession('10.77.1.11', ipv4);
    const send = (command: string, argument = '') => server.command({command, argument}, [{user:'staff',password:'training7',writable:true}]);
    expect(send('PASV')).toMatchObject({reply: {code:530}});
    expect(send('USER', 'staff')).toMatchObject({reply: {code:331}});
    expect(send('PASS', 'training7')).toMatchObject({reply: {code:230}});
    expect(send('PORT')).toMatchObject({reply: {code:502}});
    expect(send('PASV')).toEqual({action:'listen'});
    const reply = server.listening(50121);
    if (!('message' in reply)) throw new Error('Expected PASV reply');
    expect(passivePort(reply.message, ipv4)).toBe(50121);
    expect(passivePort(reply.message, '10.77.1.99')).toBeUndefined();
    expect(passivePort('(10,77,1,20,0,21)', ipv4)).toBeUndefined();
    expect(server.accept('10.77.1.99')).toBe(false);
    expect(server.accept('10.77.1.11')).toBe(true);
    expect(server.accept('10.77.1.11')).toBe(false);
    expect(send('RETR','../outside')).toMatchObject({reply:{code:550}});
    expect(send('RETR','report')).toMatchObject({reply:{code:425}});
  });

  it('lists, downloads segmented UTF-8, uploads and handles an empty file without leaving sessions open', () => {
    const {sim, transfer, origin, file, client} = open();
    expect(transfer({op:'list', local:'', remote:''})).toMatchObject({phase:'done', listing:['empty','session.txt']});
    expect(transfer()).toMatchObject({phase:'done', bytes:3570, replies:[220,331,230,200,227,125,226]});
    expect(file('pc','local.txt')).toBe(content);
    expect(transfer({op:'put', local:'reply.txt', remote:'confirmation.txt'}).phase).toBe('done');
    expect(file('server','confirmation.txt')).toBe('Received.');
    expect(transfer({user:'ledger', remote:'empty', local:'zero'})).toMatchObject({phase:'done',bytes:0});
    expect(file('pc','zero')).toBe('');
    expect(origin()).toMatchObject({downloads:2, uploads:1, listings:1, sessions:[]});
    expect(JSON.stringify([origin(),client()])).not.toContain('training7');
    const saved = sim.exportTopology();
    sim.loadTopology(saved);
    sim.runToIdle();
    expect(origin()).toMatchObject({listening:true, accepted:0, sessions:[]});
    expect(file('server','confirmation.txt')).toBe('Received.');
    expect(transfer().phase).toBe('done');
  }, 30_000);

  it('round-trips a full-size UTF-8 file split across TCP segments', () => {
    const source = '€'.repeat(Math.floor(FTP_MAX_BYTES / 3)) + 'é';
    expect(new TextEncoder().encode(source)).toHaveLength(FTP_MAX_BYTES);
    const {transfer, file} = open(source);
    expect(transfer()).toMatchObject({phase:'done', bytes:FTP_MAX_BYTES});
    expect(file('pc', 'local.txt')).toBe(source);
    expect(transfer({op:'put', remote:'copy.txt'})).toMatchObject({phase:'done', bytes:FTP_MAX_BYTES});
    expect(file('server', 'copy.txt')).toBe(source);
  }, 30_000);

  it('requires both the data close and the final control reply in either order', () => {
    for (const op of ['list', 'get', 'put'] as const) {
      for (const controlFirst of [false, true]) {
        const client = new FtpClientSession(ipv4, {op, path: op === 'list' ? '' : 'session.txt'});
        const reply = (code: number) => client.reply({code, message: ''}, 'staff', 'training7');
        for (const code of [220, 331, 230, 200]) expect(reply(code).action).toBe('send');
        const passive = passiveReply(ipv4, 50120);
        if (!('code' in passive)) throw new Error('Expected a passive reply');
        expect(client.reply(passive, 'staff', 'training7')).toEqual({action:'connect', port:50120});
        expect(client.connected().action).toBe('send');
        expect(reply(150).action).toBe(op === 'put' ? 'upload' : 'receive');
        expect((controlFirst ? reply(226) : client.endData()).action).toBe('wait');
        expect((controlFirst ? client.endData() : reply(226)).action).toBe('complete');
      }
    }
  });

  it('puts control replies on port 21 and all file bytes on the negotiated TCP connection', () => {
    const {sim, transfer} = open();
    const start = sim.trace(0).next;
    expect(transfer().phase).toBe('done');
    const frames = sim.trace(start).events.flatMap(ev => ev.kind === 'frameTx' ? [sim.pdu(ev.pdu.id)!.layers] : []);
    const records = frames.flatMap(layers => layers.filter(l => l.proto === 'ftp').map(l => l.fields));
    expect(records.map(r => r.command ?? r.code)).toEqual([
      220, 'USER', 331, 'PASS', 230, 'TYPE', 200, 'PASV', 227, 'RETR', 125, 226, 'QUIT', 221,
    ]);
    expect(records.find(r => r.command === 'PASS')).toEqual({command:'PASS'});
    const passive = passivePort(String(records.find(r => r.code === 227)?.message), ipv4);
    expect(passive).toBe(50000);
    let bytes = 0;
    for (const layers of frames) {
      const tcp = layers.find(l => l.proto === 'tcp');
      if (layers.some(l => l.proto === 'ftp')) expect([tcp?.fields.srcPort, tcp?.fields.dstPort]).toContain(21);
      if (tcp?.fields.srcPort === passive && tcp) bytes += tcp.length - tcp.headerLength;
    }
    expect(bytes).toBe(new TextEncoder().encode(content).length);
  }, 30_000);

  it('handles denial, read-only accounts, file errors, revocation and stopped service', () => {
    const {sim, config, file, origin, transfer} = open();
    expect(() => sim.hostRequest('pc', {...request, remote:'../secret'})).toThrow();
    expect(() => sim.hostRequest('pc', {...request, user:'bad\r\nQUIT'})).toThrow();
    expect(transfer({password:'different'}).replies).toEqual([220,331,530]);
    expect(transfer({remote:'missing'}).replies.at(-1)).toBe(550);
    expect(transfer({op:'put', user:'ledger', local:'reply.txt'})).toMatchObject({phase:'failed',bytes:0});
    expect(file('server','session.txt')).toBe(content);
    config('ftp-revoke staff');
    expect(transfer().replies.at(-1)).toBe(530);
    expect(origin()).toMatchObject({refused:2, downloads:0, uploads:0, sessions:[]});
    config('service ftp off');
    expect(transfer({user:'ledger'}).phase).toBe('failed');
    expect(file('pc','local.txt')).toBe('original');
  }, 30_000);

  it('admits four parallel jobs, refuses overflow and releases their passive data ports', () => {
    const {sim, file, client, origin, transfer} = open();
    const ids = Array.from({length:5}, (_, i) => sim.hostRequest('pc', {...request, local:'copy' + i}).requestId);
    sim.runFor(3 * SEC);
    expect(ids.map(id => client()[id]?.phase)).toEqual(['done','done','done','done','failed']);
    for (let i = 0; i < 4; i++) expect(file('pc','copy' + i)).toBe(content);
    expect(file('pc','copy4')).toBeUndefined();
    expect(transfer().phase).toBe('done');
    expect(origin()).toMatchObject({downloads:5, sessions:[]});
  }, 30_000);

  it.each(['path loss', 'revocation'])('leaves the original destination intact after mid-transfer %s', cause => {
    const {sim, config, file, client} = open();
    const {requestId} = sim.hostRequest('pc', request);
    for (let i = 0; i < 6000 && client()[requestId]?.phase !== 'data'; i++) sim.runFor(10_000);
    expect(client()[requestId]?.phase).toBe('data');
    if (cause === 'revocation') config('ftp-revoke staff');
    else sim.setPower('server',false);
    sim.runFor(95 * SEC);
    expect(client()[requestId]?.phase).toBe('failed');
    expect(file('pc','local.txt')).toBe('original');
  }, 30_000);
});
