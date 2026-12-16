import type { LabAssertion, ScenarioInfo } from '../../contracts/scenario.js';
import type { EndpointFile, EndpointFixture, EndpointService, IncidentReview } from '../../contracts/security.js';
import { HOUR, SEC } from '../../contracts/time.js';
import { incidentLessons } from '../../curriculum/security-operations/incident-lessons.js';
import { evidenceDigest } from '../../security/evidence.js';
import { SecurityEndpoint } from '../../security/endpoint.js';
import { detect, detectorReceipt, reviewReceipt } from '../../security/incident-desk.js';
import { searchObservations } from '../../security/log-search.js';
import { caseTopology, jsonLines, log } from './soc-log-investigations.js';
import { shiftCases, type ShiftCase } from './soc-incident-cases.js';

type Response = NonNullable<ShiftCase['response']>;
const executableText = (name: string) => 'Inert school service fixture ' + name;

function responseHost(base: EndpointFixture, { job, executable, recover }: Response) {
  const file = (name: string): EndpointFile => ({
    path: name ? '/bin/' + name : '/bin', kind: name ? 'file' : 'directory', mode: 0o555, owner: 'records',
    group: 'operations', classification: 0, content: name ? executableText(name) : '', acl: [], quarantined: false,
  });
  const service = (id: string, port: number, enabled: boolean): EndpointService => ({
    id, executable: '/bin/' + id, user: 'analyst', arguments: [], enabled, listen: { protocol: 'tcp', port },
  });
  const services = [service('portal', 8080, true)];
  if (recover) services.push(service('archive', 8443, false));
  const fixture: EndpointFixture = {
    ...base, users: base.users.map(user => ({ ...user, administrator: user.id === 'analyst', disabled: user.id === 'records' })),
    files: [...base.files, file(''), ...services.map(item => file(item.id)), file(executable)], services,
    jobs: [{ id: job, executable: '/bin/' + executable, user: 'analyst', at: 0, interval: SEC, runs: 1, arguments: [], enabled: true }],
    policy: { ...base.policy, firewall: { ...base.policy.firewall, rules: services.map(service => ({
      id: service.id, direction: 'in', protocol: 'tcp', action: 'allow', remote: '192.0.2.0/24', localPort: service.listen!.port,
    })) } },
  };
  // The incident is in progress even when the interactive simulation starts paused.
  const endpoint = new SecurityEndpoint(fixture);
  endpoint.advance(0);
  return endpoint.checkpoint();
}

const expr = (source: string): LabAssertion => ({ kind: 'expression', source });
const host = "endpoint('REVIEW')";
const events = host + ".events.filter(e => e.actor === 'analyst' && e.outcome === 'allowed')";
const latest = (test: string, property: 'sequence' | 'reason' | 'action') =>
  '(' + events + '.filter(e => ' + test + ').map(e => e.' + property + ').at(-1) ?? ' + (property === 'sequence' ? '0' : "''") + ')';
const sequence = (test: string) => latest(test, 'sequence');
function allowedService(id: string, port: number, index: number) {
  const rules = host + '.fixture.policy.firewall.rules';
  return expr(`${rules}.length > ${index} && ${rules}.at(${index}).id === '${id}' && ${rules}.some(r => r.id === '${id}' && r.direction === 'in' && r.protocol === 'tcp' && r.action === 'allow' && r.localPort === ${port} && r.remotePort === undefined && r.remote === '192.0.2.0/24')`);
}

function responseProof({ job, executable, recover }: Response): LabAssertion[] {
  const path = '/bin/' + executable;
  const isolated = sequence("e.action === 'file.quarantine' && e.target === '" + path + "'");
  const removed = sequence("e.action === 'job.remove' && e.target === '" + job + "'");
  const checks = [
    expr(`${host}.fixture.files.some(f => f.path === '${path}' && f.quarantined && f.content === '${executableText(executable)}')`),
    expr(`${host}.processes.some(p => p.executable === '${path}' && p.state === 'quarantined') && !${host}.processes.some(p => p.executable === '${path}' && p.state === 'running')`),
    expr(`!${host}.fixture.jobs.some(j => j.id === '${job}') && ${removed} > 0 && ${isolated} > 0`),
    expr(`${host}.processes.filter(p => p.service === 'portal').length === 1 && ${host}.processes.some(p => p.service === 'portal' && p.pid === 1 && p.state === 'running')`),
    expr(`${host}.sockets.some(s => s.pid === 1 && s.state === 'listening' && s.localPort === 8080)`),
    expr(`${host}.fixture.policy.firewall.enabled && ${host}.fixture.policy.firewall.defaultIn === 'deny'`),
    allowedService('portal', 8080, 0),
  ];
  if (recover) {
    const restored = sequence("e.action === 'service.start' && e.target === 'archive'");
    checks.push(expr(`${restored} > ${isolated} && ${restored} > ${removed}`),
      expr(`${host}.processes.some(p => p.service === 'archive' && p.state === 'running') && ${host}.sockets.some(s => s.state === 'listening' && s.localPort === 8443)`),
      allowedService('archive', 8443, 1));
  }
  return checks;
}

