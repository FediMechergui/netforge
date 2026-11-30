import { checkConsoleLabs } from './check-console-labs.mjs';

await checkConsoleLabs([{
  course: 'CCNP · routing',
  title: 'Repair a recursive route to headquarters',
  settleBeforeConfirmation: true,
  commands: { R1: [
    'no ip route 203.0.113.9 255.255.255.255 10.0.0.2 200',
    'ip route 203.0.113.9 255.255.255.255 10.0.0.2 5',
    'no ip route 198.51.100.0 255.255.255.0 198.51.100.99',
    'ip route 198.51.100.0 255.255.255.0 203.0.113.9',
  ] },
  confirmations: { R1: ['show ip route 198.51.100.10', 'Resolved outgoing interface: GigabitEthernet0/1'] },
}]);
