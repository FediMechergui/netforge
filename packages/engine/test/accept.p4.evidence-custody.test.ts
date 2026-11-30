import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { courseById, SECURITY_OPERATIONS_OBJECTIVES } from '../src/curriculum/index.js';
import { SecurityEndpoint } from '../src/security/endpoint.js';
import { EndpointShell } from '../src/security/endpoint-shell.js';
import { evidencePacket, verifyEvidence } from '../src/security/evidence.js';
import { evaluateLab } from '../src/sim/lab-checks.js';
import { createSimulation } from '../src/sim/simulation.js';
import { socEvidence as lab } from '../src/sim/scenarios/soc-evidence.js';
import { endpointFixture } from './security.endpoint-fixture.js';

const original = '/records/incident.log', output = '/exports/IR-19.evidence.json';
const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

describe('SOC evidence acquisition, handoff and export', () => {
  it('hashes actual UTF-8 bytes on both endpoint operating systems and refuses unreadable files', () => {
    for (const os of ['linux', 'windows'] as const) {
      const endpoint = new SecurityEndpoint(endpointFixture(os));
      const shell = new EndpointShell(endpoint, 'alice'), other = new EndpointShell(endpoint, 'bob');
      const path = (os === 'windows' ? 'C:' : '') + '/docs/notes.txt';
      expect(endpoint.write('alice', path, 'Évidence\r\n日\n').ok).toBe(true);
      expect(shell.execute('sha256sum ' + path)).toMatchObject({ ok: true, output: sha('Évidence\r\n日\n') + '  ' + path });
      expect(shell.execute('Get-FileHash ' + path).output).toContain(sha('Évidence\r\n日\n').toUpperCase());
      expect(other.execute('sha256sum ' + path).ok).toBe(false);
      expect(endpoint.snapshot().events.at(-1)).toMatchObject({ action: 'file.hash', outcome: 'denied' });
    }
  });
  it('refuses an unreadable handoff and catches changes before creating an export', () => {
    const endpoint = new SecurityEndpoint(endpointFixture()), shell = new EndpointShell(endpoint, 'alice');
    expect(shell.execute('evidence collect /docs/notes.txt').ok).toBe(true);
    expect(shell.execute('evidence handoff /docs/notes.txt bob')).toMatchObject({ ok: false, output: expect.stringContaining('read access') });
    expect(shell.execute('echo revised > /docs/notes.txt').ok).toBe(true);
    expect(shell.execute('evidence export /docs/notes.txt /docs/changed.evidence.json')).toMatchObject({ ok: false, output: expect.stringContaining('changed since collection') });
    expect(endpoint.snapshot().fixture.files.some(file => file.path === '/docs/changed.evidence.json')).toBe(false);
  });
  it('respects the original, the recorded owner and order, and validates a saved and reopened package', () => {
    expect(courseById('cyberops')!.modules.flatMap(m => m.lessons).find(l => l.lab === lab.name)?.theory).toContain('independent channel');
    expect(SECURITY_OPERATIONS_OBJECTIVES.filter(o => o.lab === lab.name).map(o => o.task)).toEqual(lab.tasks!.map(t => t.id));
    const sim = createSimulation({ seed: lab.seed! });
    sim.loadTopology({ ...lab.build(), lab: { name: lab.name, version: 1 } });
    sim.runToIdle();
    const run = (actor: string, command: string) => sim.securityCommand({ kind: 'endpoint-command', device: 'review', principal: actor, command });
    const grade = () => evaluateLab(sim, lab);
    expect(grade().score).toBe(0);
    expect(run('analyst', 'echo altered > ' + original).ok).toBe(false);
    expect(run('analyst', 'sha256sum ' + original).ok).toBe(true);
    expect(run('analyst', 'evidence collect ' + original).ok).toBe(true);
    expect(grade().score).toBe(30);
    expect(run('archivist', 'evidence note ' + original + ' premature').ok).toBe(false);
    expect(run('analyst', 'evidence note ' + original + ' "IR-19 library log from service owner"').ok).toBe(true);
    expect(run('analyst', 'evidence handoff ' + original + ' archivist').ok).toBe(true);
    expect(grade().score).toBe(65);
    expect(run('analyst', 'evidence export ' + original + ' ' + output).ok).toBe(false);
    expect(run('archivist', 'evidence export ' + original + ' ' + original).ok).toBe(false);
    expect(run('archivist', 'evidence export ' + original + ' ' + output).ok).toBe(true);
    expect(run('archivist', 'evidence export ' + original + ' ' + output).ok).toBe(false);
    expect(run('archivist', 'evidence verify ' + output).ok).toBe(true);
    const solved = grade();
    expect(solved, JSON.stringify(solved.results)).toMatchObject({ score: 100, total: 100 });
    const file = sim.endpointState('review')!.fixture.files.find(f => f.path === output)!;
    const packet = verifyEvidence(file.content);
    expect(packet.sha256).toBe(sha(packet.content));
    expect(packet.custody.map(e => [e.action, e.actor])).toEqual([['collect','analyst'], ['note','analyst'], ['handoff','analyst']]);
    const restored = createSimulation({ seed: lab.seed! });
    restored.loadTopology(sim.exportTopology());
    expect(evaluateLab(restored, lab).score).toBe(100);
    expect(() => verifyEvidence(file.content.replace('result=restored', 'result=missing'))).toThrow('bytes');
    expect(() => verifyEvidence(file.content.replace('log from service owner', 'log from unknown owner'))).toThrow('manifest');
    const altered = packet.custody.map(entry => entry.action === 'note' ? { ...entry, detail: 'Rewritten note' } : entry);
    const resealed = evidencePacket(packet.host, packet.source, packet.content, altered, packet.exportedBy, packet.exportedAt);
    expect(run('archivist', "echo '" + JSON.stringify(resealed) + "' > " + output).ok).toBe(true);
    expect(run('archivist', 'evidence verify ' + output).ok).toBe(true);
    expect(grade().score).toBe(65);
    expect(run('archivist', 'echo invalid > ' + output).ok).toBe(true);
    expect(run('archivist', 'evidence verify ' + output).ok).toBe(false);
    expect(grade().score).toBe(65);
  });
});
