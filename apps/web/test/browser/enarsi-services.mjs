import {checkConsoleLabs} from './check-console-labs.mjs';

await checkConsoleLabs([{
  course:'CCNP · routing',title:'Repair the evening support desk',
  settleAtEntry:true,waitForPrompt:true,settleBeforeConfirmation:true,
  commands:{R1:[
    'radius-server host 10.0.0.2 key Desk53','ntp trusted-key 17','ntp server 10.0.0.2 key 17',
    'no flow exporter SHIFT destination 10.0.0.2 port 4740 observation-domain 5311',
    'flow exporter SHIFT destination 10.0.0.2 port 4739 observation-domain 5311',
    'interface GigabitEthernet0/0','ip flow monitor LINE input','service-policy input MARK','exit',
    'interface Serial0/0/0','bandwidth 128','ip flow monitor LINE input','service-policy output VOICE-FIRST','exit',
  ]},
  confirmations:{R1:['show policy-map interface Serial0/0/0','Output policy VOICE-FIRST']},
}]);
