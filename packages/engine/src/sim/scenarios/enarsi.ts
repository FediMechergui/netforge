/** P5 ENARSI exercises over advanced EIGRP behavior. */
import type { ScenarioInfo } from '../../contracts/scenario.js';
import type { TopologyDevice } from '../../contracts/topology.js';
import { pcConfig } from './templates.js';
import { PC, device, link, section } from './kit.js';
import { ccna3EigrpFeasibleSuccessor } from './ccna3/eigrp.js';
import { enarsiRib } from './enarsi-rib.js';

const baseSolution = ccna3EigrpFeasibleSuccessor.solution ?? {};
const EIGRP_STUB_LAN = '10.4.0.0/24';

/** Apply the EIGRP feasibility condition and variance limit to install a useful unequal-cost path. */
export const enarsiEigrpVariance: ScenarioInfo = {
  ...ccna3EigrpFeasibleSuccessor,
  name: 'enarsi-eigrp-variance',
  category: 'ccnp-lab',
  course: 'Advanced routing and services',
  topic: 'Advanced EIGRP',
  title: 'Admit only useful unequal-cost paths',
  description: 'Measure a feasible backup path, calculate its variance threshold, and install it without admitting an unsafe or over-budget route.',
  version: 1,
  estimatedMinutes: 25,
  objectives: [
    'Use the reported distance to confirm a candidate satisfies EIGRP feasibility.',
    'Select a variance that admits the candidate metric while excluding it below the threshold.',
    'Verify that the route remains within maximum-paths and still reaches the destination.',
  ],
  instructions: [
    '## Situation',
    '',
    'R1 reaches R4’s LAN through R2 over gigabit links or through R3 over a slower 100 Mb/s circuit. Both routers advertise the same destination. The R3 path is slower, but its reported distance is below R1’s feasible distance, so it is a feasible successor.',
    '',
    '## Measure the path budget',
    '',
    '1. Configure EIGRP AS 100 on all four routers and describe both ends of the R1–R3 circuit with `bandwidth 100000` and `delay 10`.',
    '2. On R1, inspect `show ip eigrp topology 10.4.0.0/24`. The best metric is 3328. R3 reports 3072, which is below the feasible distance; its computed metric through R1 is 28672.',
    '3. The smallest integer multiplier that admits R3 is `ceil(28672 / 3328) = 9`. Set `variance 9` under `router eigrp 100` on R1. A value of 8 must leave R3 out.',
    '4. Verify that `show ip route 10.4.0.0` lists two installed paths, that R3 is one of them, and that R1 can still reach PC4.',
    '',
    'Variance does not remove the feasibility condition. A candidate with a reported distance at or above the best feasible distance is not eligible, even if its metric falls below the multiplier. `maximum-paths` still caps the installed set.',
  ].join('\n'),
  tasks: [
    {
      id: 'path-metrics',
      title: 'Measure both candidate paths',
      description: 'Describe the slow circuit at both ends and keep the correct lowest-metric successor through R2.',
      points: 30,
      hint: 'EIGRP uses each router’s outgoing interface bandwidth and delay. Configure both ends of the rented circuit.',
      assertions: [
        { kind: 'config', device: 'R1', path: 'interface.GigabitEthernet0/1.bandwidth', equals: '100000' },
        { kind: 'config', device: 'R1', path: 'interface.GigabitEthernet0/1.delay', equals: '10' },
        { kind: 'config', device: 'R3', path: 'interface.GigabitEthernet0/0.bandwidth', equals: '100000' },
        { kind: 'config', device: 'R3', path: 'interface.GigabitEthernet0/0.delay', equals: '10' },
        { kind: 'route', device: 'R1', destination: '10.4.0.10', network: '10.4.0.0/24', source: 'EIGRP', nextHop: '10.0.12.2', metric: 3328 },
      ],
      feedbackOnFail: 'The lowest path is through R2 at metric 3328. Check both ends of the slow circuit before changing route policy.',
    },
    {
      id: 'variance-threshold',
      title: 'Set the minimum admitting variance',
      description: 'Use variance 9: 28672 is within nine times the best metric, while variance 8 is too small.',
      points: 40,
      dependsOn: ['path-metrics'],
      hint: 'Compute the ceiling of the alternate metric divided by the best metric: 28672 ÷ 3328.',
      assertions: [
        { kind: 'config', device: 'R1', path: 'router.eigrp.variance', equals: '9' },
        { kind: 'route', device: 'R1', destination: '10.4.0.10', network: '10.4.0.0/24', source: 'EIGRP', nextHop: '10.0.13.3', minPaths: 2 },
      ],
      feedbackOnFail: 'R3 must pass both tests: its reported distance is below the feasible distance, and its metric is no more than nine times the best metric.',
    },
    {
      id: 'bounded-forwarding',
      title: 'Keep the route useful and bounded',
      description: 'Install no more than two candidate paths and preserve end-to-end reachability to PC4.',
      points: 30,
      dependsOn: ['variance-threshold'],
      hint: 'Variance is an upper metric ratio, not a substitute for a working route. Verify the route and the destination.',
      assertions: [
        { kind: 'route', device: 'R1', destination: '10.4.0.10', network: '10.4.0.0/24', source: 'EIGRP', minPaths: 2 },
        { kind: 'connectivity', from: 'R1', to: 'PC4', expect: 'success' },
      ],
      feedbackOnFail: 'Keep maximum-paths at its limit and confirm both installed paths still forward to the LAN behind R4.',
    },
  ],
  solution: {
    ...baseSolution,
    R1: [...(baseSolution.R1 ?? []), 'router eigrp 100', 'variance 9', 'exit'],
  },
};

