import type {LabAssertion, ScenarioInfo} from '../../contracts/scenario.js';
import {MASK24, PC, ROUTER, SERVER, SWITCH, configText, device, link, section, topology} from './kit.js';
import {pcConfig} from './templates.js';

const seed = 44117;
const gateway = '192.0.2.10', home = '192.0.2.11', hours = '192.0.2.15', books = '10.83.4.12';
const nic = 'GigabitEthernet0';
const edge = configText([
  ['hostname EDGE'],
  ['access-list 141 permit tcp host '+gateway+' host '+books+' eq 80',
    'access-list 141 deny ip any 10.83.4.0 0.0.0.255','access-list 141 permit ip any any'],
  section('interface GigabitEthernet0/0',['ip address 192.0.2.1 '+MASK24,'ip access-group 141 in','no shutdown']),
  section('interface GigabitEthernet0/1',['ip address 10.83.4.1 '+MASK24,'no shutdown']),
]);
const client = pcConfig('HOME',home,MASK24,'192.0.2.1')+'\nvpn trust remote.library old-ca\n';
const portal = pcConfig('PORTAL',gateway,MASK24,'192.0.2.1')+[
  '', 'vpn identity remote.library branch-ca valid','vpn user mei demo7 active','vpn user temp demo8 active',
  'vpn publish '+books+' /staff allow','service vpn on','',
].join('\n');

function check(expect:'private'|'denied'|'direct'|'revoked'):LabAssertion {
  const direct = expect === 'direct';
  return {kind:'vpnAccess',from:'HOME',gateway:'PORTAL',server:direct?'DAYS':'RECORDS',expect,
    path:direct?'/hours':expect==='denied'?'/staff':'/holds',user:'mei',code:'demo7',
    ...(expect === 'private' && {responseContains:'Four holds ready'}),
    ...(direct && {responseContains:'Saturday 9 to 1',privateServer:'RECORDS'}),
    ...(expect === 'revoked' && {former:{user:'temp',code:'demo8'}})};
}

export const defRemoteVpn:ScenarioInfo = {
  name:'def-remote-vpn',title:'Work a library shift from home',
  category:'security-lab',labType:'guided',course:'Network defense',topic:'Remote access',
  seed,version:1,difficulty:2,estimatedMinutes:30,
  description:'Give a librarian access to the holds queue, revoke a temporary account and keep the public calendar off the private connection.',
  tags:['SSL VPN','simulated TLS','split routing','revocation','least privilege'],requires:[PC,SERVER,SWITCH,ROUTER],
  objectives:['Verify the portal identity before login.','Route a private page over the VPN.','Prove that revocation ends access and the public site remains available.'],
  instructions:[
    '## A shift ends, a session stays open',
    '',
    'Mei works from HOME. The loan desk needs /holds on RECORDS at 10.83.4.12. The /staff page belongs to supervisors. DAYS at 192.0.2.15 serves /hours to everyone. EDGE already restricts RECORDS to the portal. Leave the gateway, pages and network addresses in place.',
    '',
    '1. Inspect PORTAL and HOME with `vpn status`. On HOME trust the name `remote.library` issued by `branch-ca`. Set the route to RECORDS to tunnel and the route to DAYS to direct.',
    '2. On PORTAL publish /holds with allow and /staff with deny. The training identity mei uses demo7. Keep it active. On HOME use `vpn connect 192.0.2.10 mei demo7`. Run to idle after each request. Check both paths with `vpn get 10.83.4.12 /holds` and `vpn get 10.83.4.12 /staff`. Expect 200 and 403.',
    '3. Disconnect and connect as temp with demo8. On PORTAL revoke that account while it is signed in. On HOME verify the old session ended and a new login is refused.',
    '4. Without signing in again, use `vpn get 192.0.2.15 /hours`. Check that the reply says Direct. Try the private page again. HOME must keep it offline until Mei reconnects.',
    '',
    'Use disposable training values only. TLS is simulated. The input journal and packet inspector may show the exercise codes. Grading runs fresh requests in separate copies and leaves your session in place.',
  ].join('\n'),
  build:()=>topology(seed,[
    device('home',PC,'HOME',95,245,client),device('sw',SWITCH,'PUBLIC',320,245,'hostname PUBLIC\n'),
    device('portal',SERVER,'PORTAL',320,72,portal),
    device('days',SERVER,'DAYS',320,427,pcConfig('DAYS',hours,MASK24,'192.0.2.1')+'\nip http server\nip http page /hours Saturday 9 to 1\n'),
    device('edge',ROUTER,'EDGE',555,245,edge),
    device('records',SERVER,'RECORDS',785,245,pcConfig('RECORDS',books,MASK24,'10.83.4.1')+
      '\nip http server\nip http page /holds Four holds ready\nip http page /staff Supervisor schedule\n'),
  ],[
    link('home_net','home',nic,'sw','FastEthernet0/1'),link('portal_net','portal',nic,'sw','FastEthernet0/2'),
    link('days_net','days',nic,'sw','FastEthernet0/3'),link('public_net','sw','FastEthernet0/4','edge','GigabitEthernet0/0'),
    link('private_net','edge','GigabitEthernet0/1','records',nic),
  ],['Remote access'],'Web VPN on the public side. Private records behind EDGE.',{profile:'P3'}),
  tasks:[
    {id:'trust',title:'Verify the library portal',points:20,
      description:'Match the trusted portal name and issuer with the valid certificate.',
      assertions:[{kind:'process',device:'HOME',process:'http-client',path:'vpn.trust.name',equals:'remote.library'},
        {kind:'process',device:'HOME',process:'http-client',path:'vpn.trust.issuer',equals:'branch-ca'},
        {kind:'process',device:'PORTAL',process:'http-server',path:'portal.identity.status',equals:'valid'},
        {kind:'process',device:'PORTAL',process:'http-server',path:'portal.listening',equals:true}],
      feedbackOnFail:'Read the name and issuer in the shift instructions. Verify that PORTAL is running.'},
    {id:'access',title:'Deliver the private queue',points:25,
      description:'Allow Mei to read all four holds through the simulated TLS portal.',assertions:[check('private')],
      feedbackOnFail:'Check the route on HOME and the exact /holds rule on PORTAL.'},
    {id:'policy',title:'Protect the supervisor schedule',points:20,
      description:'Refuse /staff inside an authenticated session without contacting the private service.',assertions:[check('denied')],
      feedbackOnFail:'A disconnected client cannot prove a page restriction. Require a 403 from the signed-in portal.'},
    {id:'revocation',title:'End the temporary assignment',points:20,
      description:'Mark temp revoked, keep Mei active and prove that revocation ends an existing session.',assertions:[check('revoked')],
      feedbackOnFail:'Revoke temp with the original code. The grader also checks a live revocation on its own copy.'},
    {id:'split',title:'Keep the public calendar direct',points:15,
      description:'Open /hours locally while disconnected. Keep the private route closed without a session.',assertions:[check('direct')],
      feedbackOnFail:'Give DAYS a direct route and RECORDS a tunnel route. Confirm the public page still opens while offline.'},
  ],
  solution:{
    HOME:['vpn trust remote.library branch-ca','vpn route '+books+' tunnel','vpn route '+hours+' direct'],
    PORTAL:['vpn publish '+books+' /holds allow','vpn publish '+books+' /staff deny','vpn user temp demo8 revoked'],
  },
};
