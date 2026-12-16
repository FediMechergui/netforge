import { checkConsoleLabs } from './check-console-labs.mjs';

await checkConsoleLabs([
  {
    course: 'CCNP · core', title: 'Protect the campus service boundary', settleBeforeConfirmation: true,
    commands: {
      SW1: ['interface range FastEthernet0/2 - 3', 'switchport access vlan 30', 'exit'],
      R1: ['interface GigabitEthernet0/0', 'standby version 2', 'standby 10 ip 192.168.10.1', 'standby 10 priority 110',
        'standby 10 preempt', 'exit', 'track 1 interface GigabitEthernet0/1 line-protocol', 'interface GigabitEthernet0/0',
        'standby 10 track 1 decrement 30', 'exit'],
      R2: ['interface GigabitEthernet0/0', 'standby 10 preempt', 'exit'],
    },
    confirmations: { SW1: ['show vlan brief', 'TRAINING'], R1: ['show standby brief', '192.168.10.1'], R2: ['show standby brief', '192.168.10.1'] },
  },
  {
    course: 'CCNP · core', title: 'Repair the distribution triangle', settleBeforeConfirmation: true,
    commands: {
      DS1: ['spanning-tree vlan 10 priority 4096', 'spanning-tree vlan 20 priority 8192'],
      DS2: ['interface GigabitEthernet0/2', 'switchport mode trunk', 'exit', 'spanning-tree vlan 20 priority 4096', 'spanning-tree vlan 10 priority 8192'],
      AS1: ['interface FastEthernet0/24', 'switchport trunk allowed vlan 10,20', 'exit'],
    },
    confirmations: { DS1: ['show spanning-tree vlan 10', '4106'], DS2: ['show etherchannel summary', 'bundled'], AS1: ['show interfaces trunk', '10,20'] },
  },
]);
