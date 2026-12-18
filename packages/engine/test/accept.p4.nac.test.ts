import {describe,expect,it} from 'vitest';
import {labDocumentOf} from '../src/contracts/lab-document.js';
import {parseLabDocument} from '../src/io/lab-schema.js';
import {SEC} from '../src/contracts/time.js';
import {evaluateLab} from '../src/sim/lab-checks.js';
import {createSimulation} from '../src/sim/simulation.js';
import {defNac as lab} from '../src/sim/scenarios/def-nac.js';
import {eapChallenge,eapIdentity,eapProof,eapResult,readEap} from '../src/pdu/codecs/eap.js';
import {radiusEapRequest,radiusEapReply,readRadiusEapReply,readRadiusEapRequest} from '../src/pdu/codecs/radius.js';
import {AdmissionDirectory} from '../src/protocols/dot1x-directory.js';
import type {ProcessCtx} from '../src/contracts/process.js';

function start() {
  const doc = parseLabDocument(labDocumentOf(lab));
  const sim = createSimulation({seed:doc.meta.seed});
  sim.loadTopology(doc.topology);
  sim.runToIdle();
  function apply(id:string,lines:readonly string[]) {
    const result = sim.configure(id,lines);
    expect(result.lines.filter(line => !line.ok)).toEqual([]);
    sim.runToIdle();
  }
  const ports = () => sim.device('sw1')!.processes.get('eth-switch')!.stateSnapshot().state.dot1x;
  const host = () => sim.device('desk')!.processes.get('host')!.stateSnapshot().state;
  const directory = () => sim.device('auth')!.processes.get('vty')!.stateSnapshot().state.aaa;
  const solve = () => apply('sw1',lab.solution!.SW1!);
  const grade = () => evaluateLab(sim,lab);
  return {sim,apply,grade,solve,ports,host,directory};
}

