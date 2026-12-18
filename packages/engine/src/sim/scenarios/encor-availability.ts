import type { LabAssertion, ScenarioInfo } from '../../contracts/scenario.js';
import type { EndpointFile, EndpointFixture } from '../../contracts/security.js';
import { AVAILABILITY_CASES } from '../../core/availability.js';
import { availabilityPath } from '../../security/availability-report.js';
import { device, PC, topology } from './kit.js';

const seed = 55112;
function workstation(): EndpointFixture {
  const file = (path: string, directory: boolean): EndpointFile => ({
    path, kind: directory ? 'directory' : 'file', owner: directory ? 'admin' : 'designer',
    group: 'campus', mode: directory ? 0o755 : 0o600, classification: 0, content: '', acl: [], quarantined: false,
  });
  return {
    format: 'netforge.endpoint/1', os: 'linux', hostname: 'planning', groups: ['campus'],
    users: ['designer', 'admin'].map(id => ({
      id, name: id, groups: ['campus'], roles: [id], clearance: 0, administrator: id === 'admin', disabled: false, attributes: {},
    })),
    files: [file('/', true), file('/reports', true), file(availabilityPath, false)],
    policy: { accessModels: ['dac'], roleRules: [], attributeRules: [], applicationAllowlist: {enabled: false, paths: []},
      firewall: {enabled: true, defaultIn: 'deny', defaultOut: 'deny', rules: []}, protection: {enabled: true, quarantineOnExecute: true} },
    services: [], jobs: [],
  };
}

const expr = (source: string): LabAssertion => ({kind: 'expression', source});
const changes = "endpoint('PLANNING').events.filter(e => e.target === '" + availabilityPath
  + "' && e.outcome === 'allowed' && (e.action === 'availability.save' || e.action === 'file.write' || e.action === 'file.remove'))";
const hints = [
  'Compare the client port with the active controller after the election, while A is still offline.',
  'Look after detection has acted and before the peer link is repaired. Count the owners in both designs.',
  'Compare local forwarding with the helper state during the restart.',
  'Find the point where a relevant change ends assistance before the restart completes.',
  'Find an instant after grace expires and before the slower router has finished.',
];

export const encorAvailability: ScenarioInfo = {
  name: 'encor-availability-model', category: 'ccnp-lab', labType: 'guided', course: 'Enterprise core',
  topic: 'High availability', title: 'When does the service survive?',
  description: 'Compare two designs under the same failure. Back five decisions with the state of the network at a specific second.',
  concept: 'availability', seed, version: 1, requires: [PC], difficulty: 2, estimatedMinutes: 32,
  tags: ['high availability', 'chassis', 'NSF', 'graceful restart', 'conceptual'],
  objectives: [
    'Identify which links survive the loss of a physical member.',
    'Explain how two virtual chassis owners can appear and how detection limits the damage.',
    'Distinguish local forwarding continuity from a routing neighbor’s grace interval.',
  ],
  instructions: [
    '## Campus change review', '',
    'Open the [availability model](concept:availability). This is a conceptual comparison with illustrative times. PLANNING stores your report.',
    '', '## Record each decision', '',
    '1. Choose a case and run the comparison. Both designs start together. Pause or use the time slider to examine a particular second.',
    '2. Choose the outcome for the original design and the explanation that accounts for the difference. Select a second that demonstrates the failure while the alternative is working.',
    '3. Save the decision. A correct prediction with evidence from before the incident is incomplete. Use the next case and repeat.',
    '4. Check your work in Labs. You can revise individual decisions and export the saved report from the model.',
    '', '## Review questions', '',
    ...AVAILABILITY_CASES.map(c => '- ' + c.question),
  ].join('\n'),
  build() {
    const desk = device('planning', PC, 'PLANNING', 420, 280);
    desk.endpoint = workstation();
    const world = topology(seed, [desk], [], ['Compare five availability failures'],
      'Open the Availability concept tool. PLANNING stores the verified decisions.', {profile: 'P3'});
    world.schema = 'netforge.topology/1.5';
    world.security = {at: 0};
    return world;
  },
  tasks: AVAILABILITY_CASES.map((c, i) => ({
    id: c.id, title: c.label, points: 20, description: c.question, hint: hints[i]!, feedbackOnFail: hints[i]!,
    assertions: [
      expr(`(${changes}.map(e => e.action).at(-1) ?? '') === 'availability.save'`),
      expr(`(${changes}.map(e => e.reason).at(-1) ?? '').includes(' ${c.id} ')`),
    ],
  })),
};