/** A branch's stub capability limits its advertisements and keeps core queries out of the spoke domain. */
export const enarsiEigrpStub: ScenarioInfo = {
  ...ccna3EigrpFeasibleSuccessor,
  name: 'enarsi-eigrp-stub',
  category: 'ccnp-lab',
  course: 'Advanced routing and services',
  topic: 'Advanced EIGRP',
  title: 'Keep a branch outside the query domain',
  description: 'Advertise only branch-local networks and verify that the hub stops EIGRP queries at the stub boundary.',
  version: 1,
  estimatedMinutes: 30,
  objectives: [
    'Configure EIGRP stub advertisements for connected networks and summaries.',
    'Verify a neighbor recognizes the stub capability and the branch does not transit-leak learned core routes.',
    'Observe route withdrawal when the hub loses its core path without extending a query to the branch.',
  ],
  instructions: [
    '## Situation',
    '',
    'R3 is a remote branch connected to the core at R4 and to hub R1. The branch must learn core routes for its own traffic, but it should advertise only its own connected networks and must not extend core queries.',
    '',
    '## Configure and observe',
    '',
    '1. Configure EIGRP AS 100 on all four routers and describe the R1–R3 circuit as 100 Mb/s with `bandwidth 100000` and `delay 10` at both ends.',
    '2. Under `router eigrp 100` on R3, enter `eigrp stub`. The default advertises connected and summary route categories. Here only connected networks are simulated; static, redistributed and summary route origins are retained as configuration choices for their later feature units.',
    '3. On R1, run `show ip eigrp neighbors` and confirm R3 is marked `yes` under Stub. Run `show ip route 10.4.0.0`: R1 reaches R4’s LAN through R2 only because R3 does not transit-advertise that learned route.',
    '4. Enable `debug eigrp fsm` on R1. Shut R1 `GigabitEthernet0/0`, the R2 uplink. R1 withdraws the R4 LAN route and does not enter an active query for it because its only remaining peer is a stub. The destination is now unreachable from R1; restore the interface with `no shutdown` and confirm normal routing returns.',
    '',
    'Stub status is a query-boundary signal sent in EIGRP hellos. A hub excludes a stub peer from DUAL query targets. A stub can still learn routes and use them for its own forwarding.',
  ].join('\n'),
  build: () => {
    const base = ccna3EigrpFeasibleSuccessor.build();
    return {
      ...base,
      objectives: ['Form EIGRP neighbours', 'Restrict branch advertisements', 'Keep core queries out of the stub domain'],
      notes: 'A four-router EIGRP topology for teaching branch stub advertisement and query-scope boundaries.',
    };
  },
  tasks: [
    {
      id: 'stub-advertisements',
      title: 'R3 advertises only approved stub routes',
      description: 'R3 uses the default connected and summary stub policy; R1 reaches the R4 LAN through R2 only.',
      points: 35,
      hint: 'The default `eigrp stub` policy sends connected and summary route categories. Learned EIGRP routes are not transit-advertised.',
      assertions: [
        { kind: 'process', device: 'R3', process: 'eigrp', path: 'process.stub.routeTypes.0', equals: 'connected' },
        { kind: 'process', device: 'R3', process: 'eigrp', path: 'process.stub.routeTypes.1', equals: 'summary' },
        { kind: 'route', device: 'R1', destination: '10.4.0.10', network: EIGRP_STUB_LAN, source: 'EIGRP', nextHop: '10.0.12.2' },
      ],
      feedbackOnFail: 'A stub branch may advertise its connected and summary categories, but it must not forward a route learned from the EIGRP core.',
    },
    {
      id: 'peer-status',
      title: 'R1 recognizes the stub boundary',
      description: 'R1 has an up EIGRP adjacency to R3 and marks the peer as a stub.',
      points: 25,
      hint: 'Stub status is carried in the hello stub TLV and appears in the neighbor row.',
      assertions: [
        { kind: 'table', device: 'R1', table: 'eigrp-neighbors', where: { address: '10.0.13.3', state: 'up', stub: true }, exists: true },
      ],
      feedbackOnFail: 'Check that R3 is configured as an EIGRP stub and that its hello reached R1.',
    },
    {
      id: 'query-boundary',
      title: 'A core failure stops at the stub boundary',
      description: 'After the R1–R2 link is cut, R1 loses the R4 LAN route and the R3 stub does not provide transit reachability.',
      points: 40,
      dependsOn: ['stub-advertisements', 'peer-status'],
      hint: 'Cut the R1–R2 uplink in the grader’s isolated copy. The remaining R1 peer is a stub and is excluded from DUAL query targets.',
      assertions: [
        {
          kind: 'connectivity',
          from: 'R1',
          to: 'PC4',
          expect: 'fail',
          after: [{ cut: { a: 'R1', b: 'R2', aPort: 'GigabitEthernet0/0' } }],
          settleMs: 5000,
          then: [{ kind: 'route', device: 'R1', destination: '10.4.0.10', none: true }],
        },
      ],
      feedbackOnFail: 'R1 has no alternate advertisement for the core LAN through a stub branch; confirm the branch sends its stub status and does not forward learned core routes.',
    },
  ],
  solution: {
    ...baseSolution,
    R3: [...(baseSolution.R3 ?? []), 'router eigrp 100', 'eigrp stub', 'exit'],
  },
  seed: 510,
};

