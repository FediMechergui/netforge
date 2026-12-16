import { checkConsoleLabs } from './check-console-labs.mjs';

await checkConsoleLabs([
  {
    course: 'CCNP · routing',
    title: 'Recover a partner route across an NSSA',
    settleBeforeConfirmation: true,
    commands: {
      R1: ['router ospf 1', 'no area 30 stub', 'area 30 nssa', 'redistribute static subnets metric 35 metric-type 2 tag 230', 'exit'],
      R2: ['router ospf 1', 'no area 30 nssa translate type7', 'area 30 nssa default-information-originate metric 8 metric-type 2', 'exit'],
    },
    confirmations: {
      R1: ['show ip ospf database nssa-external', 'Forwarding address 10.30.12.1, tag 230'],
      R2: ['show ip ospf database external self-originate', 'Forwarding address 10.30.12.1, tag 230'],
    },
  },
  {
    course: 'CCNP · routing',
    title: 'Rotate the campus routing keys without an outage',
    settleBeforeConfirmation: true,
    commands: {
      R1: ['key chain CAMPUS', 'key 10', 'key-string Cedar10', 'exit', 'key 20', 'key-string Maple20',
        'cryptographic-algorithm hmac-sha-384', 'accept-lifetime 07:58:00 6 Jan 2025 infinite',
        'send-lifetime 08:00:00 6 Jan 2025 infinite', 'exit', 'exit'],
    },
    confirmations: { R1: ['show ip ospf interface gi0/0', 'fully adjacent 1'] },
  },
  {
    course: 'CCNP · routing',
    title: 'Repair a branch summary that hides the wrong network',
    settleBeforeConfirmation: true,
    commands: {
      R2: ['no ip prefix-list BRANCH seq 5', 'ip prefix-list BRANCH seq 5 deny 10.50.0.0/24',
        'router ospf 1', 'no area 10 range 10.44.0.0 255.255.255.0', 'area 10 range 10.44.0.0 255.255.252.0'],
    },
    confirmations: { R2: ['show ip prefix-list BRANCH 10.44.1.0/24', 'permit at sequence 10'] },
  },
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
