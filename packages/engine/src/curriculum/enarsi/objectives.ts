export interface EnarsiObjective {
  readonly id: string;
  readonly text: string;
  readonly course: 'enarsi';
  readonly lesson: string;
  readonly lab: string;
  readonly task: string;
  readonly prerequisites: readonly string[];
  readonly fidelity: 'simulated' | 'conceptual' | 'manual-rubric';
}

function ospfObjective(topic: 'auth' | 'nssa', task: string, text: string, prior?: string): EnarsiObjective {
  const lesson = 'enarsi-ospf-' + topic;
  const prefix = 'P5.ENARSI.ospf-' + topic + '.';
  return { id: prefix + task, text, course: 'enarsi', lesson, lab: lesson, task,
    prerequisites: prior ? [prefix + prior] : [], fidelity: 'simulated' };
}

function evidence(task: string, text: string, ...prior: string[]): EnarsiObjective {
  const prefix = 'P5.ENARSI.evidence.';
  return { id: prefix + task, text, course: 'enarsi', lesson: 'enarsi-evidence', lab: 'enarsi-evidence', task,
    prerequisites: prior.map(id => prefix + id), fidelity: 'simulated' };
}

export const ENARSI_OBJECTIVES: readonly EnarsiObjective[] = [
  evidence('baseline', 'Capture the initial longest-prefix result for the failing address.'),
  evidence('capture', 'Filter ingress echo requests and identify the failed forwarding decision.', 'baseline'),
  evidence('diagnose', 'Isolate the incorrect destination prefix against an approved configuration.', 'capture'),
  evidence('repair', 'Restore the complete service prefix without reachability to the restricted network.', 'diagnose'),
  evidence('verify', 'Demonstrate the change with a matched comparison and a subsequent transmitted packet.', 'repair'),
  { id: 'P5.ENARSI.rib.resolver', text: 'Select the intended loopback route by distance and outgoing link.',
    course: 'enarsi', lesson: 'enarsi-rib', lab: 'enarsi-rib', task: 'resolver', prerequisites: [], fidelity: 'simulated' },
  { id: 'P5.ENARSI.rib.service', text: 'Resolve the service prefix through the loopback and verify return traffic.',
    course: 'enarsi', lesson: 'enarsi-rib', lab: 'enarsi-rib', task: 'service', prerequisites: ['P5.ENARSI.rib.resolver'], fidelity: 'simulated' },
  { id: 'P5.ENARSI.rib.withdraw', text: 'Verify the alternate candidate and withdrawal of the dependent route.',
    course: 'enarsi', lesson: 'enarsi-rib', lab: 'enarsi-rib', task: 'withdraw', prerequisites: ['P5.ENARSI.rib.service'], fidelity: 'simulated' },
  {
    id: 'P5.ENARSI.dual.repair-peer', text: 'Restore the missing EIGRP adjacency without disturbing the working primary route.',
    course: 'enarsi', lesson: 'enarsi-eigrp-dual', lab: 'enarsi-eigrp-dual', task: 'repair-peer', prerequisites: [], fidelity: 'simulated',
  },
  {
    id: 'P5.ENARSI.dual.promote', text: 'Restore the circuit metric that makes a neighbor feasible and verify promotion under a primary failure.',
    course: 'enarsi', lesson: 'enarsi-eigrp-dual', lab: 'enarsi-eigrp-dual', task: 'promote-alternate', prerequisites: ['P5.ENARSI.dual.repair-peer'], fidelity: 'simulated',
  },
  {
    id: 'P5.ENARSI.dual.query', text: 'Recognize a reported distance equal to the feasible distance and verify the prefix recovers through a query.',
    course: 'enarsi', lesson: 'enarsi-eigrp-dual', lab: 'enarsi-eigrp-dual', task: 'recover-by-query', prerequisites: ['P5.ENARSI.dual.repair-peer'], fidelity: 'simulated',
  },
  {
    id: 'P5.ENARSI.eigrp.path-metrics',
    text: 'Measure the base successor and feasible alternate metrics from configured interface bandwidth and delay.',
    course: 'enarsi', lesson: 'enarsi-eigrp-variance', lab: 'enarsi-eigrp-variance', task: 'path-metrics', prerequisites: [], fidelity: 'simulated',
  },
  {
    id: 'P5.ENARSI.eigrp-variance',
    text: 'Choose the smallest variance that admits the feasible alternate path.',
    course: 'enarsi', lesson: 'enarsi-eigrp-variance', lab: 'enarsi-eigrp-variance', task: 'variance-threshold', prerequisites: ['P5.ENARSI.eigrp.path-metrics'], fidelity: 'simulated',
  },
  {
    id: 'P5.ENARSI.eigrp-forwarding',
    text: 'Preserve destination reachability while respecting the configured maximum path count.',
    course: 'enarsi', lesson: 'enarsi-eigrp-variance', lab: 'enarsi-eigrp-variance', task: 'bounded-forwarding', prerequisites: ['P5.ENARSI.eigrp-variance'], fidelity: 'simulated',
  },
  {
    id: 'P5.ENARSI.eigrp-stub.advertisements',
    text: 'Select the route categories an EIGRP branch stub is permitted to advertise.',
    course: 'enarsi', lesson: 'enarsi-eigrp-stub', lab: 'enarsi-eigrp-stub', task: 'stub-advertisements', prerequisites: [], fidelity: 'simulated',
  },
  {
    id: 'P5.ENARSI.eigrp-stub.peer-status',
    text: 'Read a neighbor’s EIGRP stub capability from the adjacency state.',
    course: 'enarsi', lesson: 'enarsi-eigrp-stub', lab: 'enarsi-eigrp-stub', task: 'peer-status', prerequisites: ['P5.ENARSI.eigrp-stub.advertisements'], fidelity: 'simulated',
  },
  {
    id: 'P5.ENARSI.eigrp-stub.query-scope',
    text: 'Limit DUAL query scope at a stub boundary and verify route withdrawal when no non-stub alternate exists.',
    course: 'enarsi', lesson: 'enarsi-eigrp-stub', lab: 'enarsi-eigrp-stub', task: 'query-boundary', prerequisites: ['P5.ENARSI.eigrp-stub.peer-status'], fidelity: 'simulated',
  },
  {
    id: 'P5.ENARSI.eigrp-summary.boundary',
    text: 'Configure one consistent manual EIGRP summary on each core-facing interface.',
    course: 'enarsi', lesson: 'enarsi-eigrp-summary', lab: 'enarsi-eigrp-summary', task: 'summarize-both-uplinks', prerequisites: [], fidelity: 'simulated',
  },
  {
    id: 'P5.ENARSI.eigrp-summary.advertisement',
    text: 'Verify that the aggregate is advertised upstream and covered component routes are suppressed.',
    course: 'enarsi', lesson: 'enarsi-eigrp-summary', lab: 'enarsi-eigrp-summary', task: 'summary-advertisement', prerequisites: ['P5.ENARSI.eigrp-summary.boundary'], fidelity: 'simulated',
  },
  {
    id: 'P5.ENARSI.eigrp-summary.discard',
    text: 'Use a local discard route for uncovered aggregate traffic while preserving more-specific connected forwarding.',
    course: 'enarsi', lesson: 'enarsi-eigrp-summary', lab: 'enarsi-eigrp-summary', task: 'discard-and-connected-routes', prerequisites: ['P5.ENARSI.eigrp-summary.advertisement'], fidelity: 'simulated',
  },
  { id: 'P5.ENARSI.eigrp-policy.contain-queries', text: 'Verify both core peers recognize the branch stub and its route categories.',
    course: 'enarsi', lesson: 'enarsi-eigrp-policy', lab: 'enarsi-eigrp-policy', task: 'contain-queries', prerequisites: ['P5.ENARSI.eigrp-summary.discard'], fidelity: 'simulated' },
  { id: 'P5.ENARSI.eigrp-policy.scope-offset', text: 'Apply an inbound offset to the aggregate while preserving a transit metric.',
    course: 'enarsi', lesson: 'enarsi-eigrp-policy', lab: 'enarsi-eigrp-policy', task: 'scope-offset', prerequisites: ['P5.ENARSI.eigrp-policy.contain-queries'], fidelity: 'simulated' },
  { id: 'P5.ENARSI.eigrp-policy.unequal-summary', text: 'Calculate the smallest feasible variance and verify both installed paths.',
    course: 'enarsi', lesson: 'enarsi-eigrp-policy', lab: 'enarsi-eigrp-policy', task: 'unequal-summary', prerequisites: ['P5.ENARSI.eigrp-policy.scope-offset'], fidelity: 'simulated' },
  { id: 'P5.ENARSI.eigrp-policy.branch-survival', text: 'Prove separate failures preserve service and the surviving cost.',
    course: 'enarsi', lesson: 'enarsi-eigrp-policy', lab: 'enarsi-eigrp-policy', task: 'branch-survival', prerequisites: ['P5.ENARSI.eigrp-policy.unequal-summary'], fidelity: 'simulated' },
  { id: 'P5.ENARSI.suboptimal.application', text: 'Locate an overly broad outbound rule and restore the application path.',
    course: 'enarsi', lesson: 'enarsi-suboptimal', lab: 'enarsi-suboptimal', task: 'application', prerequisites: ['P5.ENARSI.eigrp-policy.scope-offset'], fidelity: 'simulated' },
  { id: 'P5.ENARSI.suboptimal.replication', text: 'Set complementary outbound policies and retain two feasible standbys.',
    course: 'enarsi', lesson: 'enarsi-suboptimal', lab: 'enarsi-suboptimal', task: 'replication', prerequisites: ['P5.ENARSI.suboptimal.application'], fidelity: 'simulated' },
  { id: 'P5.ENARSI.suboptimal.standbys', text: 'Verify independent standby promotions and reachability through both circuits.',
    course: 'enarsi', lesson: 'enarsi-suboptimal', lab: 'enarsi-suboptimal', task: 'standbys', prerequisites: ['P5.ENARSI.suboptimal.replication'], fidelity: 'simulated' },
  { id: 'P5.ENARSI.ospf-summary.export', text: 'Repair an outbound prefix list while preserving management reachability inside the source area.',
    course: 'enarsi', lesson: 'enarsi-ospf-summary', lab: 'enarsi-ospf-summary', task: 'export', prerequisites: [], fidelity: 'simulated' },
  { id: 'P5.ENARSI.ospf-summary.coverage', text: 'Verify that one type 3 summary covers two reachable networks with the correct cost.',
    course: 'enarsi', lesson: 'enarsi-ospf-summary', lab: 'enarsi-ospf-summary', task: 'coverage', prerequisites: ['P5.ENARSI.ospf-summary.export'], fidelity: 'simulated' },
  { id: 'P5.ENARSI.ospf-summary.discard', text: 'Compare the local OSPF discard with the more specific forwarding paths.',
    course: 'enarsi', lesson: 'enarsi-ospf-summary', lab: 'enarsi-ospf-summary', task: 'discard', prerequisites: ['P5.ENARSI.ospf-summary.coverage'], fidelity: 'simulated' },
  { id: 'P5.ENARSI.ospf-summary.survive', text: 'Predict the remaining metric under each independent component failure.',
    course: 'enarsi', lesson: 'enarsi-ospf-summary', lab: 'enarsi-ospf-summary', task: 'survive', prerequisites: ['P5.ENARSI.ospf-summary.discard'], fidelity: 'simulated' },
  { id: 'P5.ENARSI.ospf-summary.withdraw', text: 'Verify withdrawal of the summary and discard after loss of the last component.',
    course: 'enarsi', lesson: 'enarsi-ospf-summary', lab: 'enarsi-ospf-summary', task: 'withdraw', prerequisites: ['P5.ENARSI.ospf-summary.survive'], fidelity: 'simulated' },
  ospfObjective('auth', 'repair', 'Repair an OSPFv2 authentication failure while keeping authenticated routing enabled.'),
  ospfObjective('auth', 'stage', 'Accept the next key before the first packet signed with that key.', 'repair'),
  ospfObjective('auth', 'skew', 'Demonstrate full adjacencies and forwarding with either router clock ahead.', 'stage'),
  ospfObjective('auth', 'retire', 'Stop accepting the old key when its window expires.', 'skew'),
  ospfObjective('auth', 'reject', 'Distinguish a matching key ID from a valid digest and verify route withdrawal.', 'retire'),
  ospfObjective('nssa', 'area', 'Diagnose an NSSA capability mismatch and recover summary reachability.'),
  ospfObjective('nssa', 'export', 'Advertise an installed static subnet as a tagged type 7 route.', 'area'),
  ospfObjective('nssa', 'translate', 'Verify translator selection, forwarding address and type 5 scope on the backbone.', 'export'),
  ospfObjective('nssa', 'return', 'Supply a local type 7 default and prove traffic works in both directions.', 'translate'),
  ospfObjective('nssa', 'withdraw', 'Withdraw the translated route on loss of the source while preserving the branch adjacency.', 'return'),
  { id: 'P5.ENARSI.track.measure', text: 'Place a scheduled probe beyond the failure domain and verify its source address.',
    course: 'enarsi', lesson: 'enarsi-track', lab: 'enarsi-track', task: 'measure', prerequisites: [], fidelity: 'simulated' },
  { id: 'P5.ENARSI.track.hold', text: 'Distinguish a failed sample from a published change in reachability.',
    course: 'enarsi', lesson: 'enarsi-track', lab: 'enarsi-track', task: 'hold', prerequisites: ['P5.ENARSI.track.measure'], fidelity: 'simulated' },
  { id: 'P5.ENARSI.track.withdraw', text: 'Withdraw a tracked static route and verify selection of the intended standby.',
    course: 'enarsi', lesson: 'enarsi-track', lab: 'enarsi-track', task: 'withdraw', prerequisites: ['P5.ENARSI.track.hold'], fidelity: 'simulated' },
  { id: 'P5.ENARSI.track.policy', text: 'Remove a stale next-hop dependency without changing the traffic selector.',
    course: 'enarsi', lesson: 'enarsi-track', lab: 'enarsi-track', task: 'policy', prerequisites: ['P5.ENARSI.track.withdraw'], fidelity: 'simulated' },
  { id: 'P5.ENARSI.track.recover', text: 'Demonstrate delayed recovery of both the policy and routing table after a single outage.',
    course: 'enarsi', lesson: 'enarsi-track', lab: 'enarsi-track', task: 'recover', prerequisites: ['P5.ENARSI.track.policy'], fidelity: 'simulated' },
  ...([
    ['operator','Verify the operator privilege and both accounting events after restoring the primary directory.'],
    ['reject','Distinguish an explicit rejection from fallback when access is interrupted.'],
    ['time','Authenticate the selected reference and test withdrawal without losing data forwarding.'],
    ['reports','Diagnose a mismatched collector port and prove that both traffic directions arrive.'],
    ['voice','Recover voice priority under contention while preserving bulk delivery.'],
  ] as const).map(([task,text]):EnarsiObjective=>({
    id:'P5.ENARSI.services.'+task, text, course:'enarsi', lesson:'enarsi-services', lab:'enarsi-services', task,
    prerequisites:task==='reject'?['P5.ENARSI.services.operator']:task==='reports'?['P5.ENARSI.services.time']:[], fidelity:'simulated',
  })),
];
