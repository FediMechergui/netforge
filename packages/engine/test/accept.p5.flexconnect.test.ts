import {describe, expect, it} from 'vitest';
import {SEC} from '../src/contracts/time.js';
import {labDocumentOf} from '../src/contracts/lab-document.js';
import {parseLabDocument} from '../src/io/lab-schema.js';
import {encorWireless as lab} from '../src/sim/scenarios/encor-wireless.js';
import {evaluateLab} from '../src/sim/lab-checks.js';
import {createSimulation} from '../src/sim/simulation.js';
import {formatCapwapWlan, parseCapwapWlan} from '../src/protocols/capwap-wtp.js';
import {capwapWorld, GW20, SETTLE, SSID, SSID5} from './capwap.harness.js';

const local = 'flexconnect local-switching';
const branch = 'wlan 1 STAFF ' + SSID;
const remote = 'wlan 2 STAFF5 ' + SSID5;
function setup() {
  const sim = capwapWorld({ap:'static',laptop2:true});
  sim.runFor(SETTLE);
  function configure(device:string, lines:string[]) {
    const reply = sim.configure(device, lines);
    expect(reply, lines.join(' / ')).toMatchObject({ok:true});
    sim.runFor(6*SEC);
  }
  configure('sw1',['interface FastEthernet0/2','switchport mode trunk','switchport trunk native vlan 99',
    'switchport trunk allowed vlan 20,99','spanning-tree portfast trunk','exit']);
  configure('wlc1',[branch,local,'exit']);
  sim.runFor(SETTLE);
  const wtp = () => sim.device('lap1')!.processes.get('capwap-wtp')!.stateSnapshot().state;
  const ping = (device:string) => {
    const start = sim.trace(0).next;
    const cli = sim.cli.open(device,'console');
    sim.cli.exec(cli,'ping ' + GW20);
    sim.runFor(16*SEC);
    sim.cli.close(cli);
    const events = sim.trace(start).events;
    const packet = events.find(e => e.kind === 'pduCreated' && e.device === device && e.pdu.tag === 'ping#1');
    const text = events.flatMap(e => e.kind === 'cliOutput' && e.session === cli ? [e.text] : []).join('');
    const changes = packet?.kind === 'pduCreated' ? sim.pdu(packet.pdu.id)?.provenance ?? [] : [];
    return {text, changes};
  };
  return {sim,configure,wtp,ping};
}

