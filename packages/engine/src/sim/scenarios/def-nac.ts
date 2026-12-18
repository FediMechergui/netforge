import type {LabAssertion, ScenarioInfo} from '../../contracts/scenario.js';
import {encodeReversibleSecret,secretTokens} from '../../cli/secrets.js';
import {accessPort, MASK24, PC, ROUTER, SWITCH, configText, device, link, section, topology} from './kit.js';
import {pcConfig} from './templates.js';

const seed = 44114;
const adapter = 'GigabitEthernet0';
const edge = (i:number) => 'FastEthernet0/' + i;
const training = (key:string) => secretTokens(encodeReversibleSecret(key)).join(' ');
const directory = configText([
  ['hostname AUTH', 'radius-server client 10.42.99.1 key ' + training('Hall42'),
    'nac user finance key ' + training('Desk42')],
  section('interface GigabitEthernet0/0',['ip address 10.42.99.2 ' + MASK24,'no shutdown']),
]);
const switchConfig = configText([
  ['hostname SW1'],['vlan 10'],['vlan 30'],['vlan 99'],
  ...[10,10,10,10,30,99].map((vlan,i) => accessPort(edge(i+1),vlan,{portfast:true})),
  section('interface Vlan99',['ip address 10.42.99.1 ' + MASK24,'no shutdown']),
]);
const hosts = ['DESK','VISITOR','DENIED','FILES','PORTAL'];
function host(name:string,i:number) {
  const address = '192.0.2.' + (i + 11);
  if (i !== 0 && i !== 2) return pcConfig(name,address,MASK24);
  return configText([['hostname ' + name],section('interface ' + adapter,[
    'ip address ' + address + ' ' + MASK24, 'dot1x posture compliant',
    'dot1x credentials ' + (i === 0 ? 'finance key ' + training('Desk42') : 'retired key ' + training('Retired42')),
  ])]);
}

const field = (n:number,key:string,equals:string|number):LabAssertion =>
  ({kind:'process',device:'SW1',process:'eth-switch',path:'dot1x.port=' + edge(n) + '.' + key,equals});
const decision = (n:number,state:string) => field(n,'state',state);
const path = (from:string,to:string,ok:boolean):LabAssertion =>
  ({kind:'connectivity',from,to,expect:ok ? 'success' : 'fail'});
const accessLines = ['aaa new-model','radius-server host 10.42.99.2 key Hall42','radius-server timeout 2',
  'aaa authentication dot1x default group radius','dot1x system-auth-control',
  'interface range FastEthernet0/1 - 3','authentication port-control auto','dot1x guest-vlan 30',
  'dot1x timeout reauth-period 30','exit'];

