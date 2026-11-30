import { checkConsoleLabs } from './check-console-labs.mjs';

const confirmations = {
  R2: ['show ipfix collector', 'IPFIX collector: UDP port 4739'],
  R1: ['show ipfix exporter', 'Input GigabitEthernet0/1: monitor LAB-MONITOR'],
  EDGE: ['show monitor session 1', 'Session 1: active'],
  TRANSIT: ['show vlan id 911', 'Remote SPAN transport enabled'],
  SOC: ['show monitor session 2', 'Session 2: active'],
};
const labs = [
  {
    course: 'P4 · operations', title: 'Export sampled router flows to a collector',
    commands: {
      R2: ['ip http server', 'ip http page /incident CASE-OPS-73: approved inventory heartbeat; workstation PC1', 'ipfix collector'],
      R1: ['flow exporter LAB-EXPORTER destination 10.0.12.2 port 4739 observation-domain 42008',
        'flow monitor LAB-MONITOR exporter LAB-EXPORTER sample-one-in 2 idle-timeout 1',
        'interface Gi0/0', 'ip flow monitor LAB-MONITOR input', 'exit', 'interface Gi0/1', 'ip flow monitor LAB-MONITOR input'],
    },
  },
  {
    course: 'P4 · defense', title: 'Observe a branch from the operations room',
    commands: {
      EDGE: ['vlan 911', 'remote-span', 'exit', 'monitor session 1 source interface Fa0/1 both', 'monitor session 1 destination remote vlan 911'],
      TRANSIT: ['vlan 911', 'remote-span'],
      SOC: ['vlan 911', 'remote-span', 'exit', 'monitor session 2 source remote vlan 911', 'monitor session 2 destination interface Fa0/24'],
    },
  },
];

await checkConsoleLabs(labs.map(lab => ({ ...lab, confirmations })));
