import {describe,expect,it} from 'vitest';
import {SEC} from '../src/contracts/time.js';
import {labDocumentOf} from '../src/contracts/lab-document.js';
import type {PortalCommand} from '../src/contracts/process.js';
import {parseLabDocument} from '../src/io/lab-schema.js';
import {Records} from '../src/protocols/remote-access/common.js';
import {evaluateLab} from '../src/sim/lab-checks.js';
import {createSimulation} from '../src/sim/simulation.js';
import {defRemoteVpn as lab} from '../src/sim/scenarios/def-remote-vpn.js';

const gateway = '192.0.2.10', privateHost = '10.83.4.12', publicHost = '192.0.2.15';
type Reply = {ok:boolean;message:string;route?:string;text?:string;status?:number;token:string};
function open() {
  const doc = parseLabDocument(labDocumentOf(lab));
  const sim = createSimulation({seed:doc.meta.seed});
  sim.loadTopology(doc.topology);
  sim.runToIdle();
  const client = () => sim.device('home')!.processes.get('http-client')!.stateSnapshot().state.vpn as {
    state:string;reason?:string;history:Reply[];
  };
  const portal = () => sim.device('portal')!.processes.get('http-server')!.stateSnapshot().state.portal as {
    connections:unknown[];history:{event:string;resource:string}[];
  };
  function apply(id:string,commands:readonly string[]) {
    const result = sim.configure(id,commands);
    expect(result.lines.filter(l=>!l.ok)).toEqual([]);
    sim.runToIdle();
  }
  const solve = () => Object.entries(lab.solution!).forEach(([id,lines])=>apply(id.toLowerCase(),lines));
  const grade = () => evaluateLab(sim,lab).score;
  function run(command:PortalCommand) {
    const {requestId} = sim.hostRequest('home',{app:'vpn.command',...command});
    sim.runFor(4*SEC);
    const row = client().history.find(r=>r.token===requestId);
    if (!row) throw new Error('Missing portal result');
    return row;
  }
  const connect = (user='mei',code='demo7') => run({op:'connect',gateway,user,code});
  const read = (host=privateHost,path='/holds') => run({op:'get',host,path});
  const frames = (start:number) => sim.trace(start).events.flatMap(e => {
    if (e.kind!=='frameTx') return [];
    const p = sim.pdu(e.pdu.id);
    const ip = p?.layer('ipv4');
    return ip ? [{from:e.from.device,dst:ip.fields.dst,protection:p?.meta.protectedBy}] : [];
  });
  return {sim,client,portal,apply,grade,solve,connect,read,frames,run};
}

describe('Remote library access',()=>{
  it('reassembles a split UTF-8 reply and rejects malformed or oversized records',()=>{
    const b = new TextEncoder().encode('{"item":"école"}\n{"item":"A"}\n');
    const records = new Records();
    expect(records.read(b.slice(0,10))).toEqual([]);
    expect(records.read(b.slice(10))).toEqual([{item:'école'},{item:'A'}]);
    for (const v of ['null\n','[]\n','bad\n','{}\n'.repeat(9),'x'.repeat(30000)]) {
      expect(new Records().read(new TextEncoder().encode(v))).toBeUndefined();
    }
    expect(new Records().read(new Uint8Array([0xff]))).toBeUndefined();
  });

  it('checks the certificate before sending login details and refuses expired, revoked and unknown identities',()=>{
    const {sim,connect,portal,apply,solve,client,frames} = open();
    const start = sim.trace(0).next;
    expect(connect().message).toBe('Untrusted portal identity');
    expect(frames(start).some(f=>f.from==='home' && f.protection==='tls')).toBe(false);
    solve();
    for (const status of ['expired','revoked']) {
      apply('portal',['vpn identity remote.library branch-ca '+status]);
      expect(connect().message).toBe('Certificate is not valid');
      expect(client().state).toBe('offline');
      expect(portal().connections).toEqual([]);
    }
    apply('portal',['vpn identity remote.library branch-ca valid']);
    expect(connect('mei','other').message).toBe('Sign-in refused');
    expect(connect('temp','demo8').message).toBe('Account revoked');
    expect(JSON.stringify([portal(),client()])).not.toContain('demo8');
  });

  it('keeps the relay distinct from local traffic and denies a private page before contacting the origin',()=>{
    const {sim,solve,connect,read,frames,run} = open();
    solve();
    expect(connect().ok).toBe(true);
    const start = sim.trace(0).next;
    expect(read()).toMatchObject({ok:true,route:'tunnel',status:200,text:'Four holds ready'});
    const sent = frames(start);
    expect(sent.some(f=>f.from==='home' && f.dst===gateway && f.protection==='tls')).toBe(true);
    expect(sent.some(f=>f.from==='home' && f.dst===privateHost)).toBe(false);
    expect(sent.some(f=>f.from==='portal' && f.dst===privateHost)).toBe(true);
    const denied = sim.trace(0).next;
    expect(read(privateHost,'/staff')).toMatchObject({ok:false,status:403});
    expect(read(privateHost,'/holds/other')).toMatchObject({ok:false,status:403});
    expect(frames(denied).some(f=>f.dst===privateHost)).toBe(false);
    run({op:'disconnect'});
    const direct = sim.trace(0).next;
    expect(read(publicHost,'/hours')).toMatchObject({ok:true,route:'direct',status:200,text:'Saturday 9 to 1'});
    expect(read().ok).toBe(false);
    expect(frames(direct).some(f=>f.from==='home' && f.dst===publicHost)).toBe(true);
    expect(frames(direct).some(f=>f.from==='home' && f.dst===privateHost)).toBe(false);
  });

  it('ends an open session at revocation or expiry and restores policy without restoring live access',()=>{
    const {sim,client,portal,apply,solve,connect,read,grade} = open();
    solve();
    connect();
    apply('portal',['vpn user mei demo7 revoked']);
    expect(client()).toMatchObject({state:'offline',reason:'Account revoked'});
    expect(read().ok).toBe(false);
    expect(connect().message).toBe('Account revoked');
    apply('portal',['vpn user mei demo7 active']);
    connect();
    sim.runFor(601*SEC);
    expect(client()).toMatchObject({state:'offline',reason:'Session expired'});
    expect(portal().connections).toEqual([]);
    connect();
    const saved = sim.exportTopology();
    sim.loadTopology(saved);
    sim.runToIdle();
    expect(client().state).toBe('offline');
    expect(portal().connections).toEqual([]);
    expect(grade()).toBe(100);
  },30_000);

  it('grades independent traffic without disturbing the learner and rejects each partial repair',()=>{
    const {sim,client,apply,solve,connect,grade} = open();
    expect(grade()).toBe(0);
    solve();
    connect();
    const next = sim.trace(0).next;
    expect(grade()).toBe(100);
    expect(sim.trace(next).events).toEqual([]);
    expect(client().state).toBe('connected');
    apply('portal',['vpn user temp demo8 active']);
    expect(grade()).toBe(80);
    solve();
    apply('portal',['vpn publish '+privateHost+' /staff allow']);
    expect(grade()).toBe(80);
    solve();
    apply('home',['vpn route '+publicHost+' tunnel']);
    expect(grade()).toBe(85);
    solve();
    apply('portal',['service vpn off']);
    expect(grade()).toBe(15);
  },30_000);
});
