import type {LabAssertion, ScenarioInfo} from '../../contracts/scenario.js';
import {PROVIDER_STUDIES} from '../../core/provider.js';
import {providerPath} from '../../security/provider-report.js';
import {device, PC, topology} from './kit.js';
import {planningDesk} from './planning.js';

const seed = 55113;
const expr = (source: string): LabAssertion => ({kind: 'expression', source});
const edits = "endpoint('PLANNING').events.filter(e => e.target === '" + providerPath
  + "' && e.outcome === 'allowed' && (e.action === 'provider.save' || e.action === 'file.write' || e.action === 'file.remove'))";
const hints = {
  push: 'Find the first pair of stacks leaving PE-W. Record the transport label before the VPN label.',
  swap: 'Compare the labels that P1 sends to P2. Only the outer binding changed.',
  pop: 'At P2, count the remaining labels for A. Has the packet reached the customer yet?',
  service: 'Use the east edge lookup that selects the customer. Record what leaves the provider.',
  transit: 'Follow the first trace to the missing outer label entry. Record the forwarding outcome there.',
  binding: 'Check where the old VPN label becomes the top label and which router tries to use it.',
};
export const encorProvider: ScenarioInfo = {
  name: 'encor-provider-labels', category: 'ccnp-lab', labType: 'guided', course: 'Enterprise core',
  title: 'Two customers, one provider path', topic: 'MPLS forwarding',
  description: 'Compare MPLS label stacks hop by hop. Diagnose a missing transit entry and a stale VPN label. This conceptual model uses preinstalled forwarding tables.',
  concept: 'provider', seed, version: 1, requires: [PC], difficulty: 2, estimatedMinutes: 36,
  tags: ['MPLS', 'VPN label', 'VRF', 'penultimate hop popping', 'conceptual'],
  objectives: [
    'Trace the outer and inner labels across four provider routers.',
    'Explain why overlapping customer routes remain separate.',
    'Locate the first failed lookup in two different incidents.',
  ],
  instructions: [
    '## Provider operations', '',
    'Amber and Teal both reach 10.70.0.7 through the same backbone. The [MPLS explorer](concept:provider) compares two 500-byte IP packets per case. The label bindings are supplied. PLANNING stores your evidence.',
    '', '## Investigate all six cases', '',
    '1. Run both traces. Select a router operation where you can see the change described in the question.',
    '2. Read the outgoing stack of trace A from top to bottom. Type the labels separated by a slash, such as `51/82`. Use `IP` for plain IP delivery and `DROP` for a discarded packet.',
    '3. Explain the difference using both lookups. Save the step, output and explanation. Each case needs all three.',
    '4. Check your work. Revise any case and export your report with the two complete paths.',
    '', '## Review questions', '', ...PROVIDER_STUDIES.map(c => '- ' + c.question),
  ].join('\n'),
  build() {
    const desk = device('planning', PC, 'PLANNING', 420, 280);
    desk.endpoint = planningDesk(providerPath);
    const world = topology(seed, [desk], [], ['Trace two provider services'],
      'Open the MPLS concept tool to compare the paths and save your findings.', {profile:'P3'});
    world.schema = 'netforge.topology/1.5';
    world.security = {at: 0};
    return world;
  },
  tasks: PROVIDER_STUDIES.map(c => ({
    id: c.id, title: c.label, points: c.id === 'pop' || c.id === 'service' ? 20 : 15,
    description: c.question, hint: hints[c.id], feedbackOnFail: hints[c.id],
    assertions: [
      expr(`(${edits}.map(e => e.action).at(-1) ?? '') === 'provider.save'`),
      expr(`(${edits}.map(e => e.reason).at(-1) ?? '').includes(' ${c.id} ')`),
    ],
  })),
};