function rubric(item: ShiftCase) {
  const text = jsonLines(item.records);
  const sha256 = evidenceDigest(text);
  const hits = searchObservations(text, []);
  function receipt([finding, ...ids]: ShiftCase['initial'], state: IncidentReview['state'], confidence: IncidentReview['confidence']) {
    const ordered = hits.filter(hit => ids.includes(hit.id)).map(hit => hit.id);
    if (ordered.length !== ids.length) throw new Error('Unknown observation in ' + item.key);
    return reviewReceipt(sha256, { finding, ids: ordered, state, confidence, at: 0, note: '' });
  }
  const start = receipt(item.initial, 'investigating', 'high');
  const final = receipt(item.final, item.state, item.confidence);
  const forKey = "e.target === '" + item.key + "'";
  const review = forKey + " && e.action === 'siem.review'";
  const last = forKey + " && (e.action === 'siem.review' || e.action === 'siem.report')";
  const triage = [
    expr(`${events}.some(e => ${forKey} && e.action === 'siem.review' && e.reason === '${start}')`),
  ];
  if (item.detector) {
    const proof = detectorReceipt(log, sha256, detect(hits, item.detector.split(' ')));
    triage.push(expr(`${latest("e.action === 'siem.detect' && e.target === '" + log + "'", 'reason')} === '${proof}'`));
  }
  if (item.response?.recover) triage.push(expr('range().scopeAccepted === true'));
  const decision = [expr(`${latest(review, 'reason')} === '${final}'`), ...(item.response ? responseProof(item.response) : [])];
  if (item.response) {
    const done = item.response.recover ? "e.action === 'service.start' && e.target === 'archive'" : "e.action === 'job.remove'";
    decision.push(expr(`${sequence(review)} > ${sequence(done)} && ${sequence(review)} > ${sequence("e.action === 'file.quarantine'")}`));
  }
  const handoff = [
    expr(`${latest(last, 'action')} === 'siem.report' && ${latest(last, 'reason')}.startsWith('${final} | ')`),
    expr(`(${host}.incidents ?? []).some(c => c.owner === 'analyst' && c.id === '${item.key}' && c.sha256 === '${sha256}' && ${item.terms.map(term => "c.history.at(-1).note.toLowerCase().includes('" + term + "')").join(' && ')})`),
    expr(`!${host}.events.some(e => e.target === '${log}' && e.outcome === 'allowed' && (e.action === 'file.write' || e.action === 'file.remove' || e.action === 'file.quarantine'))`),
  ];
  return { triage, decision, handoff };
}

export const incidentLabs: ScenarioInfo[] = incidentLessons.map(lesson => {
  const { slug, title, topic, minutes, objectives } = lesson;
  const item = shiftCases[slug];
  const { key, seed, records, brief, first, second, note, response } = item;
  const { triage, decision, handoff } = rubric(item);
  const capstone = response?.recover;
  return {
    name: 'soc-' + slug, title, topic, seed, estimatedMinutes: minutes, objectives, description: objectives.join('. ') + '.',
    category: 'security-lab', course: 'Security operations', labType: response ? 'troubleshoot' : 'guided', difficulty: response ? 3 : 2, version: 1,
    instructions: [
      '## Shift ticket ' + key, brief,
      'Open REVIEW → Desktop → Endpoint workspace → Incident desk. Use the analyst account. Load the timeline and compare the observations in UTC. The records are simulated.',
      '## 1. Investigate',
      first, 'Select the initial evidence and open case `' + key + '`. Save an investigating review with high confidence in the direct observation, your finding code and a short explanation.',
      '## 2. Decide', second, ...(response ? ['After using Terminal, return to Incident desk, load the timeline and select the case in the queue to continue the review.'] : []),
      'Update the selection as needed. Record the disposition with high confidence for a verified outcome or medium confidence for a plausible inference. Use resolved for a completed local ticket and escalated for a finding that needs further investigation.',
      '## 3. Hand off', note + ' Put this information in the final reason. Save the review and download the case report. For a correction, return to investigating, save the revised disposition and export again.',
    ].join('\n\n'),
    build() {
      const world = caseTopology(seed, records, response ? fixture => responseHost(fixture, response) : undefined);
      if (capstone) world.security = { at: 0, range: {
        format: 'netforge.range/1', id: 'soc-capstone', scopeVersion: 1, title, purpose: 'Triage and recover only the simulated services on REVIEW. Preserve the supplied evidence and portal availability.',
        learnerActor: 'responder', actors: [{ id: 'responder', role: 'blue', devices: ['review'] }],
        targets: [{ device: 'review', label: 'REVIEW incident workstation', actions: ['endpoint-command'], principals: { responder: 'analyst' } }],
        duration: HOUR, maxActions: 128, maxConcurrent: 1,
      } };
      return world;
    },
    tasks: [
      { id: 'triage', title: objectives[0], description: first, points: 30, assertions: triage },
      { id: 'decision', title: objectives[1], description: second, points: 45, assertions: decision, dependsOn: ['triage'] },
      { id: 'handoff', title: objectives[2], description: note + ' Export the latest review.', points: 25, assertions: handoff, dependsOn: ['decision'] },
    ],
  };
});