describe('Wired admission',() => {
  it('rejects a changed challenge, an unauthenticated result and a reply from an earlier exchange',() => {
    const identity = {nas:'edge',user:'desk',port:'FastEthernet0/2',station:'02-00-00-00-00-22',eap:eapIdentity(5,'desk')};
    const req = radiusEapRequest(identity,17,'first','training');
    const later = radiusEapRequest(identity,17,'second','training');
    expect(readRadiusEapRequest(req,'training')).toEqual(identity);
    expect(readRadiusEapRequest(req,'other')).toBeUndefined();
    const state = new Uint8Array(16).fill(8), challenge = eapChallenge(6,new Uint8Array(16).fill(9));
    const response = radiusEapReply(req,11,challenge,'training',state);
    expect(readRadiusEapReply(response,req,'training')).toEqual({code:11,eap:challenge,state});
    expect(readRadiusEapReply(response,later,'training')).toBeUndefined();
    response[response.length-1] = 0;
    expect(readRadiusEapReply(response,req,'training')).toBeUndefined();
    const accept = radiusEapReply(req,2,eapResult(6,true),'other');
    expect(readRadiusEapReply(accept,req,'training')).toBeUndefined();
    expect(readEap(Uint8Array.of(3,2,0,5))).toBeUndefined();
  });

  it('binds an expiring one-use challenge to the station, NAS and port', () => {
    const directory = new AdmissionDirectory();
    const ctx = {deviceId:'auth',now:1,config:{root:{children:[
      {key:'nac',args:['user','desk','key','Training42']},
    ]}}} as unknown as ProcessCtx;
    const endpoint = {nas:'edge',user:'desk',port:'FastEthernet0/2',station:'02-00-00-00-00-22'};
    const request = radiusEapRequest({...endpoint,eap:eapIdentity(4,'desk')},1,'first','lab');
    const challenge = directory.answer(ctx,request,'10.42.99.1','lab')!;
    const reply = readRadiusEapReply(challenge.data,request,'lab')!;
    const packet = readEap(reply.eap);
    if (packet?.kind !== 'challenge' || !reply.state) throw new Error('Expected a challenge with State');
    const proof = eapProof(packet.id,packet.nonce,'desk','Training42',true);
    const make = (port:string) => radiusEapRequest({...endpoint,port,state:reply.state!,eap:proof},2,'response','lab');
    expect(directory.answer(ctx,make('FastEthernet0/3'),'10.42.99.1','lab')).toBeUndefined();
    const response = make(endpoint.port);
    expect(directory.answer(ctx,response,'10.42.99.1','lab')?.result).toBe('admitted');
    expect(directory.answer(ctx,response,'10.42.99.1','lab')).toBeUndefined();
    const fresh = new AdmissionDirectory();
    fresh.answer(ctx,request,'10.42.99.1','lab');
    expect(fresh.answer({...ctx,now:ctx.now + 31*SEC},response,'10.42.99.1','lab')).toBeUndefined();
  });
  it('bounds endpoint discovery and accepts a later switch request after the timeout',() => {
    const {sim,solve,host} = start();
    expect(host()).toMatchObject({dot1x:[{state:'timeout'}]});
    const starts = sim.trace(0).events.filter(e => e.kind === 'pduCreated' && e.device === 'desk' && e.pdu.tag === 'eapol-start');
    expect(starts).toHaveLength(3);
    solve();
    expect(host()).toMatchObject({dot1x:[{state:'authorized'}]});
  });

  it('requires the prescribed server deadline and all three port intervals',() => {
    const {solve,apply,grade} = start();
    solve();
    apply('sw1',['radius-server timeout 3']);
    expect(grade().score).toBe(85);
    apply('sw1',['radius-server timeout 2','interface FastEthernet0/3','dot1x timeout reauth-period 120','exit']);
    expect(grade().score).toBe(85);
  },30000);

  it('compares real service reachability for each decision and checks a changed posture and outage',() => {
    const {sim,solve,ports,host,directory,grade} = start();
    expect(grade().score).toBe(0);
    solve();
    const result = grade();
    expect(result.score,JSON.stringify({ports:ports(),host:host(),directory:directory(),failed:result.results.filter(r => !r.pass),
      tail:sim.trace(0).events.filter(e => e.kind === 'drop').slice(-4)})).toBe(100);
  },30000);

  it('traces both conversations without exposing a device key, then loses only the guest task on a mistaken edit', () => {
    const {sim,solve,apply,ports,directory,grade} = start();
    solve();
    const tags = sim.trace(0).events.flatMap(e => e.kind === 'pduCreated' ? [e.pdu.tag] : []);
    for (const tag of ['eap-request','eap-identity','radius-eap-request','radius-eap-challenge',
      'eap-challenge','eap-posture','radius-eap-admitted','eap-success','eap-failure']) expect(tags).toContain(tag);
    expect(ports()).toMatchObject([{state:'authorized',vlan:10,user:'finance'},{state:'guest',vlan:30},{state:'rejected',user:'retired'}]);
    expect(JSON.stringify([ports(),directory()])).not.toMatch(/Desk42|Hall42|Retired42/);
    apply('sw1',['interface FastEthernet0/2','no dot1x guest-vlan','exit']);
    const result = grade();
    expect(result.score).toBe(80);
    expect(result.results.filter(r => !r.pass).map(r => r.task)).toEqual(['guest']);
  },30000);

  it('withdraws learned forwarding in both directions on a posture failure and restarts after logoff', () => {
    const {sim,solve,apply,host,ports,directory} = start();
    solve();
    function ping(device:string,host:number) {
      const cli = sim.cli.open(device,'console'), mark = sim.trace(0).next;
      sim.cli.exec(cli,'ping 192.0.2.' + host);
      sim.runFor(12*SEC);
      sim.cli.close(cli);
      const events = sim.trace(mark).events;
      const result = events.flatMap(e => e.kind === 'cliOutput' && e.session === cli ? [e.text] : []).join('');
      return {result,events};
    }
    expect(ping('desk',14).result).toContain('received 5, lost 0');
    const learned = () => sim.device('sw1')!.tables.cam.rows().some(r => r.port === 'FastEthernet0/1');
    expect(learned()).toBe(true);
    apply('desk',['dot1x posture noncompliant']);
    expect(host()).toMatchObject({dot1x:[{state:'rejected',compliant:false}]});
    expect(learned()).toBe(false);
    expect(JSON.stringify(directory())).toContain('posture denied');
    const inbound = ping('files',11);
    expect(inbound.result).toContain('received 0, lost 5');
    expect(inbound.events.some(e => e.kind === 'frameRx' && e.device === 'desk' && e.pdu.tag === 'ping#1')).toBe(false);
    const outbound = ping('desk',14);
    expect(outbound.result).toContain('received 0, lost 5');
    expect(outbound.events.some(e => e.kind === 'drop' && e.device === 'sw1' && e.detail?.startsWith('802.1X rejected'))).toBe(true);
    apply('desk',['dot1x posture compliant']);
    expect(ping('desk',14).result).toContain('received 5, lost 0');
    apply('desk',['dot1x logoff']);
    expect(host()).not.toHaveProperty('dot1x');
    expect(ports()).toMatchObject([{state:'disconnected'},{state:'guest'},{state:'rejected'}]);
    apply('desk',['dot1x login finance key Desk42']);
    expect(host()).toMatchObject({dot1x:[{state:'authorized'}]});
  },30000);

  it('recovers after a directory outage, denies a removed account, and closes controlled ports when AAA is disabled',() => {
    const {sim,solve,ports,apply} = start();
    solve();
    sim.setPower('auth',false);
    sim.runFor(40*SEC);
    expect(ports()).toMatchObject([{state:'timeout'},{state:'guest'},{state:'timeout'}]);
    sim.setPower('auth',true);
    sim.runFor(95*SEC);
    expect(ports()).toMatchObject([{state:'authorized'},{state:'guest'},{state:'rejected'}]);
    apply('auth',['no nac user finance']);
    sim.runFor(35*SEC);
    expect(ports()).toMatchObject([{state:'rejected'},{state:'guest'},{state:'rejected'}]);
    apply('sw1',['no aaa new-model']);
    expect(ports()).toMatchObject([{state:'blocked'},{state:'blocked'},{state:'blocked'}]);
    expect(JSON.stringify(sim.device('sw1')!.processes.get('udp')!.stateSnapshot())).not.toContain('eth-switch#dot1x');
  });

  it('never treats a wrong device key or a silent directory as a guest',() => {
    const {solve,apply,ports} = start();
    solve();
    apply('visitor',['dot1x posture compliant','dot1x login finance key Wrong42']);
    expect(ports()).toMatchObject([{state:'authorized'},{state:'rejected'},{state:'rejected'}]);
    apply('sw1',['radius-server host 10.42.99.2 key Different42']);
    expect(ports()).toMatchObject([{state:'timeout'},{state:'timeout'},{state:'timeout'}]);
  });
});
