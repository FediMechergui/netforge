import {describe, expect, it} from 'vitest';
import {labDocumentOf} from '../src/contracts/lab-document.js';
import type {PppoeSessionRow, PppRow} from '../src/contracts/tables.js';
import {SEC} from '../src/contracts/time.js';
import {parseLabDocument} from '../src/io/lab-schema.js';
import {evaluateLab} from '../src/sim/lab-checks.js';
import {createSimulation} from '../src/sim/simulation.js';
import {defServiceTransfer as lab} from '../src/sim/scenarios/def-service-transfer.js';

function open() {
  const doc = parseLabDocument(labDocumentOf(lab));
  const sim = createSimulation({seed:doc.meta.seed});
  sim.loadTopology(doc.topology);
  sim.runToIdle();
  function apply(id:string, commands:readonly string[]) {
    const result = sim.configure(id,commands);
    expect(result.lines.filter(l => !l.ok)).toEqual([]);
    sim.runToIdle();
  }
  const dialer = (line:string) => apply('branch',['interface Dialer1',line,'exit']);
  function solve(mss = true) {
    apply('branch',lab.solution!.BRANCH!.filter(s => mss || !s.startsWith('ip tcp')));
    apply('files',lab.solution!.FILES!);
  }
  const row = () => sim.device('branch')!.tables.get<PppoeSessionRow>('pppoe-sessions')!.get('Dialer1');
  const peer = () => sim.device('access')!.tables.get<PppoeSessionRow>('pppoe-sessions')!.get('Virtual-Access1');
  const route = (id:string, addr:string) => sim.device(id)!.tables.get('rib')!.has(addr + '/32');
  const grade = () => evaluateLab(sim,lab).score;
  const copy = () => sim.device('desk')!.readFile?.('files','copy.txt')?.content;
  const source = () => sim.device('files')!.readFile?.('files','register.txt')?.content;
  function download() {
    const start = sim.trace(0).next;
    sim.hostRequest('desk',{app:'ftp.transfer',server:'10.77.2.20',op:'get',user:'reader',
      password:'sample7',local:'copy.txt',remote:'register.txt'});
    sim.runFor(8*SEC);
    return sim.trace(start).events;
  }
  return {sim, apply, dialer, solve, row, peer, route, grade, copy, source, download};
}

