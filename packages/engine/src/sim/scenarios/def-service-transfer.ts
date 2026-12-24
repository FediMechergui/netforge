import type { LabAssertion, ScenarioInfo } from '../../contracts/scenario.js';
import { MASK24, PC, ROUTER, SERVER, configText, device, link, section, topology } from './kit.js';
import { pcConfig } from './templates.js';

const seed = 44116;
const wan = 'GigabitEthernet0/0', lan = 'GigabitEthernet0/1', nic = 'GigabitEthernet0';
const branch = configText([
  ['hostname BRANCH'],
  section('interface ' + wan, ['pppoe service-name campus','pppoe-client dial-pool-number 1','no shutdown']),
  section('interface ' + lan, ['ip address 10.77.1.1 ' + MASK24,'no shutdown']),
  section('interface Dialer1', ['ppp pap sent-username library password practice7','no shutdown']),
  ['ip route 10.77.2.0 ' + MASK24 + ' Dialer1'],
]);
const provider = configText([
  ['hostname ACCESS','username library password practice7','ip local pool USERS 10.42.0.2 10.42.0.10'],
  section('interface ' + wan, ['pppoe service-name campus','pppoe-server bind Virtual-Access1','no shutdown']),
  section('interface ' + lan, ['ip address 10.77.2.1 ' + MASK24,'no shutdown']),
  section('interface Virtual-Access1', ['ip address 10.42.0.1 255.255.255.255','ppp authentication pap',
    'peer default ip address pool USERS','no shutdown']),
  ['ip route 10.77.1.0 ' + MASK24 + ' Virtual-Access1'],
]);
const manifest = ['East branch | interlibrary delivery register','Box, title group, destination, count',
  ...Array.from({length:80},(_,i) => [
    'E' + String(101+i),['Travel','History','Engineering','Languages'][i%4],
    ['North','River','Valley'][i%3],String(4 + i%8),
  ].join(', ')), 'End of register | 80 boxes'].join('\r\n');

function test(expect: 'download' | 'read-only', reconnect = false): LabAssertion {
  return {kind:'ftpTransfer',expect,from:'DESK',server:'FILES',user:'reader',password:'sample7',
    remote:'register.txt',local:expect === 'download' ? 'copy.txt' : 'receipt.txt',
    expectedText:manifest,via:{device:'BRANCH',dialer:'Dialer1',reconnect}};
}
const circuit: LabAssertion = {kind:'table', device:'BRANCH', table:'pppoe-sessions', exists:true,
  where:{iface:'Dialer1',port:wan,service:'campus',state:'up',mtu:1492,localAddress:'10.42.0.2',peerAddress:'10.42.0.1'}};

