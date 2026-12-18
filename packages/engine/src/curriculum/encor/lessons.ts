import type { CourseModule } from '../../contracts/curriculum.js';

export const ENCOR_MODULES: readonly CourseModule[] = [
  {
    id: 'encor-high-availability',
    title: 'High availability',
    summary: 'Verify gateway recovery with service traffic and compare chassis and routing failures in a timed model.',
    lessons: [
      {
        id: 'encor-first-hop',
        title: 'Keep the default gateway available',
        outcome: 'Configure an active/standby virtual gateway, select the preferred active router, and prove that a client keeps reaching a service after that router fails.',
        theory: '',
        lab: 'encor-first-hop',
        estimatedMinutes: 18,
        topic: 'High availability',
      },
      {
        id: 'encor-hsrp-interface-tracking',
        title: 'Keep gateway priority tied to the path',
        outcome: 'Track an uplink line protocol, lower HSRP priority when that path fails, keep client traffic on the surviving router, and verify preferred-router recovery.',
        theory: '',
        lab: 'encor-hsrp-interface-tracking',
        estimatedMinutes: 20,
        topic: 'High availability',
      },
      {
        id: 'encor-availability-model', title: 'When does the service survive?',
        outcome: 'Explain stack and virtual chassis failures, forwarding continuity and the limits of graceful restart using paired timelines.',
        theory: '', lab: 'encor-availability-model', estimatedMinutes: 32, topic: 'High availability',
      },
    ],
  },
  {
    id: 'encor-campus-switching',
    title: 'Campus switching',
    summary: 'Recover resilient trunks by checking link aggregation and per-VLAN spanning-tree state.',
    lessons: [
      {
        id: 'encor-campus-etherchannel',
        title: 'Restore a resilient campus uplink',
        outcome: 'Configure compatible LACP modes and member settings, verify the bundle forwards as one logical trunk, and preserve reachability after a member-link loss.',
        theory: '',
        lab: 'encor-campus-etherchannel',
        estimatedMinutes: 20,
        topic: 'Campus switching',
      },
      {
        id: 'encor-campus-spanning-tree',
        title: 'Place spanning-tree roots by VLAN',
        outcome: 'Choose a stable root and backup per VLAN, explain why redundant paths block, and verify the selected path remains connected without a loop.',
        theory: '',
        lab: 'encor-campus-stp',
        estimatedMinutes: 20,
        topic: 'Campus switching',
      },
      {
        id: 'encor-distribution-triangle', title: 'Repair the distribution triangle',
        outcome: 'Correct a channel mismatch and VLAN pruning, then distinguish member recovery from spanning-tree reconvergence.',
        theory: '', lab: 'encor-campus-switching', estimatedMinutes: 38, topic: 'Campus switching',
      },
    ],
  },
  {
    id: 'encor-architecture', title: 'Campus architecture',
    summary: 'Plan access boundaries and test which failures a redundant design survives.',
    lessons: [
      {
        id: 'encor-campus-design', title: 'Protect the campus service boundary',
        outcome: 'Separate two groups sharing an address plan and maintain staff access through both device and uplink failures.',
        theory: '', lab: 'encor-campus-design', estimatedMinutes: 35, topic: 'Campus architecture',
      },
    ],
  },
  {
    id: 'encor-ospf', title: 'OSPF area design',
    summary: 'Control route visibility on each side of an area border and test the failure of a component network.',
    lessons: [{
      id: 'encor-ospf-areas', title: 'Give two floors one exit to the library',
      outcome: 'Turn an ordinary area into a stub, suppress extra summaries on the border and verify withdrawal of the return route.',
      theory: '', lab: 'encor-ospf-areas', estimatedMinutes: 30, topic: 'OSPF area types',
    }],
  },
  {
    id: 'encor-path-control', title: 'Policy-based routing',
    summary: 'Apply an ingress policy to a selected source and service, track a remote circuit and prove that other traffic stays on the ordinary route.',
    lessons: [{
      id: 'encor-pbr', title: 'Give the service desk a monitored express path',
      outcome: 'Apply an ingress policy to a selected source and service, track a remote circuit and prove that other traffic stays on the ordinary route.',
      theory: '', lab: 'encor-pbr', estimatedMinutes: 35, topic: 'Policy-based routing',
    }],
  },
  {
    id: 'encor-provider', title: 'Provider networks',
    summary: 'Walk through an MPLS backbone with preinstalled label bindings and separate customer routing tables.',
    lessons: [{
      id: 'encor-provider-labels', title: 'Two customers, one provider path',
      outcome: 'Trace label pushes, swaps and pops. Explain which lookup delivers a packet or stops it at a broken binding.',
      theory: '', lab: 'encor-provider-labels', estimatedMinutes: 36, topic: 'MPLS forwarding',
    }],
  },
  {
    id: 'encor-overlays', title: 'Overlays and campus fabrics',
    summary: 'Trace a print job across a shared backbone and decide whether the mapping, transport or policy explains its fate.',
    lessons: [
      {
        id: 'encor-overlay-model', title: 'Follow a tenant through an overlay',
        outcome: 'Trace an EVPN route into VXLAN forwarding and distinguish a stale LISP locator from a failed underlay.',
        theory: '', lab: 'encor-overlay-model', estimatedMinutes: 35, topic: 'Network overlays',
      },
      {
        id: 'encor-fabric-model', title: 'Find the decision in a campus fabric',
        outcome: 'Separate SD-Access registration, encapsulation, destination group policy and external handoff.',
        theory: '', lab: 'encor-fabric-model', estimatedMinutes: 38, topic: 'Campus fabric',
      },
    ],
  },
  {
    id: 'encor-wireless-module', title: 'Enterprise wireless',
    summary: 'Test which traffic stays at the branch when an access point loses its controller.',
    lessons: [{
      id: 'encor-wireless', title: 'Keep a branch printing through controller loss',
      outcome: 'Trace local and central forwarding on one AP, test standalone service and verify recovery.',
      theory: '', lab: 'encor-wireless', estimatedMinutes: 35, topic: 'Enterprise wireless',
    }],
  },
  {
    id: 'encor-assurance-module', title: 'Network assurance',
    summary: 'Establish who supplied the clock before comparing flow and log observations.',
    lessons: [{
      id: 'encor-assurance', title: 'Reconcile a burst with the collector clock',
      outcome: 'Authenticate the source of time, collect an unsampled flow and explain how one log can describe a twelve-packet burst.',
      theory: '', lab: 'encor-assurance', estimatedMinutes: 35, topic: 'Network assurance',
    }],
  },
  {
    id: 'encor-access-security', title: 'Management security',
    summary: 'Keep a recovery path for operators while limiting traffic addressed to the router.',
    lessons: [{
      id: 'encor-security', title: 'Protect the router and keep the portal open',
      outcome: 'Combine directory login, a trusted recovery source, traffic policing and network segmentation.',
      theory: '', lab: 'encor-security', estimatedMinutes: 42, topic: 'Management security',
    }],
  },
  {
    id: 'encor-change-safety', title: 'Configuration recovery',
    summary: 'Review a proposed change, rehearse a rollback and keep a verified recovery point on separate storage.',
    lessons: [{
      id: 'encor-config-archive', title: 'Recover the dispatch desk without reopening payroll',
      outcome: 'Keep a numbered backup, distinguish replacement from merge, rehearse rollback and test saved routing policy after a restart.',
      theory: '', lab: 'encor-config-archive', estimatedMinutes: 35, topic: 'Change safety',
    }],
  },
];
