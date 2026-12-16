import { checkConsoleLabs } from './check-console-labs.mjs';

await checkConsoleLabs([{
  course: 'CCNP · core', title: 'Give two floors one exit to the library', settleBeforeConfirmation: true,
  commands: {
    R1: ['router ospf 1', 'area 20 stub'],
    R2: ['router ospf 1', 'area 20 stub no-summary', 'area 20 default-cost 12', 'area 20 range 172.20.8.0 255.255.254.0'],
  },
  confirmations: {
    R1: ['show ip ospf', 'Area 0.0.0.20 (stub)'],
    R2: ['show ip ospf', 'Area 0.0.0.20 (stub, no-summary)'],
  },
}]);
