import { expect, it } from 'vitest';
import type { AclRow } from '../src/contracts/tables.js';
import { SEC } from '../src/contracts/time.js';
import { evaluateAcl, readAcls } from '../src/core/acl.js';
import { aclTrafficWorld, ACL_IN } from './acl-p3c.world.js';
import { ofKind, ping } from './sim.harness.js';

it('connects the live packet decision, stored ACE, counter and read-only workbench trail', () => {
  const sim = aclTrafficWorld();
  const deny = 'deny tcp host 192.168.10.10 host 192.168.20.100 eq www log';
  expect(sim.configure('r', ['ip access-list extended EDGE', `10 ${deny}`, '20 permit icmp 192.168.10.0 0.0.0.255 any', '30 permit ip any any', 'exit', `interface ${ACL_IN}`, 'ip access-group EDGE in']).ok).toBe(true);
  const list = readAcls(sim.device('r')!.running).get('EDGE')!;
  const syn = { family: 4 as const, src: '192.168.10.10', dst: '192.168.20.100', proto: 6, srcPort: 49152, dstPort: 80, tcpFlags: 2 };
  const before = JSON.stringify([sim.snapshot(), sim.journal(), sim.trace(0)]);
  expect(evaluateAcl(list, syn)).toMatchObject({ action: 'deny', seq: 10, trail: [{ seq: 10, result: 'match' }] });
  expect(evaluateAcl(list, { ...syn, src: '192.168.10.11' }).trail).toMatchObject([
    { seq: 10, result: 'miss', failed: 'source' }, { seq: 20, result: 'miss', failed: 'protocol' }, { seq: 30, result: 'match' },
  ]);
  expect(JSON.stringify([sim.snapshot(), sim.journal(), sim.trace(0)])).toBe(before);
  const echo = ping(sim, 'pc1', syn.dst);
  expect(echo.text).toContain('Sent 5, received 5, lost 0');
  const row20 = sim.device('r')!.tables.get<AclRow>('acl')!.get('4|EDGE|20')!;
  expect(row20).toMatchObject({ matches: 5, lastIface: ACL_IN, lastDir: 'in' });
  expect(sim.pdu(row20.lastPdu!)!.get('icmpv4.type')).toBe(8);
  sim.hostRequest('pc1', { app: 'http.get', url: `http://${syn.dst}/` }); sim.runFor(20 * SEC);
  const drops = ofKind(sim.trace(0).events, 'drop').filter((e) => e.device === 'r' && e.reason === 'acl-deny');
  expect(drops.length).toBeGreaterThan(0);
  for (const drop of drops) expect(drop.rule).toMatchObject({ family: 4, table: 'acl', key: '4|EDGE|10', seq: 10, config: { context: [['ip', 'access-list', 'extended', 'EDGE']], line: deny.split(' ') } });
  expect(sim.aclLists!('r').find((l) => l.name === 'EDGE')!.entries[0]).toMatchObject({ seq: 10, text: deny, matches: drops.length });
  const selected = sim.traceQuery({ from: 0, limit: 10000, filter: { reasons: ['acl-deny'] } });
  expect(selected.events.map((e) => e.event)).toEqual(ofKind(sim.trace(0).events, 'drop').filter((e) => e.reason === 'acl-deny'));
});