const EIGRP_SUMMARY = '10.4.0.0/22';

function addSummaryLan(base: TopologyDevice): TopologyDevice {
  const lines = (base.config ?? '').trimEnd().split(/\r?\n/);
  if (lines.at(-1) === 'end') lines.pop();
  return {
    ...base,
    config: [...lines, 'ip route 0.0.0.0 0.0.0.0 10.0.24.2', '!', 'interface GigabitEthernet0/1/1', ' ip address 10.4.1.1 255.255.255.0', ' no shutdown', '!', 'end', ''].join('\n'),
  };
}

/** Advertise two branch LANs as one interface summary while retaining local connected reachability. */
export const enarsiEigrpSummary: ScenarioInfo = {
  ...ccna3EigrpFeasibleSuccessor,
  name: 'enarsi-eigrp-summary',
  category: 'ccnp-lab',
  course: 'Advanced routing and services',
  topic: 'Advanced EIGRP',
  title: 'Summarise branch routes without black-holing local hosts',
  description: 'Advertise the two branch LANs as one /22, suppress their component routes upstream, and keep the summary discard route from affecting real local LANs.',
  version: 1,
  estimatedMinutes: 30,
  objectives: [
    'Configure matching EIGRP summaries on both routed uplinks.',
    'Verify the summary is advertised upstream and its component routes are suppressed there.',
    'Verify a local discard route protects against traffic for uncovered addresses inside the summary.',
    'Confirm the more-specific connected LAN routes still reach both branch hosts.',
  ],
  instructions: [
    '## Situation',
    '',
    'R4 owns two connected LANs: `10.4.0.0/24` with PC4 and `10.4.1.0/24` with PC5. R1 should learn one aggregate route, `10.4.0.0/22`, across either core uplink. The component `/24` routes should not appear in R1’s EIGRP table.',
    '',
    'PC6 is an isolated probe host in unused `10.4.2.0/24`. R4 also has a default route toward the core. The summary discard must stop this unused aggregate space from looping upstream while the two connected LANs remain reachable.',
    '',
    '## Configure both boundaries',
    '',
    '1. Configure EIGRP AS 100 on R1–R4 with `router eigrp 100` and `network 10.0.0.0`.',
    '2. On R4, add `ip summary-address eigrp 100 10.4.0.0 255.255.252.0` under both `GigabitEthernet0/0/0` and `GigabitEthernet0/0/1`. These are the R2 and R3 uplinks.',
    '3. On R1, inspect `show ip route eigrp` and confirm `10.4.0.0/22` is installed through R2 while `10.4.0.0/24` and `10.4.1.0/24` are absent as EIGRP routes.',
    '4. On R4, inspect `show ip route 10.4.0.0`. The EIGRP `/22` discard route covers unknown destinations in the aggregate, while the two connected `/24` routes are longer matches.',
    '5. Verify R1 can still ping both PC4 and PC5. A summary must preserve forwarding for every real component network.',
    '',
    'The local discard route prevents a packet for an unused address inside the aggregate from following a less-specific default or looping back toward the summarizing router. Longest-prefix matching preserves the connected LANs. The optional administrative distance defaults to 5. Leak maps and automatic summarization are not part of this simulator slice.',
  ].join('\n'),
  build: () => {
    const base = ccna3EigrpFeasibleSuccessor.build();
    const devices = base.devices.map((item) => item.name === 'R4' ? addSummaryLan(item) : item);
    devices.push({
      id: 'pc5', type: PC, name: 'PC5', position: { logical: [860, 390] }, power: true,
      config: pcConfig('PC5', '10.4.1.10', '255.255.255.0', '10.4.1.1'),
    });
    devices.push(device('pc6', PC, 'PC6', 980, 480, pcConfig('PC6', '10.4.2.10', '255.255.255.0', '10.4.2.1')));
    return {
      ...base,
      devices,
      links: [...base.links, link('l_r4_pc5', 'r4', 'GigabitEthernet0/1/1', 'pc5', 'GigabitEthernet0')],
      objectives: ['Summarise two connected branch networks', 'Suppress more-specific advertisements upstream', 'Verify discard and longest-prefix forwarding'],
      notes: 'A four-router EIGRP topology with two R4 LANs and matching summaries on the R2 and R3 uplinks.',
    };
  },
  tasks: [
    {
      id: 'summarize-both-uplinks',
      title: 'Summarise on both R4 uplinks',
      description: 'R4 uses the same /22 EIGRP summary on its R2 and R3 uplinks with the default administrative distance.',
      points: 30,
      hint: 'Apply the interface command to both adjacencies. A correct prefix on only one uplink leaves the other path inconsistent.',
      assertions: [
        { kind: 'config', device: 'R4', path: 'interface.GigabitEthernet0/0/0.ip.summary-address', equals: 'eigrp 100 10.4.0.0 255.255.252.0' },
        { kind: 'config', device: 'R4', path: 'interface.GigabitEthernet0/0/1.ip.summary-address', equals: 'eigrp 100 10.4.0.0 255.255.252.0' },
      ],
      feedbackOnFail: 'Configure the same aggregate on both R4 core-facing interfaces so either adjacency advertises consistent coverage.',
    },
    {
      id: 'summary-advertisement',
      title: 'R1 learns one aggregate',
      description: 'R1 installs the EIGRP summary and no longer installs either component as a separate EIGRP route.',
      points: 30,
      dependsOn: ['summarize-both-uplinks'],
      hint: 'The expected network is 10.4.0.0/22; EIGRP suppresses more-specific covered routes on the summarizing interfaces.',
      assertions: [
        { kind: 'route', device: 'R1', destination: '10.4.0.10', network: EIGRP_SUMMARY, source: 'EIGRP', ad: 90, nextHop: '10.0.12.2' },
        { kind: 'table', device: 'R1', table: 'rib', where: { key: '10.4.0.0/24', source: 'EIGRP' }, exists: false },
        { kind: 'table', device: 'R1', table: 'rib', where: { key: '10.4.1.0/24', source: 'EIGRP' }, exists: false },
      ],
      feedbackOnFail: 'Check the summary mask and verify that R4 advertises the aggregate in place of both component routes.',
    },
    {
      id: 'discard-and-connected-routes',
      title: 'Discard uncovered traffic while preserving LANs',
      description: 'R4 installs the local /22 discard route, retains both connected /24 routes, and forwards to PC4 and PC5.',
      points: 40,
      dependsOn: ['summary-advertisement'],
      hint: 'The discard route is a less-specific fallback. Connected /24s must win for the real LAN destinations.',
      assertions: [
        { kind: 'table', device: 'R4', table: 'rib', where: { network: '10.4.0.0', prefixLen: 22, source: 'EIGRP', ad: 5, discard: true }, exists: true },
        { kind: 'route', device: 'R4', destination: '10.4.0.10', network: '10.4.0.0/24', source: 'C' },
        { kind: 'route', device: 'R4', destination: '10.4.1.10', network: '10.4.1.0/24', source: 'C' },
        { kind: 'connectivity', from: 'R1', to: 'PC4', expect: 'success' },
        { kind: 'connectivity', from: 'R1', to: 'PC5', expect: 'success' },
        { kind: 'connectivity', from: 'R1', to: 'PC6', expect: 'fail' },
      ],
      feedbackOnFail: 'Keep the discard route local to the summary boundary and check the connected routes and host gateways for both component LANs.',
    },
  ],
  solution: {
    ...baseSolution,
    R4: [
      ...(baseSolution.R4 ?? []),
      'interface GigabitEthernet0/0/0', 'ip summary-address eigrp 100 10.4.0.0 255.255.252.0', 'exit',
      'interface GigabitEthernet0/0/1', 'ip summary-address eigrp 100 10.4.0.0 255.255.252.0', 'exit',
    ],
  },
  seed: 512,
};