describe('FlexConnect per-WLAN switching', () => {
  it('grades the branch lab using actual data paths, echo failure and recovery on isolated copies', () => {
    const doc = parseLabDocument(labDocumentOf(lab));
    const sim = createSimulation({seed:doc.meta.seed});
    sim.loadTopology(doc.topology);
    sim.runToIdle();
    function grade() {
      const result = evaluateLab(sim,lab);
      return {score:result.score, missed:result.results.filter(r => !r.pass).map(r => r.task), details:result.results};
    }
    const initial = grade();
    expect(initial.score, JSON.stringify(initial.details)).toBe(15);
    for (const [name,lines] of Object.entries(lab.solution!)) {
      expect(sim.configure(name.toLowerCase(),lines).lines.filter(l => !l.ok)).toEqual([]);
      sim.runToIdle();
    }
    const solved = grade();
    expect(solved.score, JSON.stringify(solved.details)).toBe(100);
    expect(sim.configure('wlc1',['wlan 2 OFFICE OfficeNet',local,'exit']).ok).toBe(true);
    sim.runToIdle();
    const wrong = grade();
    expect(wrong.missed, JSON.stringify(wrong.details)).toEqual(['central','standalone','restore']);
    expect(wrong.score).toBe(40);
  }, 30_000);
  it('encodes the delivery mode without changing central entries or leaking keys', () => {
    const wlan = {id:1,ssid:'Branch:Desk',security:'wpa2-psk',vlan:20,keyTag:301} as const;
    expect(formatCapwapWlan(wlan)).toBe('1:Branch:Desk:wpa2-psk:20:301');
    expect(parseCapwapWlan(formatCapwapWlan({...wlan, local:true}))).toEqual({...wlan,local:true});
    for (const invalid of ['local:1::open:0:0','local:1:Desk:open:0:0','local:2:Desk:open:5000:0','local:local:1:Desk:open:10:0'])
      expect(parseCapwapWlan(invalid)).toBeUndefined();
  });
  it('bridges one WLAN into VLAN 20 and tunnels the other through the controller', () => {
    const {sim,wtp,ping} = setup();
    expect(wtp()).toMatchObject({state:'run',wlans:[{id:1,switching:'local'},{id:2}]});
    const branchPing = ping('lt1');
    expect(branchPing.text).toContain('received 5, lost 0');
    expect(branchPing.changes.some(c => c.device === 'lap1' && c.reason === 'VlanTagPush')).toBe(true);
    expect(branchPing.changes.some(c => c.device === 'wlc1')).toBe(false);
    const centralPing = ping('lt2');
    expect(centralPing.text).toContain('received 5, lost 0');
    expect(centralPing.changes.some(c => c.device === 'wlc1' && c.reason === 'Decapsulate')).toBe(true);
    expect(sim.device('wlc1')!.tables.get('wlan-clients')?.rows().length).toBe(2);
  });
  it('keeps a local path when the controller fails and replaces the profile on a controller restart', () => {
    const {sim,wtp,ping} = setup();
    sim.setPower('wlc1',false);
    sim.runFor(135*SEC);
    expect(wtp()).toMatchObject({state:'discovery',standalone:true,wlans:[{id:1,switching:'local'}]});
    expect(ping('lt1').text).toContain('received 5, lost 0');
    expect(ping('lt2').text).not.toContain('received 5, lost 0');
    // The saved controller startup profile was central. On reconnect, replace the cached local profile.
    sim.setPower('wlc1',true);
    sim.runFor(SETTLE);
    expect(wtp()).toMatchObject({state:'run'});
    expect(wtp()).not.toHaveProperty('standalone');
    expect(ping('lt2').text).toContain('received 5, lost 0');
    expect(ping('lt1').changes.some(c => c.device === 'wlc1')).toBe(true);
  });
  it.each(['cold boot','disable'])('clears standalone service on AP %s', action => {
    const {sim,configure,wtp,ping} = setup();
    sim.setPower('wlc1',false);
    sim.runFor(135*SEC);
    expect(wtp()).toMatchObject({standalone:true});
    if (action === 'cold boot') {
      sim.setPower('lap1',false);
      sim.runFor(SEC);
      sim.setPower('lap1',true);
    } else {
      configure('lap1',['no capwap enable']);
    }
    sim.runFor(SETTLE);
    expect(wtp()).toMatchObject({state:action === 'cold boot' ? 'discovery' : 'idle',wlans:[]});
    expect(wtp()).not.toHaveProperty('standalone');
    expect(ping('lt1').text).not.toContain('received 5, lost 0');
  });
  it.each([true, false])('reconciles cached local profiles on rejoin (still enabled = %s)', enabled => {
    const {sim,configure,wtp,ping} = setup();
    const clients = () => sim.device('wlc1')!.tables.get('wlan-clients')!.rows().length;
    configure('sw1',['interface GigabitEthernet0/1','shutdown','exit']);
    sim.runFor(135*SEC);
    expect(wtp()).toMatchObject({standalone:true});
    if (!enabled) configure('wlc1',['no wlan 1']);
    expect(ping('lt1').text).toContain('received 5, lost 0');
    configure('sw1',['interface GigabitEthernet0/1','no shutdown','exit']);
    sim.runFor(SETTLE);
    expect(wtp()).toMatchObject({state:'run',wlans:enabled ? [{id:1,switching:'local'},{id:2}] : [{id:2}]});
    expect(clients()).toBe(enabled ? 2 : 1);
    expect(ping('lt1').text.includes('received 5, lost 0')).toBe(enabled);
    expect(ping('lt2').text).toContain('received 5, lost 0');
  });
  it('loses only local service when the branch trunk prunes the mapped VLAN', () => {
    const {wtp,ping,configure} = setup();
    configure('sw1',['interface FastEthernet0/2','switchport trunk allowed vlan 99','exit']);
    expect(ping('lt1').text).not.toContain('received 5, lost 0');
    expect(ping('lt2').text).toContain('received 5, lost 0');
    expect(wtp()).toMatchObject({state:'run'});
    configure('wlc1',[branch,'no ' + local,'exit',remote,local,'exit']);
    expect(ping('lt1').text).toContain('received 5, lost 0');
    expect(ping('lt2').text).not.toContain('received 5, lost 0');
  });
});