export const defServiceTransfer: ScenarioInfo = {
  name:'def-service-transfer',title:'Deliver the library register over broadband',
  category:'security-lab',labType:'guided',course:'Network defense',topic:'Access and file transfer',
  seed,version:1,difficulty:2,estimatedMinutes:35,
  description:'Bring a branch online, diagnose a stalled file transfer and prove that the reader cannot change the original.',
  tags:['PPPoE','IPCP','MTU','MSS','FTP','least privilege'], requires:[PC,ROUTER,SERVER],
  objectives:['Establish a subscriber circuit.','Fit a TCP segment inside the negotiated link.','Verify a read-only transfer after reconnection.'],
  instructions:[
    '## The sign-in fits. Does the register?',
    '',
    'DESK needs the 80-box delivery register on FILES at `10.77.2.20`. BRANCH already has a route through Dialer1 and a disposable subscriber login. ACCESS has a matching service and an IPv4 pool. Preserve both LANs and the provider settings. Use training accounts only. The packets and lab journal can contain your inputs.',
    '',
    '1. On BRANCH inspect `show running-config`. Match Dialer1 to the Ethernet client pool and request its address through IPCP. After Run to idle, confirm the peer address and MTU with `show pppoe session`.',
    '2. On FILES turn off TFTP. Enable FTP and grant `reader` the training password `sample7` with download access only.',
    '3. On DESK open Desktop → FTP client. List the server files and download `register.txt`. If the listing works but the download stalls, compare the dropped IP packet with the Dialer MTU. Subtract 20 bytes each for IPv4 and TCP. Apply that maximum segment size on Dialer1 and retry with a new connection.',
    '4. Verify the last line of the file, then try to upload `receipt.txt`. Look for reply 550. Run `clear pppoe session Dialer1` on BRANCH and confirm a new session number after Run to idle.',
    '',
    'Check my work repeats both transfers and the reset in isolated copies. Your files and current session stay in place.',
  ].join('\n'),
  build:() => {
    const desk = device('desk',PC,'DESK',120,230,pcConfig('DESK','10.77.1.11',MASK24,'10.77.1.1'));
    desk.files = [{path:'receipt.txt',content:'Delivery register received.'}];
    const files = device('files',SERVER,'FILES',810,230,pcConfig('FILES','10.77.2.20',MASK24,'10.77.2.1') + '\nservice tftp on\n');
    files.files = [{path:'register.txt',content:manifest}];
    return topology(seed,[desk,device('branch',ROUTER,'BRANCH',350,230,branch),device('access',ROUTER,'ACCESS',580,230,provider),files],
      [link('desk_lan','desk',nic,'branch',lan),link('broadband','branch',wan,'access',wan),link('files_lan','access',lan,'files',nic)],
      ['Access and file transfer'],'The provider authenticates the branch. FILES authenticates the reader.',{profile:'P3'});
  },
  tasks:[
    {id:'session',title:'Negotiate a subscriber address',points:25,
      description:'Establish the campus session on Dialer1 with PAP, IPCP and an MTU of 1492.',
      assertions:[circuit,{kind:'table',device:'ACCESS',table:'ppp',exists:true,
        where:{port:'Virtual-Access1',authLocal:'pap',authLocalState:'success',ipcp:'opened',peerAddress:'10.42.0.2'}},
        {kind:'config',device:'BRANCH',path:'interface.Dialer1.ip.address',contains:'negotiated'}],
      feedbackOnFail:'Match pool 1 on Dialer1, request a negotiated IP and inspect the session on ACCESS.'},
    {id:'service',title:'Require a named reader',points:20,
      description:'Stop anonymous TFTP access and start FTP with the assigned reader account.',
      assertions:[{kind:'process',device:'FILES',process:'tftp',path:'listening',equals:false},
        {kind:'process',device:'FILES',process:'ftp-server',path:'listening',equals:true},
        {kind:'process',device:'FILES',process:'ftp-server',path:'accounts.user=reader.user',equals:'reader'}],
      feedbackOnFail:'The two file services use the same drive. Disable TFTP and verify the FTP account on FILES.'},
    {id:'download',title:'Receive all 80 boxes',points:30,
      description:'Complete a new passive download across the campus session and compare every byte.',
      assertions:[test('download')],feedbackOnFail:'Sign-in and listing use short packets. Lower the advertised TCP segment size for a new transfer.'},
    {id:'restrict',title:'Keep the source read-only',points:15,
      description:'Allow sign-in and reject a write to the register without changing the server file.',
      assertions:[test('read-only')],feedbackOnFail:'A stopped server cannot demonstrate read-only access. The authenticated write must receive 550.'},
    {id:'recover',title:'Recover after disconnect',points:10,
      description:'A fresh session must carry the same complete download after a controlled reset.',
      assertions:[test('download',true)],feedbackOnFail:'Check the dialer binding, IPCP, the return route and the segment size on a new session.'},
  ],
  solution:{
    BRANCH:['interface Dialer1','dialer pool 1','ip address negotiated','ip tcp adjust-mss 1452','exit'],
    FILES:['service tftp off','ftp-user reader sample7 read','service ftp on'],
  },
};
