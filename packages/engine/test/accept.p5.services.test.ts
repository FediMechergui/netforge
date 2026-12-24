import {describe, expect, it} from 'vitest';
import {labDocumentOf} from '../src/contracts/lab-document.js';
import {SEC} from '../src/contracts/time.js';
import {parseLabDocument} from '../src/io/lab-schema.js';
import {evaluateLab} from '../src/sim/lab-checks.js';
import {createSimulation} from '../src/sim/simulation.js';
import {enarsiServices as lab} from '../src/sim/scenarios/enarsi-services.js';

function open() {
  const doc = parseLabDocument(labDocumentOf(lab));
  const sim = createSimulation({seed:doc.meta.seed});
  sim.loadTopology(doc.topology);
  sim.runToIdle();
  function apply(lines:readonly string[]) {
    const result = sim.configure('r1',lines);
    expect(result.lines.filter(l => !l.ok)).toEqual([]);
    sim.runToIdle();
  }
  const solve = () => apply(lab.solution!.R1!);
  const grade = () => {
    const {score, results} = evaluateLab(sim,lab);
    return {score, failed:results.filter(t => !t.pass).map(t => t.task)};
  };
  return {sim, apply, solve, grade};
}

describe('Evening shift service recovery', () => {
  it('starts with five independent faults and measures voice delivery after the repair', () => {
    const {apply, solve, grade} = open();
    expect(grade()).toEqual({score:0,failed:['operator','reject','time','reports','voice']});
    solve();
    expect(grade()).toEqual({score:100,failed:[]});
    apply(['interface Serial0/0/0','no service-policy output VOICE-FIRST','exit']);
    expect(grade()).toEqual({score:75,failed:['voice']});
  }, 30_000);

  it('requires the return monitor even when the request reaches the remote desk', () => {
    const {apply, solve, grade} = open();
    solve();
    apply(['interface Serial0/0/0','no ip flow monitor LINE input','exit']);
    expect(grade()).toEqual({score:80,failed:['reports']});
  }, 30_000);

  it('distinguishes time withdrawal from loss of collection, and timeout from rejection', () => {
    const {apply, solve, grade} = open();
    solve();
    apply(['no ntp trusted-key 17']);
    expect(grade()).toEqual({score:80,failed:['time']});
    apply(['ntp trusted-key 17','radius-server host 10.0.0.2 key OldDesk53']);
    expect(grade()).toEqual({score:65,failed:['operator','reject']});
  }, 30_000);

  it('loads the default collection port from startup and timestamps both directions of one connection', () => {
    const {sim, solve} = open();
    const collector = () => sim.device('r2')!.processes.get('ipfix')!.stateSnapshot().state;
    expect(collector()).toMatchObject({collectorPort:4739});
    solve();
    sim.hostRequest('pcv',{app:'http.get',url:'http://10.0.0.2/desk'});
    sim.runFor(30*SEC);
    const {records} = collector() as {records:Record<string,number|string>[]};
    const tcp = records.filter(r => r['protocol'] === 6);
    expect(tcp).toHaveLength(2);
    const request = tcp.find(r => r['destinationPort'] === 80)!;
    const response = tcp.find(r => r['sourcePort'] === 80)!;
    expect(request).toMatchObject({source:'192.168.1.10',destination:'10.0.0.2'});
    expect(response).toMatchObject({source:'10.0.0.2',destination:'192.168.1.10',destinationPort:request['sourcePort']});
    for (const record of tcp) {
      expect(record).toMatchObject({templateId:268,observationDomainId:5311,samplingInterval:2,exporterAddress:'10.0.0.1'});
      expect(record['flowStartMilliseconds']).toBeGreaterThan(0);
      expect(record['flowEndMilliseconds']).toBeGreaterThanOrEqual(Number(record['flowStartMilliseconds']));
    }
  });
});
