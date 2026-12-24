import type {LabAssertion,ScenarioInfo} from '../../contracts/scenario.js';
import {hashSecret,secretTokens} from '../../cli/secrets.js';
import {ccna3QosVoiceFirst} from './ccna3/qos.js';
import {configText,section} from './kit.js';

const seed = 53311, serial = 'Serial0/0/0', lan = 'GigabitEthernet0/0', peer = '10.0.0.2';
const login = (device:string,name:string,role:number,password:string) =>
  'username '+name+' privilege '+role+' secret '+secretTokens(hashSecret(device,password)).join(' ');
const timeKey = 'ntp authentication-key 17 cmac-aes-128 ClassTimeLab2026';
const wan = [
  ['hostname R1','ip domain-name desk.lab','crypto key generate rsa modulus 1024','ip ssh version 2',
    'ip ssh authentication-retries 1',login('r1','helper',15,'Retired53')],
  section('line vty 0 4',['transport input ssh','login local','exec-timeout 1 0']),
  ['aaa new-model','radius-server host '+peer+' key OldDesk53','radius-server timeout 2',
   'aaa authentication login default group radius local','aaa accounting exec default start-stop group radius'],
  [timeKey,'ntp authenticate'],
  ['flow exporter SHIFT destination '+peer+' port 4740 observation-domain 5311',
   'flow monitor LINE exporter SHIFT sample-one-in 2 idle-timeout 1'],
  ['access-list 117 permit udp any any range 16384 32767'],
  section('class-map match-all CALL',['match access-group 117']),
  section('policy-map MARK',['class CALL',' set dscp ef']),
  section('class-map match-all AUDIO',['match dscp ef']),
  section('policy-map VOICE-FIRST',['class AUDIO',' priority 32','class class-default',' fair-queue']),
];
const office = [
  ['hostname R2',login('r2','helper',1,'Read53'),'radius-server client 10.0.0.1 key Desk53'],
  ['ntp master 2','ntp authenticate',timeKey,'ntp trusted-key 17'],
  ['ipfix collector','ip http server','ip http page /desk Ready for the evening shift'],
];
const goals = ['Recover a central operator session','Keep local privilege from overriding rejection',
  'Restore an authenticated clock','Trace the missing flow reports','Meet the voice deadline under load'];
function build(){
  const base=ccna3QosVoiceFirst.build();
  return {...base,seed,objectives:goals,notes:'R1 serves the branch. R2 provides identity, time, IPFIX collection and a test page.',
    devices:base.devices.map(d=>{
      if (d.name!=='R1' && d.name!=='R2') return d;
      const additions = configText(d.name==='R1'?wan:office).replace(/^hostname R[12]\r?\n/,'');
      const config = d.config!.replace(/end\s*$/,'')+additions;
      return {...d,config};
    })};
}
const ssh = (password:string,success:boolean):LabAssertion=>({kind:'service',from:'PC-V',to:'R1',service:'ssh',user:'helper',password,
  aaa:success?{source:'radius',role:'operator',accountingAt:'R2'}:{source:'radius'},expect:success?'success':'fail',timeoutMs:8000});
