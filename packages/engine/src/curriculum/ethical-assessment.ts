import type { Course } from '../contracts/curriculum.js';

export const ETHICAL_ASSESSMENT: Course = {
  id: 'ethical-hacker', level: 'P4 · assessment', title: 'Ethical assessment', subtitle: 'Authorization, asset evidence and retesting',
  description: 'Review an engagement request, reconcile conflicting asset records and report exactly what a remediation retest established.',
  status: 'in-progress', profile: 'P3',
  modules: [{
    id: 'assessment-practice', title: 'From authorization to findings',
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

const objectives = [
  ['eth-scope', 'assessment-scope', 'asset', 'Identify the owner-approved target.'],
  ['eth-scope', 'assessment-scope', 'method', 'Identify the authorized collection method.'],
  ['eth-scope', 'assessment-scope', 'exception', 'Escalate an unsigned change of scope.'],
  ['eth-recon', 'assessment-inventory', 'address', 'Identify the current address from time-bounded evidence.'],
  ['eth-recon', 'assessment-inventory', 'identity', 'Join records using the hardware identity.'],
  ['eth-recon', 'assessment-inventory', 'discrepancy', 'Explain the discrepancy between current and historical records.'],
  ['eth-report', 'assessment-retest', 'disposition', 'Report the verified extent of remediation.'],
  ['eth-report', 'assessment-retest', 'evidence', 'Cite the record that verifies the access-control retest.'],
  ['eth-report', 'assessment-retest', 'follow-up', 'Identify the untested node and the roles to retest.'],
] as const;
export const ETHICAL_ASSESSMENT_OBJECTIVES = objectives.map(([lab, lesson, task, text]) => ({
  id: `P4.EA.${lab.slice(4)}.${task}`, course: 'ethical-hacker', lesson, lab, task, text, fidelity: 'simulated' as const,
}));
