import {createRequire} from 'node:module';
import {mkdir,writeFile,readFile} from 'node:fs/promises';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import {preview} from 'vite';

const require=createRequire(import.meta.url),{chromium}=require(process.env.NETFORGE_PLAYWRIGHT_MODULE??'playwright');
const workspace=resolve(dirname(fileURLToPath(import.meta.url)),'../../../..'),output=resolve(process.env.NETFORGE_QA_DIRECTORY??join(workspace,'.netforge/qa/security-ipv6'));
await mkdir(output,{recursive:true});
const config=sections=>sections.map(lines=>lines.join('\n')).join('\n!\n')+'\nend\n';
const topology={schema:'netforge.topology/1.4',seed:6868,profile:'P3',devices:[
  {id:'client',name:'CLIENT',type:'pc.nfpc',position:{logical:[0,0]},config:config([['hostname CLIENT'],['interface GigabitEthernet0',' ipv6 address autoconfig']])},
  {id:'switch',name:'SW',type:'switch.nfc2960',position:{logical:[250,0]},config:config([['hostname SW'],['ipv6 nd inspection policy CLIENTS',' tracking enable',' limit address-count 4'],['ipv6 dhcp guard policy SERVER',' device-role server'],['interface FastEthernet0/1',' switchport mode access',' spanning-tree portfast',' ipv6 nd raguard',' ipv6 dhcp guard',' ipv6 nd inspection attach-policy CLIENTS'],['interface GigabitEthernet0/1',' switchport mode access',' spanning-tree portfast',' ipv6 nd raguard',' ipv6 dhcp guard attach-policy SERVER']])},
  {id:'router',name:'GATEWAY',type:'router.nf2911',position:{logical:[500,0]},config:config([['hostname GATEWAY','ipv6 unicast-routing'],['ipv6 dhcp pool LAN',' address prefix 2001:db8:6::/64 lifetime 86400 3600',' dns-server 2001:db8:6::53'],['interface GigabitEthernet0/0',' ipv6 address 2001:db8:6::1/64',' ipv6 dhcp server LAN',' ipv6 nd managed-config-flag',' no shutdown']])},
],links:[{id:'client-link',a:{device:'client',port:'GigabitEthernet0'},b:{device:'switch',port:'FastEthernet0/1'},media:'auto'},{id:'router-link',a:{device:'switch',port:'GigabitEthernet0/1'},b:{device:'router',port:'GigabitEthernet0/0'},media:'auto'}]};
let browser,server,page;const errors=[];
try{
  server=await preview({root:join(workspace,'apps/web'),configFile:false,logLevel:'warn',preview:{host:'127.0.0.1',port:4184,strictPort:true}});
  browser=await chromium.launch({channel:process.env.NETFORGE_BROWSER_CHANNEL??(process.platform==='win32'?'msedge':undefined),headless:true,args:['--enable-unsafe-swiftshader']});
  page=await browser.newPage({viewport:{width:1440,height:1000}});page.setDefaultTimeout(25000);page.on('pageerror',error=>errors.push(String(error)));
  await page.addInitScript(()=>Object.defineProperty(window,'showSaveFilePicker',{value:undefined,configurable:true}));
  await page.goto('http://127.0.0.1:4184');await page.getByRole('main').getByRole('button',{name:'Open the sandbox',exact:true}).click();
  await page.locator('input[type=file][accept*=".netforge"]').setInputFiles({name:'ipv6-security.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(topology))});await page.getByText('Opened ipv6-security.json: 3 devices, 2 links.',{exact:true}).waitFor();
  async function settle(){const button=page.getByRole('group',{name:'Playback',exact:true}).getByRole('button',{name:'Run to idle',exact:true});if(await button.isEnabled())await button.click();await page.waitForTimeout(150);}
  async function terminal(id,name){const row=page.locator(`[role=treeitem][data-key="d:${id}"]`);await row.focus();await row.press('Enter');await page.getByTitle('Open a console session',{exact:true}).click();return page.getByRole('tabpanel',{name:`Console on ${name}`,exact:true});}
  async function waitText(panel,text){for(let i=0;i<100;i++){const actual=await panel.innerText();if(typeof text==='string'?actual.includes(text):text.test(actual))return;await page.waitForTimeout(100);}throw new Error(`Terminal did not show ${text}: ${await panel.innerText()}`);}
  async function command(panel,line){await panel.locator('.xterm-helper-textarea').focus();await page.keyboard.type(line);await page.keyboard.press('Enter');await page.waitForTimeout(100);}
  await settle();
  for(let i=0;i<8;i++){await page.getByRole('group',{name:'Playback',exact:true}).getByRole('button',{name:'Step one event',exact:true}).click();await settle();}
  let panel=await terminal('switch','SW');await command(panel,'show ipv6 nd raguard');await waitText(panel,/GigabitEthernet0\/1: default; inspected \d+, dropped [1-9]\d*/);await panel.screenshot({path:join(output,'router-guard-diagnosis.png')});
  for(const line of ['enable','configure terminal','ipv6 nd raguard policy ROUTER','device-role router','exit','interface GigabitEthernet0/1','ipv6 nd raguard attach-policy ROUTER','end'])await command(panel,line);
  await command(panel,'show ipv6 nd raguard');await waitText(panel,'GigabitEthernet0/1: ROUTER');
  panel=await terminal('client','CLIENT');await command(panel,'no ipv6 autoconfig');await command(panel,'ipv6 autoconfig');await settle();await command(panel,'ipv6config');await waitText(panel,'2001:db8:6:');
  await command(panel,'ping 2001:db8:6::1');await waitText(panel,'Sending');await settle();await waitText(panel,'Sent 5, received 5');await panel.screenshot({path:join(output,'guarded-client-connectivity.png')});
  panel=await terminal('switch','SW');await command(panel,'show ipv6 nd inspection');await waitText(panel,'first-claim ND tracking');await waitText(panel,/FastEthernet0\/1: CLIENTS; inspected \d+, dropped 0, learned [1-9]\d*/);
  await command(panel,'show ipv6 neighbor binding');await waitText(panel,'VLAN 1');await command(panel,'show ipv6 dhcp guard');await waitText(panel,'GigabitEthernet0/1: SERVER');await panel.screenshot({path:join(output,'guard-policies-bindings.png')});
  await page.getByRole('button',{name:'File',exact:true}).click();const savedEvent=page.waitForEvent('download');await page.getByRole('menuitem',{name:'Save as JSON',exact:true}).click();const download=await savedEvent,saved=join(output,'configured.json');await download.saveAs(saved);
  const exported=JSON.parse(await readFile(saved,'utf8')),sw=exported.devices.find(device=>device.id==='switch'),text=sw.runningConfig??sw.config;
  for(const line of ['ipv6 nd raguard policy ROUTER','ipv6 nd raguard attach-policy ROUTER','ipv6 nd inspection attach-policy CLIENTS','ipv6 dhcp guard attach-policy SERVER'])assert.ok(text.includes(line),line);
  assert.deepEqual(errors,[]);await writeFile(join(output,'result.json'),JSON.stringify({status:'passed',checks:['JSON import','diagnose blocked router advertisements','configure authorized router policy','DHCPv6 and SLAAC over guarded switch','IPv6 ping','ND learning and counters','guard policies and bindings','JSON configuration persistence'],errors},null,2));console.log('IPv6 security browser checks passed.');
}catch(error){await writeFile(join(output,'failure.json'),JSON.stringify({message:String(error),errors},null,2));await page?.screenshot({path:join(output,'failure.png'),fullPage:true}).catch(()=>{});throw error;}
finally{await browser?.close();await server?.httpServer.close();}