describe('Library register over PPPoE', () => {
  it('keeps the client and server roles exclusive even before either circuit is ready', () => {
    const {sim,row} = open();
    expect(row()).toBeUndefined();
    const cli = sim.cli.open('branch','console');
    try {
      const enter = (line:string) => expect(sim.cli.exec(cli,line).error,line).toBeUndefined();
      ['enable','configure terminal','interface Virtual-Access2','exit','interface GigabitEthernet0/0'].forEach(enter);
      expect(sim.cli.exec(cli,'pppoe-server bind Virtual-Access2').error?.message).toContain('Remove the client binding');
      enter('no pppoe-client dial-pool-number');
      enter('pppoe-server bind Virtual-Access2');
      expect(sim.cli.exec(cli,'pppoe-client dial-pool-number 1').error?.message).toContain('Remove the server binding');
    } finally { sim.cli.close(cli); }
  });

  it('authenticates the subscriber and reopens a new circuit without changing the lease or leaking routes', () => {
    const {sim,solve,row,peer,route,dialer} = open();
    solve();
    expect(row()).toMatchObject({state:'up',sessionId:1,mtu:1492,localAddress:'10.42.0.2',peerAddress:'10.42.0.1'});
    expect(peer()).toMatchObject({state:'up',sessionId:1,peerAddress:'10.42.0.2'});
    expect(sim.device('access')!.tables.get<PppRow>('ppp')!.get('Virtual-Access1'))
      .toMatchObject({authLocal:'pap',authLocalState:'success',ipcp:'opened'});
    const start = sim.trace(0).next;
    const cli = sim.cli.open('branch','console');
    try {
      expect(sim.cli.exec(cli,'enable').error).toBeUndefined();
      expect(sim.cli.exec(cli,'show pppoe session').output).toContain('Local IP 10.42.0.2');
      expect(sim.cli.exec(cli,'clear pppoe session Dialer1').error).toBeUndefined();
    } finally { sim.cli.close(cli); }
    sim.runToIdle();
    const exchange = sim.trace(start).events.flatMap(e => {
      if (e.kind !== 'frameTx' || e.link !== 'broadband') return [];
      const discovery = sim.pdu(e.pdu.id)?.layer('pppoe-discovery');
      return discovery ? [[e.from.device,discovery.fields.code]] : [];
    });
    expect(exchange).toEqual([['branch',167],['branch',9],['access',7],['branch',25],['access',101]]);
    expect(row()).toMatchObject({state:'up',sessionId:2,localAddress:'10.42.0.2'});
    expect(peer()?.sessionId).toBe(2);
    dialer('shutdown');
    expect(row()).toBeUndefined();
    expect(peer()?.sessionId).toBeUndefined();
    expect(route('branch','10.42.0.1')).toBe(false);
    expect(route('access','10.42.0.2')).toBe(false);
    dialer('no shutdown');
    expect(row()).toMatchObject({state:'up',sessionId:3});
    expect(route('branch','10.42.0.1')).toBe(true);
    expect(route('access','10.42.0.2')).toBe(true);
  });

  it('withdraws a rejected login, bounds discovery and recovers when the service is corrected', () => {
    const {sim,solve,row,peer,route,dialer,apply} = open();
    solve();
    dialer('ppp pap sent-username library password wrong');
    sim.runFor(50*SEC);
    expect(row()).toMatchObject({state:'idle',reason:'PPP negotiation timed out'});
    expect(peer()?.sessionId).toBeUndefined();
    expect(route('branch','10.42.0.2')).toBe(false);
    dialer('ppp pap sent-username library password practice7');
    expect(row()?.state).toBe('up');
    const select = (service:string) => apply('branch',['interface GigabitEthernet0/0','pppoe service-name '+service,'exit']);
    select('elsewhere');
    expect(row()).toMatchObject({state:'failed',attempts:3});
    expect(route('branch','10.42.0.1')).toBe(false);
    select('campus');
    expect(row()?.state).toBe('up');
  });

  it('keeps a replacement static address when the previous IPCP session closes', () => {
    const {solve,row,route,dialer,grade} = open();
    solve();
    dialer('ip address 10.42.0.2 255.255.255.255');
    expect(row()?.state).toBe('up');
    expect(route('branch','10.42.0.2')).toBe(true);
    expect(grade()).toBe(75);
    dialer('ip address negotiated');
    expect(route('branch','10.42.0.2')).toBe(true);
    expect(grade()).toBe(100);
  });

  it('distinguishes the MTU drop from a stopped service and an authenticated write', () => {
    const {grade,solve,dialer,apply,download,copy} = open();
    expect(grade()).toBe(0);
    solve(false);
    expect(grade()).toBe(60);
    expect(download().some(e => e.kind === 'drop' && e.reason === 'mtu-exceeded')).toBe(true);
    expect(copy()).toBeUndefined();
    dialer('ip tcp adjust-mss 1452');
    expect(grade()).toBe(100);
    apply('files',['ftp-user reader sample7 write']);
    expect(grade()).toBe(85);
    apply('files',['service ftp off']);
    expect(grade()).toBe(25);
    apply('files',lab.solution!.FILES!);
    dialer('shutdown');
    expect(grade()).toBe(20);
  },30_000);

  it('grades isolated transfers, carries a full segment and restores the saved network', () => {
    const {sim,solve,row,grade,copy,source,download} = open();
    solve();
    const start = sim.trace(0).next;
    const initial = row();
    expect(grade()).toBe(100);
    expect(sim.trace(start).events).toEqual([]);
    expect(copy()).toBeUndefined();
    expect(row()).toEqual(initial);
    const lengths = download().flatMap(e => {
      if (e.kind !== 'frameTx' || e.link !== 'broadband') return [];
      const pdu = sim.pdu(e.pdu.id)!;
      const ipv4 = pdu.layer('ipv4');
      if (!ipv4) return [];
      expect(pdu.layer('pppoe-session')?.fields.sessionId).toBe(initial?.sessionId);
      return [ipv4.length];
    });
    expect(Math.max(...lengths)).toBe(1492);
    expect(copy()).toBe(source());
    expect(copy()).toHaveLength(2256);
    const saved = sim.exportTopology();
    sim.loadTopology(saved);
    sim.runToIdle();
    expect(grade()).toBe(100);
    // A stale downloaded copy and a replacement source of equal length are insufficient.
    sim.loadTopology({...saved,devices:saved.devices.map(d => d.id !== 'files' ? d : {...d,
      files:[{path:'register.txt',content:source()!.replace('E101','E999')}]})});
    sim.runToIdle();
    expect(grade()).toBe(45);
  },30_000);
});
