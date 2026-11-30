import { checkConsoleLabs } from './check-console-labs.mjs';

await checkConsoleLabs([{
  course: 'CCNP · routing',
  title: 'Recover two routes after a core link fails',
  settleBeforeConfirmation: true,
  commands: {
    R3: ['router eigrp 100', 'no passive-interface GigabitEthernet0/0', 'exit',
      'interface GigabitEthernet0/1', 'no delay', 'exit'],
  },
  confirmations: { R3: ['show ip eigrp topology 10.4.0.0/24', 'P 10.4.0.0/24, 1 successor, FD 3072'] },
}]);
