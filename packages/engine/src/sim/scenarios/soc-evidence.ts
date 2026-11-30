import type { EndpointFile, EndpointFixture } from '../../contracts/security.js';
import type { LabAssertion, ScenarioInfo } from '../../contracts/scenario.js';
import { device, PC, topology } from './kit.js';

const source = '/records/incident.log';
const archive = '/exports/IR-19.evidence.json';
const digest = '393c1b6c29e09699dd3abb612b9acfb1254d2c93cbd96e21522edbe6bba8f706';
const exhibit = '2026-02-03T09:14:00Z case=IR-19 service=library result=restored\n';
const event = (actor: string, action: string, target: string, extra = ''): LabAssertion => ({
  kind: 'expression', source: `endpoint('REVIEW').events.some(e => e.actor === '${actor}' && e.action === '${action}' && e.target === '${target}' && e.outcome === 'allowed'${extra})`,
});

function evidenceWorkstation(): EndpointFixture {
  const entry = (path: string, kind: 'file' | 'directory', mode: number, content = ''): EndpointFile =>
    ({ path, kind, owner: 'records', group: 'case-team', mode, content, classification: 0, acl: [], quarantined: false });
  return {
    format: 'netforge.endpoint/1', os: 'linux', hostname: 'review',
    groups: ['case-team'], users: ['analyst', 'archivist', 'records'].map(id => ({
      id, name: id, groups: ['case-team'], roles: [id], clearance: 0, administrator: id === 'records', disabled: false, attributes: {},
    })),
    files: [entry('/', 'directory', 0o755), entry('/records', 'directory', 0o555), entry('/exports', 'directory', 0o770),
      entry(source, 'file', 0o444, exhibit)],
    policy: { accessModels: ['dac'], roleRules: [], attributeRules: [], applicationAllowlist: { enabled: false, paths: [] },
      firewall: { enabled: true, defaultIn: 'deny', defaultOut: 'deny', rules: [] }, protection: { enabled: true, quarantineOnExecute: true } },
    services: [], jobs: [],
  };
}

export const socEvidence: ScenarioInfo = {
  name: 'soc-evidence', title: 'Preserve a log across a custody handoff', category: 'security-lab', labType: 'guided',
  course: 'Security operations', topic: 'Evidence handling', version: 1, seed: 42009, difficulty: 2, estimatedMinutes: 25,
  description: 'Hash the original recovery log, annotate its provenance, transfer it to the archivist and export a verifiable evidence file.',
  objectives: ['Verify the source digest', 'Document a custody transfer', 'Export and verify the evidence package'],
  instructions: [
    '## Case IR-19', '', 'The library service came back online at 09:14 UTC. The service owner supplied a recovery log and an independent SHA-256 receipt of `' + digest + '`. Preserve the original and prepare a package for the school archive.',
    '', '## Collect as analyst', '',
    'Open REVIEW’s Endpoint workspace with the analyst account. Run `sha256sum /records/incident.log`. Compare every digit with the receipt. Use `evidence collect /records/incident.log` to record who acquired the original and when.',
    'Use `evidence note /records/incident.log "IR-19 library recovery log from service owner"` to identify the case and provenance. Then use `evidence handoff /records/incident.log archivist`.',
    '', '## Archive the evidence', '',
    'Use the endpoint account selector to switch to archivist. Run `evidence export /records/incident.log /exports/IR-19.evidence.json` followed by `evidence verify /exports/IR-19.evidence.json`. Open Files and choose Download evidence on the exported package to keep the original bytes and custody history together.',
  ].join('\n'),
  build() {
    const review = device('review', PC, 'REVIEW', 170, 160);
    review.endpoint = evidenceWorkstation();
    return { ...topology(42009, [review], [], ['Preserve the IR-19 recovery log'], 'Review the original on the evidence workstation.', { profile: 'P3' }),
      schema: 'netforge.topology/1.5' };
  },
  tasks: [
    { id: 'collect', title: 'Match the owner’s receipt and collect the original', description: 'The analyst hashes and collects the supplied bytes.', points: 30,
      assertions: [event('analyst', 'file.hash', source, ` && e.reason === 'SHA-256 ${digest}'`),
        event('analyst', 'evidence.collect', source, ` && e.reason === '${digest}'`),
        { kind: 'expression', source: `endpoint('REVIEW').fixture.files.some(f => f.path === '${source}' && f.content === ${JSON.stringify(exhibit)})` }] },
    { id: 'custody', title: 'Annotate provenance and transfer custody', description: 'The analyst identifies IR-19 and the service owner, then transfers custody to the archivist.', points: 35,
      assertions: [event('analyst', 'evidence.note', source, " && e.reason.includes('IR-19') && e.reason.includes('service owner')"),
        event('analyst', 'evidence.handoff', source, " && e.reason === 'archivist'")] },
    { id: 'archive', title: 'Export and verify the package', description: 'The receiving archivist exports the evidence and validates the retained package.', points: 35,
      assertions: [event('archivist', 'evidence.export', source, ` && e.reason === '${archive}'`),
        { kind: 'expression', source: `endpoint('REVIEW').events.some(s => s.actor === 'archivist' && s.target === '${archive}' && s.action === 'evidence.seal' && s.outcome === 'allowed' && endpoint('REVIEW').events.filter(v => v.actor === 'archivist' && v.target === '${archive}' && v.action === 'evidence.verify' && v.outcome === 'allowed').at(-1).reason === s.reason)` },
        { kind: 'expression', source: `endpoint('REVIEW').events.filter(e => e.target === '${archive}' && e.outcome === 'allowed' && (e.action === 'file.write' || e.action === 'file.remove' || e.action === 'evidence.verify')).at(-1).action === 'evidence.verify'` },
        { kind: 'expression', source: `endpoint('REVIEW').fixture.files.some(f => f.path === '${archive}' && f.content.includes('${digest}') && f.content.includes('IR-19'))` }] },
  ],
};
