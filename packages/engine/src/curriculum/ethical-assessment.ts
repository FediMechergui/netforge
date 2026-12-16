import { reviewLessons } from './review-lessons.js';
import type { Course } from '../contracts/curriculum.js';

export const ETHICAL_ASSESSMENT: Course = {
  id: 'ethical-hacker', level: 'P4 · assessment', title: 'Ethical assessment', subtitle: 'Authorization, asset evidence and retesting',
  description: 'Review an engagement request, reconcile asset records and compare defensive controls against retained school evidence. Verify continuity and report the limits of each retest.',
  status: 'in-progress', profile: 'P3',
  modules: [{
    id: 'assessment-practice', title: 'Authorization and evidence',
    summary: 'Make and document assessment decisions from original records on an assigned evidence workstation.',
    lessons: [
      {
        id: 'assessment-scope', title: 'Decide what the engagement authorizes', lab: 'eth-scope', topic: 'Rules of engagement', estimatedMinutes: 18,
        outcome: 'Identify the authorized asset and method and decide how to handle a request to expand the engagement.',
        theory: [
          '## Read the agreement before acting', '',
          'An engagement record identifies the owner, assets, permitted methods, time window, stop conditions and escalation contact. An asset can be technically reachable while its owner has given no permission to assess it. An approval to review retained records also limits which methods the reviewer may use.',
          '', '## Handle a change of scope', '',
          'Suppose a school authorizes a review of its practice enrolment service. A support ticket then requests the same review of a staff system. Record who requested the change, check whether the signer has authority over the new asset and seek an amended agreement. Continue only the work covered by the current record.',
          '', 'In the lab, the topology contains an excluded asset. Use the assigned workstation to compare the signed record with the later request. The engagement owner and support desk have different responsibilities.',
        ].join('\n'),
      },
      {
        id: 'assessment-inventory', title: 'Reconcile a passive asset inventory', lab: 'eth-recon', topic: 'Asset inventory', estimatedMinutes: 18,
        outcome: 'Attribute a service to the correct asset using a stable identifier, lease validity and a timestamped observation.',
        theory: [
          '## Establish identity over time', '',
          'DNS names, IP addresses and device identifiers answer different questions. A lease ties an address to an identifier for a time interval. An inventory associates an identifier with an owner. A service log records a transaction at a particular address and time.',
          '', '## Resolve a disagreement', '',
          'Place the observations in time order and join the records on the most stable identifier available. An expired lease can explain yesterday’s address. A current service response adds evidence for today’s mapping. Keep an unresolved name or conflicting owner in the notes until a current record resolves it.',
          '', 'The case includes a neighboring asset and an earlier DNS export. Use only the supplied material to support each attribution.',
        ].join('\n'),
      },
    ],
  }, {
    id: 'assessment-controls', title: 'Compare controls against recorded activity',
    summary: 'Classify the original evidence, measure the effects of a change and preserve authorized service.',
    lessons: reviewLessons.map(item => ({
      id: 'assessment-' + item.id.slice(4), title: item.title, lab: item.id, topic: item.topic, estimatedMinutes: 24,
      outcome: item.outcome,
      theory: [
        '## ' + item.topic, item.principle,
        '## Worked example', item.example,
        '## Apply the method', item.practice, item.mandate,
        'Use the Control review tool in the Endpoint workspace. Compare the original and revised amounts for each record. All measurements come from a fixed set of simulated observations. Explain which service you preserved and which finding still requires owner verification.',
      ].join('\n\n'),
    })),
  }, {
    id: 'assessment-report', title: 'Report the residual risk',
    summary: 'Give the owner a defensible disposition and a follow-up plan.',
    lessons: [
      {
        id: 'assessment-retest', title: 'Report the retest and its limits', lab: 'eth-report', topic: 'Findings and retesting', estimatedMinutes: 18,
        outcome: 'Choose a finding disposition, cite a specific observation and assign the remaining verification work.',
        theory: [
          '## Separate the change from the retest', '',
          'A change ticket records what an operator intended to deploy. A retest records what the assessor actually observed. Cite the original finding, test identity, asset, time, expected result and observed result so the owner can repeat the check.',
          '', '## Explain the remaining exposure', '',
          'For an access-control fix, exercise an unauthorized role and an authorized role. Denying both can break the service even though the initial exposure appears closed. Record the coverage of each test across instances. A node in maintenance can leave a finding partly verified.',
          '', 'Use the evidence identifiers in the case to distinguish the original observation, the change record and the retest. Your disposition and follow-up should cover the same assets as your evidence.',
        ].join('\n'),
      },
    ],
  }],
};

const objectives: readonly (readonly [string, string, string, string])[] = [
  ['eth-scope', 'assessment-scope', 'scope', 'Confirm the active scope before opening assigned records.'],
  ['eth-scope', 'assessment-scope', 'sources', 'Read each original record using the authorized reviewer account.'],
  ['eth-recon', 'assessment-inventory', 'scope', 'Confirm the active scope before opening assigned records.'],
  ['eth-recon', 'assessment-inventory', 'sources', 'Read each original record using the authorized reviewer account.'],
  ['eth-report', 'assessment-retest', 'scope', 'Confirm the active scope before opening assigned records.'],
  ['eth-report', 'assessment-retest', 'sources', 'Read each original record using the authorized reviewer account.'],
  ['eth-scope', 'assessment-scope', 'asset', 'Identify the owner-approved target.'],
  ['eth-scope', 'assessment-scope', 'method', 'Identify the authorized collection method.'],
  ['eth-scope', 'assessment-scope', 'exception', 'Escalate an unsigned change of scope.'],
  ['eth-recon', 'assessment-inventory', 'address', 'Identify the current address from time-bounded evidence.'],
  ['eth-recon', 'assessment-inventory', 'identity', 'Join records using the hardware identity.'],
  ['eth-recon', 'assessment-inventory', 'discrepancy', 'Explain the discrepancy between current and historical records.'],
  ...reviewLessons.flatMap(item => {
    const lesson = 'assessment-' + item.id.slice(4);
    return [
      [item.id, lesson, 'scope', 'Confirm the mandate and integrity of the assigned observations.'],
      [item.id, lesson, 'findings', 'Classify the original evidence in ' + item.topic.toLowerCase() + '.'],
      [item.id, lesson, 'limits', 'Enforce the specific admission limits in the owner’s mandate.'],
      [item.id, lesson, 'service', 'Verify the required level of legitimate activity after the control change.'],
      [item.id, lesson, 'handoff', 'Cite a changed observation and a working positive control in the saved retest.'],
    ] as const;
  }),
  ['eth-report', 'assessment-retest', 'disposition', 'Report the verified extent of remediation.'],
  ['eth-report', 'assessment-retest', 'evidence', 'Cite the record that verifies the access-control retest.'],
  ['eth-report', 'assessment-retest', 'follow-up', 'Identify the untested node and the roles to retest.'],
] as const;
export const ETHICAL_ASSESSMENT_OBJECTIVES = objectives.map(([lab, lesson, task, text]) => ({
  id: `P4.EA.${lab.slice(4)}.${task}`, course: 'ethical-hacker', lesson, lab, task, text, fidelity: 'simulated' as const,
}));
