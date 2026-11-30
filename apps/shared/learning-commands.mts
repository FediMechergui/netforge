import type {CliResult,ConfigureResult,CliSessionView} from '../../packages/engine/src/contracts/cli.ts';

// Shared by the school server and browser. Only fixed grammar words enter analytics.
const families=[
  'show ip route','show ip interface','show ipv6 route','show ipv6 interface','show ip ospf','show ip eigrp','show ip bgp','show running-config','show startup-config',
  'show interfaces','show vlan','show spanning-tree','show etherchannel','show access-lists','show arp','show mac','show cdp','show lldp','show version','show boot','show snmp','show logging','show ntp','show clock','show controllers',
  'ip access-list','ipv6 access-list','ip dhcp pool','ip dhcp excluded-address','ip dhcp snooping','ip arp inspection','ip nat inside','ip nat outside','ip nat pool','ip route','ipv6 route','ip address','ipv6 address','ip helper-address','ip ospf','ipv6 ospf','ipv6 router ospf','router ospf','router eigrp','router rip','router bgp',
  'switchport port-security','switchport trunk','switchport access','switchport mode','switchport voice','spanning-tree','channel-group','channel-protocol','vlan','interface','duplex','speed','bandwidth','mtu','shutdown',
  'enable secret','enable password','username','password','secret','service password-encryption','banner','description','hostname','line','login','transport input','access-class','access-list','permit','deny','remark','default-router','dns-server','domain-name','network','passive-interface','default-information','redistribute','area','router-id','neighbor','ip domain-name','ip ssh',
  'crypto key','crypto isakmp','crypto ipsec','crypto map','tunnel','standby','logging','ntp','snmp-server','monitor session','boot','configure terminal','copy','write','erase','reload','ping','traceroute','tracert','nslookup','ipconfig','arp','ssh','telnet','terminal','debug','undebug','clear','clock','show','enable','disable','exit','end','logout','help',
].sort((a,b)=>b.length-a.length);
const aliases:Record<string,string>={'conf t':'configure terminal','config t':'configure terminal',en:'enable',sh:'show',wr:'write'};
export const commandLabels=[...families,...families.map(f=>'no '+f),'interactive response','empty command','unrecognized command','no unrecognized command'];
export function commandFamily(line:string,pendingInput=false):string{
  if(pendingInput)return 'interactive response';
  const value=line.trim().toLowerCase().replace(/\s+/g,' ');
  if(!value)return 'empty command';
  const negated=value.startsWith('no '),command=negated?value.slice(3):value;
  const family=aliases[command]??families.find(f=>command===f||command.startsWith(f+' '))??'unrecognized command';
  return (negated?'no ':'')+family;
}
export type CommandError='syntax'|'incomplete'|'ambiguous'|'permission'|'execution';
export function commandError(error:{message?:string}|undefined):CommandError|null{
  if(!error)return null;const text=error.message??'';
  if(/incomplete/i.test(text))return 'incomplete';if(/ambiguous/i.test(text))return 'ambiguous';if(/unrecognized|invalid input|unknown command|syntax/i.test(text))return 'syntax';if(/privilege|permission|not allowed|denied|authentication/i.test(text))return 'permission';return 'execution';
}
export function commandObservations(method:string,args:unknown[],result:unknown,pendingInput=false){
  if(method==='cliExec')return [{label:commandFamily(String(args[1]??''),pendingInput),error:commandError((result as CliResult|undefined)?.error)}];
  if(method==='configure')return ((result as ConfigureResult|undefined)?.lines??[]).filter(line=>!line.skipped).map(line=>({label:commandFamily(line.line),error:commandError(line.error)}));
  return [];
}
export function pendingCliInput(sessions:readonly CliSessionView[],id:string):boolean{
  const visited=new Set<string>();let next:string|undefined=id;
  while(next&&!visited.has(next)){visited.add(next);const session=sessions.find(s=>s.id===next);if(session?.input)return true;next=session?.remote;}
  return false;
}
