import type {LabAssertion, ScenarioInfo} from '../../contracts/scenario.js';
import {accessPort, configText, device, LAPTOP, LIGHTWEIGHT_AP, link, MASK24, PC, section, SWITCH, topology, WLC} from './kit.js';

const seed = 55116;
const title = 'Keep a branch printing through controller loss';
const uplink = 'GigabitEthernet0/1';
const apPort = 'FastEthernet0/2';
const profiles = [
  {id:1, profile:'BRANCH', ssid:'BranchPrint', radio:'2.4', name:'DESK', host:10},
  {id:2, profile:'OFFICE', ssid:'OfficeNet', radio:'5', name:'OFFICE', host:11},
] as const;
const personal = ['security wpa2-psk', 'passphrase PrintLab27'];
const controller = configText([
  ['hostname WLC1'], ['vlan 20'], ['vlan 99'],
  section('wlc-interface management', ['vlan 99', 'address 192.168.99.5 ' + MASK24]),
  section('wlc-interface STAFF', ['vlan 20', 'address 192.168.20.5 ' + MASK24]),
  ...profiles.map(p => section('wlan ' + p.id + ' ' + p.profile + ' ' + p.ssid, [...personal, 'interface STAFF', 'radio ' + p.radio])),
  section('interface Vlan99', ['ip address 192.168.99.5 ' + MASK24, 'no shutdown']),
  section('interface Vlan20', ['ip address 192.168.20.5 ' + MASK24, 'no shutdown']),
]);
const distribution = configText([
  ['hostname SW1'], ['vlan 20'], ['vlan 99'],
  section('interface ' + uplink, ['switchport mode trunk', 'switchport nonegotiate', 'spanning-tree portfast trunk']),
  section('interface ' + apPort, ['switchport mode trunk', 'switchport trunk native vlan 99',
    'switchport trunk allowed vlan 99', 'switchport nonegotiate', 'spanning-tree portfast trunk']),
  accessPort('FastEthernet0/3', 20, {portfast:true}),
]);
const ap = configText([['hostname AP1'], ['capwap controller 192.168.99.5'],
  section('interface Vlan1', ['ip address 192.168.99.20 ' + MASK24, 'no shutdown'])]);
const printer = configText([['hostname PRINT'], section('interface GigabitEthernet0', ['ip address 192.168.20.1 ' + MASK24])]);

const outage = {after:[{shutdown:{device:'SW1',port:uplink}}], settleMs:135_000};
const branch = {kind:'path', from:'DESK', to:'PRINT', via:['AP1','SW1'], notVia:['WLC1']} as const;
const office = {kind:'path', from:'OFFICE', to:'PRINT', via:['AP1','SW1','WLC1'],
  tunnelAt:{device:'WLC1', tunnel:'capwap'}} as const;
const joined: LabAssertion = {kind:'process',device:'AP1',process:'capwap-wtp',path:'state',equals:'run'};