const primaryFailure = [{ cut: { a: 'R1', b: 'R2', aPort: 'GigabitEthernet0/0' } }] as const;
const dualObjectives = ['Restore the backup adjacency', 'Recover the feasible successor', 'Verify bounded query recovery'];

export const enarsiEigrpDual: ScenarioInfo = {
  ...ccna3EigrpFeasibleSuccessor,
  name: 'enarsi-eigrp-dual', category: 'ccnp-lab', labType: 'troubleshoot', course: 'Advanced routing and services',
  title: 'Recover two routes after a core link fails', topic: 'Advanced EIGRP',
  description: 'Restore a missing adjacency and correct a circuit metric. Prove why one destination can fail over immediately while another needs a query.',
  version: 1, seed: 513, estimatedMinutes: 30, difficulty: 3, objectives: dualObjectives,
  instructions: [
    '## Handover', '',
    'R1 reaches the branch through R2 today. A maintenance window will remove the R1–R2 link. The backup circuit between R1 and R3 is 100 Mb/s with 100 µs delay. The R3–R4 link is gigabit with 10 µs delay. The change record says that neither the leased circuit nor the R2 path should be altered.',
    '', '## Reconstruct the failure', '',
    '1. On R1 inspect `show ip eigrp neighbors`. Trace the missing peer to R3. Check which R3 interface suppresses hellos and restore peering on that circuit in AS 100.',
    '2. Use `show ip eigrp topology all-links` on R1. Compare the reported distance from R3 with the feasible distance for 10.4.0.0/24. Use the circuit record to find the incorrect delay on R3 and restore the metric of its gigabit uplink.',
    '3. Compare 10.0.24.0/24 with 10.4.0.0/24. Record which prefix has a feasible successor and which requires neighbor replies. An equal reported distance fails the strict feasibility condition.',
    '4. Enable `debug eigrp fsm` on R1. Shut its Gi0/0 and observe the route transitions, then restore the interface and end debugging with `undebug all`. Leave both circuits up for grading. The checker repeats the cut on a copy and verifies forwarding within half a simulated second.',
  ].join('\n'),
  build() {
    const world = ccna3EigrpFeasibleSuccessor.build();
    world.seed = 513;
    world.objectives = [...dualObjectives];
    world.notes = 'The primary path is in service. Use the as-built circuit record to diagnose two discrepancies on R3.';
    for (const router of world.devices) {
      if (router.type === PC) continue;
      const lines = router.config!.trimEnd().split(/\r?\n/);
      const configured = lines.slice(0, -1).flatMap(line => {
        if (router.name === 'R1' && line === 'interface GigabitEthernet0/1' ||
            router.name === 'R3' && line === 'interface GigabitEthernet0/0') return [line, ' bandwidth 100000', ' delay 10'];
        if (router.name === 'R3' && line === 'interface GigabitEthernet0/1') return [line, ' delay 20'];
        return [line];
      });
      const eigrp = ['network 10.0.0.0'];
      if (router.name === 'R3') eigrp.push('passive-interface GigabitEthernet0/0');
      router.config = [...configured, ...section('router eigrp 100', eigrp), '!', 'end', ''].join('\n');
    }
    return world;
  },
  tasks: [
    { id: 'repair-peer', title: 'Restore the backup circuit adjacency', points: 25,
      description: 'Both ends of the R1–R3 circuit exchange hellos while the existing primary route stays in service.',
      assertions: [
        { kind: 'neighbor', device: 'R1', protocol: 'eigrp', neighbor: 'R3', state: 'up' },
        { kind: 'neighbor', device: 'R3', protocol: 'eigrp', neighbor: 'R1', state: 'up' },
        { kind: 'route', device: 'R1', destination: '10.4.0.10', source: 'EIGRP', nextHop: '10.0.12.2', metric: 3328 },
      ] },
    { id: 'promote-alternate', title: 'Recover the immediate LAN alternate', points: 40, dependsOn: ['repair-peer'],
      description: 'R3 reports 3072 for the branch LAN. R1 can promote this feasible successor and still reach PC4 after the cut.',
      assertions: [
        { kind: 'fact', device: 'R1', fact: 'eigrp.feasibleSuccessor', subject: EIGRP_STUB_LAN, equals: 'R3' },
        { kind: 'expression', source: "table('R1','eigrp-topology').some(r => r.prefix === '10.4.0.0/24' && r.fd === 3328 && r.feasible.some(p => p.nextHop === '10.0.13.3' && p.rd === 3072 && p.metric === 28672))" },
        { kind: 'connectivity', from: 'R1', to: 'PC4', expect: 'success', after: primaryFailure, settleMs: 500,
          then: [{ kind: 'route', device: 'R1', destination: '10.4.0.10', source: 'EIGRP', iface: 'GigabitEthernet0/1', nextHop: '10.0.13.3', metric: 28672 }] },
      ] },
    { id: 'recover-by-query', title: 'Recover the transit prefix through a query', points: 35, dependsOn: ['repair-peer'],
      description: 'The transit alternate initially has RD equal to FD. After the cut the prefix returns to passive through R3 and the R4 transit address answers.',
      assertions: [
        { kind: 'expression', source: "table('R1','eigrp-topology').some(r => r.prefix === '10.0.24.0/24' && r.fd === 3072 && r.feasible.length === 0 && r.others.some(p => p.nextHop === '10.0.13.3' && p.rd === 3072))" },
        { kind: 'connectivity', from: 'R1', to: 'R4', toAddress: '10.0.24.4', expect: 'success', after: primaryFailure, settleMs: 500,
          then: [
            { kind: 'table', device: 'R1', table: 'eigrp-topology', where: { prefix: '10.0.24.0/24', state: 'passive' }, exists: true },
            { kind: 'route', device: 'R1', destination: '10.0.24.4', network: '10.0.24.0/24', source: 'EIGRP', nextHop: '10.0.13.3', metric: 28672 },
          ] },
      ] },
  ],
  solution: { R3: ['router eigrp 100', 'no passive-interface GigabitEthernet0/0', 'exit', 'interface GigabitEthernet0/1', 'no delay', 'exit'] },
};

export const ENARSI_LABS: readonly ScenarioInfo[] = [enarsiEigrpVariance, enarsiEigrpStub, enarsiEigrpSummary, enarsiEigrpDual, enarsiRib];
