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

function areaObjective(task: string, text: string, ...dependsOn: string[]): EncorObjective {
  return { id: 'P5.ENCOR.ospf.' + task, course: 'encor', lesson: 'encor-ospf-areas', lab: 'encor-ospf-areas',
    task, text, prerequisites: dependsOn.map(id => 'P5.ENCOR.ospf.' + id), fidelity: 'simulated' };
}

function assurance(task: string, text: string, ...requires: string[]): EncorObjective {
  return { id: 'P5.ENCOR.assurance.' + task, course: 'encor', lesson: 'encor-assurance', lab: 'encor-assurance',
    task, text, prerequisites: requires.map(id => 'P5.ENCOR.assurance.' + id), fidelity: 'simulated' };
}

function recovery(task: string, text: string, ...requires: string[]): EncorObjective {
  return { id: 'P5.ENCOR.archive.' + task, course: 'encor', lesson: 'encor-config-archive', lab: 'encor-config-archive',
    task, text, prerequisites: requires.map(id => 'P5.ENCOR.archive.' + id), fidelity: 'simulated' };
}

export const ENCOR_OBJECTIVES: readonly EncorObjective[] = [
  ...([
    ['trunk', 'Verify an AP management path and a restricted trunk for local data.', 'fabric.transport'],
    ['local', 'Bridge the branch WLAN locally and verify the client path bypasses the controller.', 'wireless.trunk'],
    ['central', 'Identify a centrally switched echo request inside CAPWAP at the controller.', 'wireless.trunk'],
    ['standalone', 'Verify a local service through controller echo loss and isolate the central failure.', 'wireless.local', 'wireless.central'],
    ['restore', 'Verify both client paths after the AP rejoins the controller.', 'wireless.standalone'],
  ] as const).map(([task, text, ...prerequisites]): EncorObjective => ({
    id:'P5.ENCOR.wireless.' + task, course:'encor', lesson:'encor-wireless', lab:'encor-wireless',
    task, text, prerequisites:prerequisites.map(id => 'P5.ENCOR.' + id), fidelity:'simulated',
  })),
  ...([
    ['overlay', 'mapping', 'Use an EVPN MAC/IP route to locate a moved host.', 'provider.service'],
    ['overlay', 'segment', 'Read the VNI selected by an ingress attachment.', 'overlay.mapping'],
    ['overlay', 'isolation', 'Diagnose a missing egress segment with overlapping tenant addresses.', 'overlay.segment'],
    ['overlay', 'mobility', 'Compare a stale LISP cache entry with a refreshed locator.', 'overlay.mapping'],
    ['overlay', 'underlay', 'Locate a transit failure after a successful mapping.', 'overlay.mobility'],
    ['fabric', 'registration', 'Trace an endpoint registration from the attachment edge to the control node.', 'overlay.mobility'],
    ['fabric', 'transport', 'Distinguish fabric VXLAN encapsulation from LISP mapping.', 'fabric.registration'],
    ['fabric', 'groups', 'Explain destination enforcement using a carried source tag and a local group.', 'fabric.transport'],
    ['fabric', 'border', 'Identify the native IP handoff for a known external prefix.', 'fabric.transport'],
    ['fabric', 'outage', 'Diagnose a cold lookup with no registration or fallback.', 'fabric.registration'],
  ] as const).map(([mode, task, text, predecessor]): EncorObjective => ({
    id: 'P5.ENCOR.' + mode + '.' + task, text, course: 'encor', lesson: 'encor-' + mode + '-model',
    lab: 'encor-' + mode + '-model', task, prerequisites: ['P5.ENCOR.' + predecessor], fidelity: 'conceptual',
  })),
  ...([
    ['push', 'Derive the ingress stack from a customer route and a shared transport path.', 'campus.transport'],
    ['swap', 'Follow a changed next-hop label while preserving the VPN label.', 'provider.push'],
    ['pop', 'Compare penultimate hop popping with egress removal of the tunnel label.', 'provider.swap'],
    ['service', 'Identify the egress routing table for overlapping customer routes.', 'provider.pop'],
    ['transit', 'Locate the first missing outer binding on the transit path.', 'provider.swap'],
    ['binding', 'Distinguish a stale VPN label from a transport failure.', 'provider.service'],
  ] as const).map(([task, text, predecessor]): EncorObjective => ({
    id: 'P5.ENCOR.provider.' + task, text, course: 'encor', lesson: 'encor-provider-labels',
    lab: 'encor-provider-labels', task, prerequisites: ['P5.ENCOR.' + predecessor], fidelity: 'conceptual',
  })),
  ...([
    ['stack', 'Relate a change of active stack member to the physical access links that remain.'],
    ['split', 'Identify a dual-active interval and explain how independent detection restores one owner.'],
    ['forward', 'Explain the different roles of a retained forwarding entry and a helping neighbor.'],
    ['change', 'Demonstrate when an affected topology change ends graceful restart assistance.'],
    ['expiry', 'Use the grace deadline to distinguish a successful restart from a withdrawal.'],
  ] as const).map(([task, text]): EncorObjective => ({
    id: 'P5.ENCOR.availability.' + task, text, course: 'encor', lesson: 'encor-availability-model',
    lab: 'encor-availability-model', task, prerequisites: ['P5.ENCOR.first-hop.interface-tracking'], fidelity: 'conceptual',
  })),
  { id: 'P5.ENCOR.tracking.join', text: 'Join the user-facing gateway group before tracking service availability.', course: 'encor',
    lesson: 'encor-hsrp-interface-tracking', lab: 'encor-hsrp-interface-tracking', task: 'join-group', prerequisites: ['P5.ENCOR.first-hop.membership'], fidelity: 'simulated' },
  { id: 'P5.ENCOR.tracking.preference', text: 'Establish normal gateway ownership before the tracked link changes state.', course: 'encor',
    lesson: 'encor-hsrp-interface-tracking', lab: 'encor-hsrp-interface-tracking', task: 'preferred-active', prerequisites: ['P5.ENCOR.tracking.join'], fidelity: 'simulated' },
  { id: 'P5.ENCOR.tracking.clients', text: 'Configure the virtual IP on the clients in the tracked topology.', course: 'encor',
    lesson: 'encor-hsrp-interface-tracking', lab: 'encor-hsrp-interface-tracking', task: 'virtual-gateway', prerequisites: ['P5.ENCOR.tracking.preference'], fidelity: 'simulated' },
  { id: 'P5.ENCOR.tracking.failure', text: 'Verify the backup router takes over during complete primary loss.', course: 'encor',
    lesson: 'encor-hsrp-interface-tracking', lab: 'encor-hsrp-interface-tracking', task: 'survive-failure', prerequisites: ['P5.ENCOR.tracking.clients'], fidelity: 'simulated' },
  { id: 'P5.ENCOR.switching.load-balance', text: 'Use both endpoint addresses when selecting channel members.', course: 'encor',
    lesson: 'encor-campus-etherchannel', lab: 'encor-campus-etherchannel', task: 'load-balance', prerequisites: ['P5.ENCOR.switching.member-consistency'], fidelity: 'simulated' },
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
  areaObjective('boundary', 'Negotiate a stub adjacency and verify the flooding scope of external LSAs.'),
  areaObjective('default', 'Verify the type 3 default metric and suppress other summaries toward the branch.', 'boundary'),
  areaObjective('return', 'Aggregate the floor networks into one return route at the border.'),
  areaObjective('outage', 'Predict cost changes and withdrawal after losing one or both components.', 'default', 'return'),
  { id: 'P5.ENCOR.pbr.probe', text: 'Measure reachability of the far side of a transit link with scheduled ICMP echoes.',
    course: 'encor', lesson: 'encor-pbr', lab: 'encor-pbr', task: 'probe', prerequisites: [], fidelity: 'simulated' },
  { id: 'P5.ENCOR.pbr.track', text: 'Publish a delayed reachability change to forwarding consumers.',
    course: 'encor', lesson: 'encor-pbr', lab: 'encor-pbr', task: 'track', prerequisites: ['P5.ENCOR.pbr.probe'], fidelity: 'simulated' },
  { id: 'P5.ENCOR.pbr.policy', text: 'Apply a verified next hop to a single client and service while preserving ordinary routing for other packets.',
    course: 'encor', lesson: 'encor-pbr', lab: 'encor-pbr', task: 'policy', prerequisites: ['P5.ENCOR.pbr.track'], fidelity: 'simulated' },
  { id: 'P5.ENCOR.pbr.failover', text: 'Observe policy fallback and restoration when only the remote link fails.',
    course: 'encor', lesson: 'encor-pbr', lab: 'encor-pbr', task: 'failover', prerequisites: ['P5.ENCOR.pbr.policy'], fidelity: 'simulated' },
  recovery('protect', 'Preserve the exact pre-change state on a bounded archive volume.'),
  recovery('compare', 'Identify route removals in the correct comparison direction.', 'protect'),
  recovery('revert', 'Use a timed change window to restore the preceding state explicitly.', 'compare'),
  recovery('repair', 'Confirm a replacement that restores the permitted path and closes the restricted path.', 'revert'),
  recovery('restart', 'Verify the archived and saved repair through a cold restart.', 'repair'),
  assurance('time', 'Bind a trusted symmetric key to a time association and verify its source.'),
  assurance('trust', 'Reject unsigned fallback time while keeping the service path available.', 'time'),
  assurance('flows', 'Collect an unsampled ingress flow at a remote IPFIX listener.'),
  assurance('logs', 'Forward the matching ACL permit to a separate syslog receiver.'),
  assurance('join', 'Reconcile a first-packet permit with a timed flow and actual delivery.', 'trust', 'logs', 'flows'),
  ...([
    ['central', 'Prove the management identity and the session lifetime through the directory.', 'assurance.trust'],
    ['sources', 'Distinguish a VTY source refusal from a directory rejection.', 'security.central'],
    ['quiet', 'Retain a trusted recovery path until ordinary logins resume.', 'security.sources'],
    ['limit', 'Predict the conform and exceed counts of an input control-plane policy.', 'assurance.flows'],
    ['boundary', 'Separate a protected directory from a reachable service under the same burst.', 'security.limit'],
  ] as const).map(([task, text, prerequisite]): EncorObjective => ({
    id: 'P5.ENCOR.security.' + task, text, course: 'encor', lesson: 'encor-security',
    lab: 'encor-security', task, prerequisites: ['P5.ENCOR.' + prerequisite], fidelity: 'simulated',
  })),
];