export const encorWireless: ScenarioInfo = {
  name:'encor-wireless', category:'ccnp-lab', labType:'guided', course:'Enterprise core', topic:'Enterprise wireless',
  title, seed, version:1, difficulty:2, estimatedMinutes:35, requires:[LAPTOP, LIGHTWEIGHT_AP, PC, SWITCH, WLC],
  tags:['FlexConnect','CAPWAP','WLAN','802.1Q','controller loss'],
  description:'The branch printer sits one switch away, yet a controller outage stops both laptops. Move one WLAN onto the branch trunk and keep the other centrally switched.',
  objectives:[
    'Match the native management VLAN and tagged client VLAN to the access point uplink.',
    'Separate a local client path from a CAPWAP data tunnel on one access point.',
    'Predict which service survives controller loss and verify both paths after rejoin.',
  ],
  instructions:[
    '## Two clients, one printer', '',
    'DESK uses BranchPrint on 2.4 GHz. OFFICE uses OfficeNet on 5 GHz. Both use personal WPA2 and the STAFF interface on VLAN 20. PRINT is a wired host at `192.168.20.1`. Use ICMP as a reachability test. All hosts use static addresses.', '',
    '1. Let AP1 join WLC1. Ping PRINT from both clients. Inspect an echo request from DESK. Why does it go to WLC1 when PRINT is on SW1?',
    '2. On SW1 check `show interfaces trunk`. AP1 sends management frames untagged. Keep VLAN 99 native on FastEthernet0/2 and allow only VLANs 20 and 99. Leave the WLC1 trunk alone.',
    '3. Open WLC1 and edit WLAN 1 under WLANs. Set switching to Local and apply. Keep WLAN 2 central. Keep the existing security and STAFF mappings.',
    '4. Repeat both pings. Trace each request. Look for a VLAN 20 tag added by AP1 for DESK and a CAPWAP decapsulation at WLC1 for OFFICE.',
    '5. On SW1 shut GigabitEthernet0/1. Advance 135 simulated seconds for the echo timeout. Check AP1 and repeat the pings. Which WLAN still works? Restore the port with `no shutdown` and allow 90 simulated seconds for rejoin.',
    '', 'Check your work with the controller link up. The grader repeats the outage and recovery in copies of your network.',
  ].join('\n'),
  build:() => topology(seed, [
    device('wlc1', WLC, 'WLC1', 150, 140, controller),
    device('sw1', SWITCH, 'SW1', 350, 250, distribution),
    device('print', PC, 'PRINT', 150, 360, printer),
    device('ap1', LIGHTWEIGHT_AP, 'AP1', 545, 250, ap),
    ...profiles.map(p => device(p.name.toLowerCase(), LAPTOP, p.name, 615, p.id === 1 ? 200 : 300,
      configText([['hostname ' + p.name], section('interface Wlan0', [
        'ip address 192.168.20.' + p.host + ' ' + MASK24, 'ssid ' + p.ssid, ...personal,
      ])]))),
  ], [
    link('l_wlc1','wlc1',uplink,'sw1',uplink),
    link('l_ap1','ap1','GigabitEthernet0','sw1',apPort),
    link('l_print','print','GigabitEthernet0','sw1','FastEthernet0/3'),
  ], [title], 'Compare the forwarding paths to PRINT with and without the controller.', {profile:'P3'}),
  tasks:[
    {
      id:'trunk', title:'Carry management and local data', points:20,
      description:'AP1 joins WLC1 over the native VLAN. Its trunk carries exactly VLANs 20 and 99.',
      hint:'A working management path can hide a missing client VLAN.',
      feedbackOnFail:'Check the native VLAN and allowed list on SW1 FastEthernet0/2. Wait for AP1 to join.',
      assertions:[
        {kind:'switchport',device:'SW1',port:apPort,mode:'trunk',oper:'trunk',nativeVlan:99,allowedVlans:[20,99]},
        joined,
      ],
    },
    {
      id:'local', title:'Bridge BranchPrint at AP1', points:20,
      description:'WLC1 directs AP1 to bridge DESK traffic into the local VLAN. Its echo reaches PRINT without visiting WLC1.',
      hint:'Change the switching selection on WLAN 1 and keep its interface on STAFF.',
      feedbackOnFail:'Check the WLAN profile on WLC1 and follow the VLAN 20 frame from AP1 to SW1.',
      assertions:[
        {kind:'config',device:'WLC1',path:'wlan.1.flexconnect',equals:'local-switching'},
        {kind:'config',device:'WLC1',path:'wlan.1.interface',equals:'STAFF'}, branch,
      ],
    },
    {
      id:'central', title:'Keep OfficeNet on the controller', points:15,
      description:'OFFICE reaches PRINT through the CAPWAP tunnel to WLC1.',
      hint:'The data path can differ between radios even though the WLANs share a VLAN.',
      feedbackOnFail:'Check the OfficeNet radio, switching setting and controller trunk. WLC1 must receive the tunneled request.',
      assertions:[{kind:'config',device:'WLC1',path:'wlan.2.interface',equals:'STAFF'},office],
    },
    {
      id:'standalone', title:'Survive the controller outage', points:25,
      description:'After the controller times out, DESK still reaches PRINT in standalone mode and OFFICE loses service.',
      hint:'A central WLAN needs the controller for each data frame.',
      feedbackOnFail:'Verify that only BranchPrint is local and its VLAN crosses the AP uplink. Disconnect the controller link, leaving the AP powered.',
      assertions:[
        {kind:'connectivity',from:'DESK',to:'PRINT',expect:'success',...outage,
          then:[{kind:'process',device:'AP1',process:'capwap-wtp',path:'standalone',equals:true}]},
        {kind:'connectivity',from:'OFFICE',to:'PRINT',expect:'fail',...outage},
      ],
    },
    {
      id:'restore', title:'Restore both paths after rejoin', points:20,
      description:'When the link returns, OfficeNet tunnels to WLC1 again and BranchPrint stays local.',
      hint:'Retain management reachability on VLAN 99 even when VLAN 20 is allowed on the AP trunk.',
      feedbackOnFail:'Bring the controller uplink back up. Allow time for discovery, profile delivery and client association.',
      assertions:[{...branch,...outage,afterRestoreMs:90_000}, {...office,...outage,afterRestoreMs:90_000}],
    },
  ],
  solution:{
    SW1:['interface ' + apPort,'switchport trunk allowed vlan 20,99','exit'],
    WLC1:['wlan 1 BRANCH BranchPrint','flexconnect local-switching','exit'],
  },
};
