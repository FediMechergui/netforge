import { checkConsoleLabs } from './check-console-labs.mjs';

await checkConsoleLabs([
  {
    course: 'CCNP · routing',
    title: 'Share a branch summary across unequal links',
    settleBeforeConfirmation: true,
    commands: {
      R4: ['router eigrp 100', 'eigrp stub', 'exit',
        'interface gi0/0/0', 'ip summary-address eigrp 100 10.4.0.0 255.255.252.0', 'exit',
        'interface gi0/0/1', 'ip summary-address eigrp 100 10.4.0.0 255.255.252.0'],
      R1: ['access-list 15 permit host 10.4.0.0', 'router eigrp 100', 'offset-list 15 in 128 gi0/1', 'variance 9'],
    },
    confirmations: {
      R4: ['show ip route eigrp', '10.4.0.0/22'],
      R1: ['show ip protocols', 'Metric offset in +128 on GigabitEthernet0/1, ACL 15'],
    },
  },
  {
    course: 'CCNP · routing',
    title: 'Separate application and replication paths',
    settleBeforeConfirmation: true,
    commands: {
      R2: ['access-list 31 permit host 10.4.1.0', 'router eigrp 100', 'no offset-list 0 out 200 gi0/0', 'offset-list 31 out 200 gi0/0'],
      R3: ['access-list 32 permit host 10.4.0.0', 'router eigrp 100', 'offset-list 32 out 200 gi0/0'],
    },
    confirmations: {
      R2: ['show ip protocols', 'Metric offset out +200 on GigabitEthernet0/0, ACL 31'],
      R3: ['show ip protocols', 'Metric offset out +200 on GigabitEthernet0/0, ACL 32'],
    },
  },
]);
