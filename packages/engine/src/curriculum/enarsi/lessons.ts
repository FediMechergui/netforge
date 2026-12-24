import type { CourseModule } from '../../contracts/curriculum.js';

export const ENARSI_MODULES: readonly CourseModule[] = [
  {
    id: 'enarsi-eigrp',
    title: 'Advanced EIGRP',
    summary: 'Apply DUAL feasibility, unequal-cost sharing, query boundaries, route summarization and selective metric offsets.',
    lessons: [
      {
        id: 'enarsi-eigrp-dual',
        title: 'Recover two routes after a core link fails',
        outcome: 'Diagnose a missing peer and an inflated reported distance, then distinguish immediate promotion from query-based recovery on a working network.',
        theory: '',
        lab: 'enarsi-eigrp-dual',
        estimatedMinutes: 30,
        topic: 'Advanced EIGRP',
      },
      {
        id: 'enarsi-eigrp-variance',
        title: 'Bound unequal-cost load sharing',
        outcome: 'Measure a feasible EIGRP alternate, select the minimum variance that admits it, and verify the installed paths and destination reachability.',
        theory: '',
        lab: 'enarsi-eigrp-variance',
        estimatedMinutes: 25,
        topic: 'Advanced EIGRP',
      },
      {
        id: 'enarsi-eigrp-stub',
        title: 'Contain queries at the branch',
        outcome: 'Configure a branch stub, inspect its advertised categories and peer flag, and observe a core-route withdrawal without querying the stub.',
        theory: '',
        lab: 'enarsi-eigrp-stub',
        estimatedMinutes: 30,
        topic: 'Advanced EIGRP',
      },
      {
        id: 'enarsi-eigrp-summary',
        title: 'Summarise routes at branch boundaries',
        outcome: 'Advertise an aggregate instead of component routes, inspect its local discard behavior, and preserve more-specific connected forwarding.',
        theory: '',
        lab: 'enarsi-eigrp-summary',
        estimatedMinutes: 30,
        topic: 'Advanced EIGRP',
      },
      {
        id: 'enarsi-eigrp-policy', title: 'Share a branch summary across unequal links',
        outcome: 'Limit branch queries, adjust the cost of one advertisement and prove the leased path still qualifies for unequal sharing.',
        theory: '', lab: 'enarsi-eigrp-policy', estimatedMinutes: 35, topic: 'Advanced EIGRP',
      },
    ],
  },
  {
    id: 'enarsi-route-selection', title: 'Route selection and recursion',
    summary: 'Trace the selected route to an outgoing link and diagnose how its next hop changes during an outage.',
    lessons: [{ id: 'enarsi-rib', title: 'Repair a recursive route to headquarters',
      outcome: 'Distinguish candidates from installed routes, fix a self-referencing next hop and verify withdrawal after the last resolver disappears.',
      theory: '', lab: 'enarsi-rib', estimatedMinutes: 28, topic: 'Route selection and recursion' },
      { id: 'enarsi-suboptimal', title: 'Separate application and replication paths',
        outcome: 'Diagnose a valid but undesirable route, scope outbound costs by service and prove both standby circuits remain usable.',
        theory: '', lab: 'enarsi-suboptimal', estimatedMinutes: 30, topic: 'Route selection and recursion' }],
  },
  {
    id: 'enarsi-ospf-boundaries', title: 'OSPF troubleshooting',
    summary: 'Repair inter-area advertisements, rotate signing keys and trace external prefixes across an NSSA.',
    lessons: [{
      id: 'enarsi-ospf-summary', title: 'Repair a branch summary that hides the wrong network',
      outcome: 'Filter component prefixes, verify the advertised cost and prove that the summary and discard follow the last reachable component.',
      theory: '', lab: 'enarsi-ospf-summary', estimatedMinutes: 35, topic: 'OSPF areas and type 3 filtering',
    }, {
      id: 'enarsi-ospf-auth', title: 'Rotate the campus routing keys without an outage',
      outcome: 'Diagnose an authentication refusal, overlap key lifetimes and verify withdrawal after an invalid message digest.',
      theory: '', lab: 'enarsi-ospf-auth', estimatedMinutes: 35, topic: 'OSPF authentication',
    }, {
      id: 'enarsi-ospf-nssa', title: 'Recover a partner route across an NSSA',
      outcome: 'Repair a stub mismatch, translate a type 7 advertisement, verify the return default and prove withdrawal of the source.',
      theory: '', lab: 'enarsi-ospf-nssa', estimatedMinutes: 40, topic: 'NSSA translation',
    }],
  },
  {
    id: 'enarsi-path-control', title: 'Path control',
    summary: 'Diagnose a false health signal and coordinate a tracked static route, policy fallback and delayed restoration.',
    lessons: [{
      id: 'enarsi-track', title: 'Recover both services after a distant failure',
      outcome: 'Diagnose a false health signal and coordinate a tracked static route, policy fallback and delayed restoration.',
      theory: '', lab: 'enarsi-track', estimatedMinutes: 45, topic: 'Path control',
    }],
  },
  {
    id: 'enarsi-infrastructure-services', title: 'Infrastructure services',
    summary: 'Follow a branch incident across access, time, reporting and queueing.',
    lessons: [{
      id: 'enarsi-services', title: 'Repair the evening support desk',
      outcome: 'Recover central operator privileges, reject a retired login, authenticate time, restore the remote flow collector and meet a voice deadline under load.',
      theory: '', lab: 'enarsi-services', estimatedMinutes: 40, topic: 'Infrastructure services',
    }],
  },
  {
    id: 'enarsi-troubleshooting', title: 'Forwarding diagnostics',
    summary: 'Compare live decisions before and after a repair and explain each result with a packet path.',
    lessons: [{
      id: 'enarsi-evidence', title: 'Trace the missing orders route',
      outcome: 'Isolate a failed request, distinguish an incorrect prefix from a link failure and demonstrate the repair without exposing an adjacent network.',
      theory: '', lab: 'enarsi-evidence', estimatedMinutes: 40, topic: 'Conditional packet tracing',
    }],
  },
];