export const defNac:ScenarioInfo = {
  name:'def-nac',title:'Admit a desk without opening the staff VLAN',category:'security-lab',labType:'guided',
  course:'Network defense',topic:'Device identity',seed,version:1,difficulty:2,estimatedMinutes:38,
  description:'Admit one managed workstation, isolate a silent visitor and deny an unregistered device. Recheck posture and test a directory outage.',
  tags:['802.1X','EAPOL','RADIUS','NAC','guest VLAN'],
  objectives:['Enforce a controlled port.','Separate guest access from explicit denial.','Revoke an active session after a posture change.'],
  requires:[PC,SWITCH,ROUTER],
  instructions:[
    '## Protect three wall ports','',
    'SW1 connects DESK, VISITOR and DENIED to FastEthernet0/1 through 0/3. All three can currently reach FILES at `192.0.2.14` in staff VLAN 10. Only visitor VLAN 30 should reach PORTAL at `192.0.2.15`. The two VLANs use the same IP prefix on purpose. There is no gateway between them.','',
    '1. On SW1 enable AAA and register AUTH at `10.42.99.2` with training key `Hall42`. Set the RADIUS timeout to two seconds. AUTH already trusts the management SVI at `10.42.99.1` and knows the finance device.',
    '2. Use the default dot1x authentication list with the RADIUS group. Enable system authentication control. Keep the management and service ports outside the controlled range.',
    '3. Set automatic port control on FastEthernet0/1 through 0/3. Give silent devices guest VLAN 30 and require reauthentication every 30 seconds. Run to idle.',
    '4. Inspect `show authentication sessions` on SW1 and `show aaa history` on AUTH. DESK must reach only FILES. VISITOR must reach only PORTAL. DENIED responds to EAP but its identity is unregistered. It must reach neither.',
    '5. On DESK enter `dot1x posture noncompliant`. Run to idle and check the port, the directory decision and another ping. Restore `dot1x posture compliant` before grading. Use `dot1x status` to confirm admission.',
    '6. Predict the outcome if AUTH loses power before the next check. The grader repeats both failures in isolated copies.',
  ].join('\n'),
  build:() => topology(seed,[
    device('sw1',SWITCH,'SW1',410,250,switchConfig),
    device('auth',ROUTER,'AUTH',670,250,directory),
    ...hosts.map((name,i) => device(name.toLowerCase(),PC,name,i < 3 ? 145 : 670,
      [90,250,410,90,410][i]!,host(name,i))),
  ],[...hosts.map((name,i) => link('l_' + name.toLowerCase(),name.toLowerCase(),adapter,'sw1',edge(i+1))),
    link('l_auth','auth','GigabitEthernet0/0','sw1',edge(6))],
  ['Check 802.1X at the access layer'],'Use the port decisions and the two isolated services to test access.',{profile:'P3'}),
  tasks:[
    {id:'access',title:'Admit the compliant workstation',points:25,
      description:'DESK authenticates on port 1 and reaches FILES only.',
      assertions:[decision(1,'authorized'),field(1,'user','finance'),field(1,'vlan',10),
        path('DESK','FILES',true),path('DESK','PORTAL',false)],
      feedbackOnFail:'Check the RADIUS peer, dot1x method list, system control and automatic port control.'},
    {id:'guest',title:'Isolate the silent visitor',points:20,
      description:'Port 2 moves to the guest VLAN after its unanswered requests. Only PORTAL responds.',
      assertions:[decision(2,'guest'),field(2,'vlan',30),...[1,2,3].map(n => field(n,'guestVlan',30)),
        path('VISITOR','PORTAL',true),path('VISITOR','FILES',false)],
      feedbackOnFail:'Set guest VLAN 30 on all three controlled ports and allow time for three identity requests.'},
    {id:'reject',title:'Keep a rejected device out',points:20,
      description:'An explicit rejection on port 3 blocks both services.',
      assertions:[decision(3,'rejected'),field(3,'user','retired'),path('DENIED','FILES',false),path('DENIED','PORTAL',false)],
      feedbackOnFail:'A device with an unknown identity has answered EAP. Check that its port received the RADIUS rejection.'},
    {id:'posture',title:'Revoke a live session',points:20,
      description:'After a posture failure DESK loses its previous grant and cannot use a guest fallback.',
      assertions:[decision(1,'authorized'),...['FILES','PORTAL'].map(to => ({
        kind:'connectivity',from:'DESK',to,expect:'fail',settleMs:8000,
        after:[{config:{device:'DESK',lines:['dot1x posture noncompliant']}}],
        then:[decision(1,'rejected')],
      } as const))],
      feedbackOnFail:'Start with DESK compliant. A fresh rejected posture check must close access immediately.'},
    {id:'outage',title:'Expire access during a directory outage',points:15,
      description:'After 30 seconds SW1 rechecks DESK and closes the port when AUTH stops answering.',
      assertions:[decision(1,'authorized'),...[1,2,3].map(n => field(n,'period',30)),
        {kind:'process',device:'SW1',process:'vty',path:'aaa.timeout',equals:2},
        {kind:'connectivity',from:'DESK',to:'FILES',expect:'fail',after:[{powerOff:'AUTH'}],settleMs:40000,
          then:[decision(1,'timeout')]}],
      feedbackOnFail:'Set a 30-second reauthentication interval on all three ports and a two-second RADIUS timeout.'},
  ],
  solution:{SW1:accessLines},
};