const signed:LabAssertion = {kind:'process',device:'R1',process:'ntp',path:'peers.keyId=17.authenticated',equals:true};
export const enarsiServices:ScenarioInfo = {
  name:'enarsi-services',category:'ccnp-lab',labType:'troubleshoot',course:'Advanced routing and services',
  title:'Repair the evening support desk',topic:'Infrastructure services',seed,version:1,difficulty:3,estimatedMinutes:40,
  description:'Recover central sign-in, a verified clock, bidirectional flow records and a usable voice line after a router replacement.',
  tags:['RADIUS','SSH','NTP','IPFIX','QoS','troubleshooting'],objectives:goals,requires:ccna3QosVoiceFirst.requires,build,
  instructions:[
    '## The desk can ping. Can it take calls?',
    '',
    'A replacement router inherited the routes but lost part of its service configuration. Work on R1. R2 at 10.0.0.2 already serves the directory, time and the collector. The 128 kb/s serial link must carry calls and file traffic together.',
    '',
    '1. Review the VTY and RADIUS settings. The approved shared training value is Desk53. Admit helper with Read53 as a central operator and record both session events. Keep SSH only. The retired local value Retired53 must fail when the directory replies.',
    '2. R1 already stores time key 17. Trust it and require it on the R2 association. Confirm stratum 3. Withdrawing trust must stop synchronization without breaking forwarding.',
    '3. Remove the old SHIFT exporter line in full and recreate it. Correct exporter SHIFT to UDP 4739 in domain 5311. Keep LINE sampling one packet in two. Observe ingress on both R1 links. Request http://10.0.0.2/desk on PC-V and compare the two directions at R2.',
    '4. Apply MARK at the LAN entrance and VOICE-FIRST where packets leave on Serial0/0/0. Set its bandwidth to match the circuit. Keep the voice reservation at 32 kb/s. Check admission and verify that voice arrives within 100 ms under bulk load.',
    '',
    'The grader uses isolated sessions, a trust change, a real web request in the simulation and simultaneous flows. The original network remains available for diagnosis.',
  ].join('\n'),
  tasks:[
    {id:'operator',title:goals[0]!,points:20,description:'Authenticate helper centrally as an operator and close its accounting session.',
      assertions:[ssh('Read53',true)],feedbackOnFail:'Compare the configured client and server key. Check the central operator privilege and accounting replies.'},
    {id:'reject',title:goals[1]!,points:15,description:'Refuse the retired credential through a central rejection over SSH.',
      assertions:[{kind:'fact',device:'R1',fact:'vty.transport',equals:'ssh'},ssh('Retired53',false)],
      feedbackOnFail:'A timeout alone cannot demonstrate rejection. Keep the directory reachable.'},
    {id:'time',title:goals[2]!,points:20,description:'Select R2 at stratum 3, then stop trusting its time after withdrawal.',
      assertions:[signed,{kind:'fact',device:'R1',fact:'ntp.peer',equals:'R2'},{kind:'fact',device:'R1',fact:'ntp.stratum',equals:3},
        {kind:'process',device:'R1',process:'ntp',path:'auth.required',equals:true},
        {kind:'connectivity',from:'PC-V',to:'PC-S',expect:'success',settleMs:5000,
          after:[{config:{device:'R1',lines:['no ntp trusted-key 17']}}],then:[{kind:'fact',device:'R1',fact:'ntp.synced',equals:false}]}],
      feedbackOnFail:'Trust key 17 and bind it to the R2 peer. Keep authentication mandatory.'},
    {id:'reports',title:goals[3]!,points:20,description:'Deliver sampled requests and replies to the remote collector.',
      assertions:[{kind:'captureIpfixTransport',at:{device:'PC-V',port:'GigabitEthernet0'},from:'PC-V',
        url:'http://10.0.0.2/desk',responseContains:'Ready for the evening shift',exporterDevice:'R1',exporterName:'SHIFT',
        collectorDevice:'R2',collectorAddress:peer,collectorPort:4739,observationDomainId:5311,sampleInterval:2,runMs:30000,minRecords:2}],
      feedbackOnFail:'Check port 4739, domain 5311 and the input monitor on both links.'},
    {id:'voice',title:goals[4]!,points:25,description:'Admit the serial priority queue and carry voice without loss through bulk congestion.',
      assertions:[
        {kind:'config',device:'R1',path:'interface.Serial0/0/0.bandwidth',equals:'128'},
        {kind:'fact',device:'R1',fact:'qos.inputPolicy',subject:lan,equals:'MARK'},
        {kind:'fact',device:'R1',fact:'qos.outputPolicy',subject:serial,equals:'VOICE-FIRST'},
        {kind:'fact',device:'R1',fact:'qos.admitted',subject:serial,equals:true},
        {kind:'config',device:'R1',path:'policy-map.VOICE-FIRST.class.AUDIO.priority',equals:'32'},
        {kind:'traffic',flows:[{id:'call',from:'PC-V',to:'PC-S',dst:'192.168.2.10',dstPort:16384,pps:50,sizeBytes:60},
          {id:'files',from:'PC-D',to:'PC-S',dst:'192.168.2.10',rateKbps:200,sizeBytes:1000}],runMs:10000,
          expect:[{receiver:'PC-S',flow:'call',maxLossPct:0,maxDelayMs:100},{receiver:'PC-S',flow:'files',maxLossPct:75}]}],
      feedbackOnFail:'Confirm the ingress marking and the admitted serial policy. Blocking bulk completely cannot restore the service.'},
  ],
  solution:{R1:['radius-server host '+peer+' key Desk53','ntp trusted-key 17','ntp server '+peer+' key 17',
    'no flow exporter SHIFT destination '+peer+' port 4740 observation-domain 5311',
    'flow exporter SHIFT destination '+peer+' port 4739 observation-domain 5311',
    'interface '+lan,'ip flow monitor LINE input','service-policy input MARK','exit',
    'interface '+serial,'bandwidth 128','ip flow monitor LINE input','service-policy output VOICE-FIRST','exit']},
};
