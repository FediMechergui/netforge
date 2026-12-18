/** P5 course-local exercises that extend existing simulator behavior into the CCNP learning path. */
import type { ScenarioInfo } from '../../contracts/scenario.js';
import { ccna2HsrpGateway } from './ccna2/fhrp.js';
import { ccna2EtherchannelLacp } from './ccna2/etherchannel.js';
import { ccna2StpRootPlacement } from './ccna2/stp.js';
import { encorConfigArchive } from './encor-config-archive.js';
import { encorAssurance } from './encor-assurance.js';
import { encorSecurity } from './encor-security.js';
import { encorProvider } from './encor-provider.js';
import { encorOverlay, encorFabric } from './encor-overlay.js';
import { encorWireless } from './encor-wireless.js';
import { encorAvailability } from './encor-availability.js';
import { encorPbr } from './path-control.js';
import { encorOspfAreas } from './encor-ospf.js';
import { encorCampusDesign, encorCampusSwitching } from './encor-campus.js';

/** First ENCOR vertical slice: a virtual gateway with preemption and observed failover. */
export const encorFirstHop: ScenarioInfo = {
  ...ccna2HsrpGateway,
  name: 'encor-first-hop',
  category: 'ccnp-lab',
  course: 'Enterprise core',
  topic: 'High availability',
  title: 'Keep the default gateway available',
  description: 'Complete an active/standby gateway pair, move hosts to its virtual address, and prove service survives the preferred router going offline.',
  objectives: [
    'Use a shared virtual address instead of coupling hosts to one router.',
    'Select and restore the preferred active gateway with priority and preemption.',
    'Measure reachability before, during and after a router failure.',
  ],
  estimatedMinutes: 25,
};

/** Link-state tracking lowers the preferred gateway's priority while its upstream path is unavailable. */
export const encorHsrpInterfaceTracking: ScenarioInfo = {
  ...ccna2HsrpGateway,
  name: 'encor-hsrp-interface-tracking',
  category: 'ccnp-lab',
  course: 'Enterprise core',
  topic: 'High availability',
  title: 'Tie gateway preference to the uplink',
  description: 'Track the preferred router’s upstream line protocol, hand the virtual gateway to its peer when that path fails, and verify service traffic survives.',
  version: 1,
  objectives: [
    'Track an uplink line protocol with a reusable object.',
    'Lower HSRP priority while the tracked path is down.',
    'Preserve service traffic through gateway and upstream-path failure.',
    'Restore the preferred router after the path recovers.',
  ],
  estimatedMinutes: 25,
  instructions: [
    ccna2HsrpGateway.instructions ?? '',
    '',
    '## Tie gateway preference to the upstream path',
    '',
    'The preferred router must give up the user gateway if its server-side uplink loses line protocol, even while the user-facing interface remains up. On R1, create track object 1 for GigabitEthernet0/1 and attach a priority decrement of 30 to HSRP group 10 on GigabitEthernet0/0. Enable preemption for group 10 on R2 so it can take over when its effective priority is higher.',
    '',
    'Use `show track` and `show standby` to inspect both the input state and the effective priority. Test client traffic with R1\'s upstream link shut down; after the path returns, R1 should regain its configured preference and become active again.',
  ].join('\n'),
  tasks: [
    ...(ccna2HsrpGateway.tasks ?? []),
    {
      id: 'track-uplink',
      title: 'Fail over when the uplink fails',
      description: 'R1 tracks its server-side line protocol, its group 10 priority falls from 110 to 80 on failure, R2 becomes active, and PC1 still reaches SRV.',
      points: 40,
      dependsOn: ['preferred-active', 'virtual-gateway'],
      hint: 'The tracked port must be the uplink. Decrement R1 below R2 and let R2 preempt when it hears the lower priority.',
      assertions: [
        { kind: 'fhrp', device: 'R1', iface: 'GigabitEthernet0/0', group: 10, priority: 110, preempt: true },
        { kind: 'connectivity', from: 'PC1', to: 'SRV', expect: 'success', after: [{ config: { device: 'R1', lines: ['interface GigabitEthernet0/1', ' shutdown'] } }], then: [
          { kind: 'fhrp', device: 'R1', iface: 'GigabitEthernet0/0', group: 10, priority: 80 },
          { kind: 'fhrp', device: 'R2', iface: 'GigabitEthernet0/0', group: 10, state: 'active' },
        ] },
      ],
      feedbackOnFail: 'Check that track object 1 watches R1 GigabitEthernet0/1, the HSRP decrement is 30, and R2 can preempt group 10.',
    },
  ],
  solution: {
    ...ccna2HsrpGateway.solution,
    R1: [
      ...(ccna2HsrpGateway.solution?.R1 ?? []),
      'track 1 interface GigabitEthernet0/1 line-protocol',
      'interface GigabitEthernet0/0',
      'standby 10 track 1 decrement 30',
      'exit',
    ],
    R2: ['interface GigabitEthernet0/0', 'standby 10 preempt', 'exit'],
  },
};

export const encorCampusEtherchannel: ScenarioInfo = {
  ...ccna2EtherchannelLacp,
  name: 'encor-campus-etherchannel',
  category: 'ccnp-lab',
  course: 'Enterprise core',
  topic: 'Campus switching',
  title: 'Restore a resilient campus uplink',
  description: 'Build a consistent LACP bundle, verify it behaves as one logical trunk, and preserve connectivity when one member link fails.',
};

export const encorCampusStp: ScenarioInfo = {
  ...ccna2StpRootPlacement,
  name: 'encor-campus-stp',
  category: 'ccnp-lab',
  course: 'Enterprise core',
  topic: 'Campus switching',
  title: 'Place roots and diagnose blocked paths',
  description: 'Place a predictable spanning-tree root per VLAN, identify the required blocked ports, and configure a second switch as the backup root.',
};

export const ENCOR_LABS: readonly ScenarioInfo[] = [
  encorFirstHop, encorHsrpInterfaceTracking, encorAvailability, encorCampusEtherchannel, encorCampusStp, encorCampusSwitching, encorCampusDesign, encorOspfAreas, encorPbr, encorProvider, encorOverlay, encorFabric, encorWireless, encorAssurance, encorSecurity, encorConfigArchive,
];
