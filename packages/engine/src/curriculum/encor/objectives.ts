export interface EncorObjective {
  readonly id: string;
  readonly text: string;
  readonly course: 'encor';
  readonly lesson: string;
  readonly lab: string;
  readonly task: string;
  readonly prerequisites: readonly string[];
  readonly fidelity: 'simulated' | 'conceptual' | 'manual-rubric';
}

function campusObjective(lab: string, task: string, text: string, prerequisite: string): EncorObjective {
  const lesson = lab === 'encor-campus-switching' ? 'encor-distribution-triangle' : lab;
  return { id: 'P5.ENCOR.campus.' + task, text, course: 'encor', lesson, lab, task,
    prerequisites: ['P5.ENCOR.' + prerequisite], fidelity: 'simulated' };
}

export const ENCOR_OBJECTIVES: readonly EncorObjective[] = [
  {
    id: 'P5.ENCOR.first-hop.membership',
    text: 'Join both routers to the same first-hop redundancy group with the same virtual address and protocol version.',
    course: 'encor',
    lesson: 'encor-first-hop',
    lab: 'encor-first-hop',
    task: 'join-group',
    prerequisites: [],
    fidelity: 'simulated',
  },
  {
    id: 'P5.ENCOR.first-hop.preferred-active',
    text: 'Select the preferred active router with priority and preemption.',
    course: 'encor',
    lesson: 'encor-first-hop',
    lab: 'encor-first-hop',
    task: 'preferred-active',
    prerequisites: ['P5.ENCOR.first-hop.membership'],
    fidelity: 'simulated',
  },
  {
    id: 'P5.ENCOR.first-hop.virtual-gateway',
    text: 'Point clients to the shared virtual gateway address instead of a router interface address.',
    course: 'encor',
    lesson: 'encor-first-hop',
    lab: 'encor-first-hop',
    task: 'virtual-gateway',
    prerequisites: ['P5.ENCOR.first-hop.preferred-active'],
    fidelity: 'simulated',
  },
  {
    id: 'P5.ENCOR.first-hop.failover',
    text: 'Preserve client reachability through active-router failure and verify that the standby assumes ownership.',
    course: 'encor',
    lesson: 'encor-first-hop',
    lab: 'encor-first-hop',
    task: 'survive-failure',
    prerequisites: ['P5.ENCOR.first-hop.virtual-gateway'],
    fidelity: 'simulated',
  },
  {
    id: 'P5.ENCOR.first-hop.interface-tracking',
    text: 'Track the upstream line protocol, decrement the preferred HSRP priority on failure, and restore preference after recovery.',
    course: 'encor',
    lesson: 'encor-hsrp-interface-tracking',
    lab: 'encor-hsrp-interface-tracking',
    task: 'track-uplink',
    prerequisites: ['P5.ENCOR.first-hop.failover'],
    fidelity: 'simulated',
  },
  {
    id: 'P5.ENCOR.switching.lacp-negotiation',
    text: 'Configure LACP so both switches negotiate a compatible port-channel.',
    course: 'encor',
    lesson: 'encor-campus-etherchannel',
    lab: 'encor-campus-etherchannel',
    task: 'lacp-active',
    prerequisites: [],
    fidelity: 'simulated',
  },
  {
    id: 'P5.ENCOR.switching.member-consistency',
    text: 'Repair member settings so physical links can join the same logical channel.',
    course: 'encor',
    lesson: 'encor-campus-etherchannel',
    lab: 'encor-campus-etherchannel',
    task: 'fix-member',
    prerequisites: ['P5.ENCOR.switching.lacp-negotiation'],
    fidelity: 'simulated',
  },
  {
    id: 'P5.ENCOR.switching.logical-trunk',
    text: 'Verify the channel forwards as one logical trunk with the intended VLAN policy.',
    course: 'encor',
    lesson: 'encor-campus-etherchannel',
    lab: 'encor-campus-etherchannel',
    task: 'one-logical-link',
    prerequisites: ['P5.ENCOR.switching.member-consistency'],
    fidelity: 'simulated',
  },
  {
    id: 'P5.ENCOR.switching.member-failure',
    text: 'Preserve end-to-end reachability after one physical channel member fails.',
    course: 'encor',
    lesson: 'encor-campus-etherchannel',
    lab: 'encor-campus-etherchannel',
    task: 'lose-a-cable',
    prerequisites: ['P5.ENCOR.switching.logical-trunk'],
    fidelity: 'simulated',
  },
  {
    id: 'P5.ENCOR.switching.vlan10-root',
    text: 'Select the intended root bridge for VLAN 10.',
    course: 'encor',
    lesson: 'encor-campus-spanning-tree',
    lab: 'encor-campus-stp',
    task: 'vlan10-root',
    prerequisites: [],
    fidelity: 'simulated',
  },
  {
    id: 'P5.ENCOR.switching.vlan20-root',
    text: 'Select the intended root bridge for VLAN 20.',
    course: 'encor',
    lesson: 'encor-campus-spanning-tree',
    lab: 'encor-campus-stp',
    task: 'vlan20-root',
    prerequisites: ['P5.ENCOR.switching.vlan10-root'],
    fidelity: 'simulated',
  },
  {
    id: 'P5.ENCOR.switching.loop-free-paths',
    text: 'Explain and verify the forwarding and blocked ports that provide loop-free reachability.',
    course: 'encor',
    lesson: 'encor-campus-spanning-tree',
    lab: 'encor-campus-stp',
    task: 'blocked-ports',
    prerequisites: ['P5.ENCOR.switching.vlan10-root', 'P5.ENCOR.switching.vlan20-root'],
    fidelity: 'simulated',
  },
  {
    id: 'P5.ENCOR.switching.backup-roots',
    text: 'Configure a deliberate secondary root for each VLAN.',
    course: 'encor',
    lesson: 'encor-campus-spanning-tree',
    lab: 'encor-campus-stp',
    task: 'backup-roots',
    prerequisites: ['P5.ENCOR.switching.vlan10-root', 'P5.ENCOR.switching.vlan20-root'],
    fidelity: 'simulated',
  },
  campusObjective('encor-campus-switching', 'bundle', 'Repair the two-member LACP trunk between distribution switches.', 'switching.member-consistency'),
  campusObjective('encor-campus-switching', 'transport', 'Restore the exact VLAN set and verify both conversations.', 'campus.bundle'),
  campusObjective('encor-campus-switching', 'trees', 'Place the root-facing and alternate uplinks for each VLAN.', 'switching.loop-free-paths'),
  campusObjective('encor-campus-switching', 'outages', 'Distinguish physical member loss from loss of the complete logical channel.', 'campus.trees'),
  campusObjective('encor-campus-design', 'staff', 'Use a virtual first hop for staff access to a routed service.', 'first-hop.virtual-gateway'),
  campusObjective('encor-campus-design', 'isolate', 'Preserve local training traffic in a separate layer-two domain.', 'campus.staff'),
  campusObjective('encor-campus-design', 'routers', 'Verify required and forbidden flows during independent router failures.', 'campus.isolate'),
  campusObjective('encor-campus-design', 'path', 'Change gateway ownership during an uplink-only failure.', 'first-hop.interface-tracking'),
];
