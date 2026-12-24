import type { LabAssertion } from '../../contracts/scenario.js';
import type { Simulation } from '../../contracts/simulation.js';
import type { PppoeSessionRow } from '../../contracts/tables.js';
import { SEC } from '../../contracts/time.js';
import { canonicalJson, deviceNamed, fail, noDevice, pingAddressOf, type Check, type CloneHost } from './core.js';

type Trial = Extract<LabAssertion, {kind:'ftpTransfer'}>;
type Result = {phase: string; bytes: number; replies: number[]};

/** Never modify a learner's files or connection. A blocked socket is not proof
 * of read-only access, and a pre-existing local copy cannot satisfy a download. */
export function checkFtpTransfer(sim: Simulation, host: CloneHost, a: Trial): Check {
  for (const name of [a.from,a.server,...(a.via ? [a.via.device] : [])]) {
    if (!deviceNamed(sim,name)) return noDevice(name);
  }
  return host.run([],0,canonicalJson(a),entry => {
    if (!entry.clone) return fail(entry.error ?? 'Unable to prepare an isolated file transfer.');
    const clone = entry.clone;
    const pc = deviceNamed(clone,a.from)!, server = deviceNamed(clone,a.server)!;
    const source = pingAddressOf(pc,4), address = pingAddressOf(server,4);
    if (!source || !address) return fail('Both devices need an IPv4 address.');
    const file = () => server.readFile?.('files',a.remote)?.content;
    const original = file();
    if (original === undefined || (a.expectedText !== undefined && original !== a.expectedText)) {
      return fail('Restore the original server file.');
    }
    const size = new TextEncoder().encode(original).length;
    if (size < (a.minBytes ?? 0)) return fail('Restore the complete server file before testing the transfer.');
    let circuit: {device: string; port: string; sessionId: number} | undefined;
    if (a.via) {
      const {device,dialer,reconnect} = a.via;
      const router = deviceNamed(clone,device)!;
      const row = () => router.tables.get<PppoeSessionRow>('pppoe-sessions')?.get(dialer);
      const initial = row();
      if (!initial?.sessionId || initial.state !== 'up') return fail('Establish an IPv4 session on ' + dialer + '.');
      circuit = {device:router.id,port:initial.port,sessionId:initial.sessionId};
      if (reconnect) {
        if (!/^Dialer[0-9]{1,3}$/.test(dialer)) return fail('Select a dialer.');
        const consoleId = clone.cli.open(router.id,'console');
        try {
          clone.cli.exec(consoleId,'enable');
          if (clone.cli.exec(consoleId,'clear pppoe session ' + dialer).error) return fail('Cannot reset ' + dialer + '.');
        } finally { clone.cli.close(consoleId); }
        const run = clone.runFor(8*SEC,{maxEvents:50000});
        const fresh = row();
        if (run.stopped === 'maxEvents' || fresh?.state !== 'up' || !fresh.sessionId || fresh.sessionId === initial.sessionId) {
          return fail('The access session must negotiate again after a disconnect.');
        }
        circuit = {device:router.id,port:fresh.port,sessionId:fresh.sessionId};
      }
    }
    const get = a.expect === 'download';
    if (!get && !pc.readFile?.('files',a.local)) return fail('Restore the upload test file on ' + a.from + '.');
    const start = clone.trace(0).next;
    const {requestId} = clone.hostRequest(pc.id,{app:'ftp.transfer',op:get?'get':'put',server:address,
      user:a.user,password:a.password,remote:a.remote,local:a.local});
    const run = clone.runFor(8*SEC,{maxEvents:100000});
    if (run.stopped === 'maxEvents') return fail('The transfer exceeded its event limit.');
    const state = pc.stateSnapshots().find(p => p.process === 'ftp-client')?.state;
    const job = (state?.requests as Record<string,Result> | undefined)?.[requestId];
    if (!job?.replies.includes(230) || !job.replies.includes(227)) return fail('Verify the FTP account and passive data connection.');
    if (get && (job.phase !== 'done' || job.replies.at(-1) !== 226 || job.bytes !== size || pc.readFile?.('files',a.local)?.content !== original)) {
      return fail('The complete file must arrive. Compare the TCP segment size with the access MTU.');
    }
    if (!get && (job.phase !== 'failed' || job.replies.at(-1) !== 550 || file() !== original)) {
      return fail('The server must refuse this signed-in upload with 550 and preserve its original file.');
    }
    if (circuit) {
      const {device,port,sessionId} = circuit;
      const seen = clone.trace(start).events.some(e => {
        if (e.kind !== 'frameTx' || e.from.device !== device || e.from.port !== port) return false;
        const pdu = clone.pdu(e.pdu.id);
        const ip = pdu?.layer('ipv4')?.fields;
        return pdu?.layer('pppoe-session')?.fields.sessionId === sessionId && ip?.src === source && ip.dst === address &&
          pdu?.layer('ftp')?.fields.command === (get?'RETR':'STOR');
      });
      if (!seen) return fail('Send the authenticated request over the assigned broadband session.');
    }
    return {pass:true,detail:get ? size + ' bytes verified on a new download.' : 'The signed-in upload was refused and the file is unchanged.'};
  },{isolated:true});
}
