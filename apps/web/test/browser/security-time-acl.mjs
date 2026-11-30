import {createRequire} from 'node:module';
import {mkdir,writeFile,readFile} from 'node:fs/promises';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import {preview} from 'vite';

const require=createRequire(import.meta.url),{chromium}=require(process.env.NETFORGE_PLAYWRIGHT_MODULE??'playwright');
const workspace=resolve(dirname(fileURLToPath(import.meta.url)),'../../../..'),output=resolve(process.env.NETFORGE_QA_DIRECTORY??join(workspace,'.netforge/qa/security-time-acl'));
await mkdir(output,{recursive:true});
const config=sections=>sections.map(lines=>lines.join('\n')).join('\n!\n')+'\nend\n';
const topology={schema:'netforge.topology/1.4',seed:8181,profile:'P3',devices:[
  {id:'router',name:'GATEWAY',type:'router.nf2911',position:{logical:[300,0]},config:config([
    ['hostname GATEWAY','ipv6 unicast-routing'],['time-range SCHOOL',' periodic weekdays 08:00 to 09:00'],
    ['ip access-list extended LESSON4',' permit ip any any time-range SCHOOL',' deny ip any any'],
    ['ipv6 access-list LESSON6',' permit ipv6 any any time-range SCHOOL',' deny ipv6 any any'],
    ['interface GigabitEthernet0/0',' ip address 10.60.0.1 255.255.255.0',' ipv6 address 2001:db8:60::1/64',' ip access-group LESSON4 in',' ipv6 traffic-filter LESSON6 in',' no shutdown'],
    ['interface GigabitEthernet0/1',' ip address 10.61.0.1 255.255.255.0',' ipv6 address 2001:db8:61::1/64',' no shutdown']])},
  ...[['client','CLIENT',60,0],['server','SERVICE',61,600]].map(([id,name,net,x])=>({id,name,type:'pc.nfpc',position:{logical:[x,180]},config:config([[`hostname ${name}`],['interface GigabitEthernet0',` ip address 10.${net}.0.10 255.255.255.0`,` ipv6 address 2001:db8:${net}::10/64`],[`ip default-gateway 10.${net}.0.1`],[`ipv6 route ::/0 2001:db8:${net}::1`]])})),
],links:[{id:'inside',a:{device:'client',port:'GigabitEthernet0'},b:{device:'router',port:'GigabitEthernet0/0'},media:'auto'},{id:'outside',a:{device:'server',port:'GigabitEthernet0'},b:{device:'router',port:'GigabitEthernet0/1'},media:'auto'}]};
let browser,server,page;const errors=[];
try{
  server=await preview({root:join(workspace,'apps/web'),configFile:false,logLevel:'warn',preview:{host:'127.0.0.1',port:4186,strictPort:true}});
  browser=await chromium.launch({channel:process.env.NETFORGE_BROWSER_CHANNEL??(process.platform==='win32'?'msedge':undefined),headless:true,args:['--enable-unsafe-swiftshader']});
  page=await browser.newPage({viewport:{width:1440,height:1000}});page.setDefaultTimeout(25000);page.on('pageerror',error=>errors.push(String(error)));
  await page.addInitScript(()=>Object.defineProperty(window,'showSaveFilePicker',{value:undefined,configurable:true}));
  await page.goto('http://127.0.0.1:4186');await page.getByRole('main').getByRole('button',{name:'Open the sandbox',exact:true}).click();
  await page.locator('input[type=file][accept*=".netforge"]').setInputFiles({name:'scheduled-access.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(topology))});await page.getByText('Opened scheduled-access.json: 3 devices, 2 links.',{exact:true}).waitFor();
  async function settle(){const button=page.getByRole('group',{name:'Playback',exact:true}).getByRole('button',{name:'Run to idle',exact:true});if(await button.isEnabled())await button.click();await page.waitForTimeout(150);}
  async function select(id){const row=page.locator(`[role=treeitem][data-key="d:${id}"]`);await row.focus();await row.press('Enter');}
  async function terminal(id,name){await select(id);await page.getByTitle('Open a console session',{exact:true}).click();return page.getByRole('tabpanel',{name:`Console on ${name}`,exact:true});}
  async function waitText(panel,text){for(let i=0;i<100;i++){const actual=await panel.innerText();if(typeof text==='string'?actual.includes(text):text.test(actual))return;await page.waitForTimeout(100);}throw new Error(`Missing ${text}: ${await panel.innerText()}`);}
  async function command(panel,line){await panel.locator('.xterm-helper-textarea').focus();await page.keyboard.type(line);await page.keyboard.press('Enter');await page.waitForTimeout(100);}
  async function ping(panel,address,received){await command(panel,`ping ${address}`);await settle();for(let i=0;i<100;i++){const last=(await panel.innerText()).match(/Sent 5, received \d+, lost \d+/g)?.at(-1);if(last===`Sent 5, received ${received}, lost ${5-received}`)return;await page.waitForTimeout(100);}throw new Error(`Unexpected ping: ${await panel.innerText()}`);}
  async function resize(label,dx,dy){const b=await page.getByRole('separator',{name:label,exact:true}).boundingBox();assert.ok(b);await page.mouse.move(b.x+b.width/2,b.y+b.height/2);await page.mouse.down();await page.mouse.move(b.x+b.width/2+dx,b.y+b.height/2+dy,{steps:8});await page.mouse.up();}
  await settle();await resize('Resize the bottom dock',0,-230);
  let panel=await terminal('router','GATEWAY');await command(panel,'enable');await command(panel,'clock set 08:30:00 6 Jan 2025');await settle();await command(panel,'show time-range');await waitText(panel,'SCHOOL: active');
  panel=await terminal('client','CLIENT');await ping(panel,'10.61.0.10',5);await ping(panel,'2001:db8:61::10',5);await panel.screenshot({path:join(output,'active-ipv4-ipv6.png')});
  await resize('Resize the bottom dock',0,230);await resize('Resize the inspector',-180,0);
  async function workbench(){await select('router');await page.getByRole('tablist',{name:'GATEWAY details',exact:true}).getByRole('tab',{name:'Tables',exact:true}).click();const work=page.getByRole('region',{name:'ACL workbench',exact:true});await work.waitFor();return work;}
  let work=await workbench();await work.getByText('Access schedules',{exact:true}).click();await work.getByRole('cell',{name:'Active',exact:true}).waitFor();await work.getByRole('table',{name:'Schedules at the displayed simulation time',exact:true}).screenshot({path:join(output,'active-schedule-inspector.png')});
  async function testPacket(action){await work.getByLabel('Access list',{exact:true}).selectOption('4:LESSON4');await work.getByLabel('Source address',{exact:true}).fill('10.60.0.10');await work.getByLabel('Destination address',{exact:true}).fill('10.61.0.10');await work.getByRole('button',{name:'Evaluate packet',exact:true}).click();await waitText(work.locator('.acl-decision'),action);}
  await testPacket('PERMIT');await work.locator('.acl-decision').screenshot({path:join(output,'active-packet-test.png')});
  panel=await terminal('router','GATEWAY');await command(panel,'clock set 09:00:00 6 Jan 2025');await settle();await command(panel,'show time-range SCHOOL');await waitText(panel,'SCHOOL: inactive');
  panel=await terminal('client','CLIENT');await ping(panel,'10.61.0.10',0);await ping(panel,'2001:db8:61::10',0);
  work=await workbench();if(!(await work.getByRole('table',{name:'Schedules at the displayed simulation time',exact:true}).isVisible()))await work.getByText('Access schedules',{exact:true}).click();await work.getByRole('cell',{name:'Inactive',exact:true}).waitFor();await testPacket('DENY');await waitText(work.locator('.acl-decision'),'time-range');await work.locator('.acl-decision').screenshot({path:join(output,'inactive-packet-test.png')});
  panel=await terminal('router','GATEWAY');for(const line of ['configure terminal','time-range SCHOOL','no periodic','periodic weekdays 09:00 to 10:00','end'])await command(panel,line);await settle();panel=await terminal('client','CLIENT');await ping(panel,'10.61.0.10',5);
  await page.getByRole('button',{name:'File',exact:true}).click();const savedEvent=page.waitForEvent('download');await page.getByRole('menuitem',{name:'Save as JSON',exact:true}).click();const download=await savedEvent,saved=join(output,'configured.json');await download.saveAs(saved);
  const exported=JSON.parse(await readFile(saved,'utf8')),router=exported.devices.find(device=>device.id==='router'),text=router.runningConfig??router.config;
  for(const line of ['time-range SCHOOL','periodic weekdays 09:00 to 10:00','permit ip any any time-range SCHOOL','permit ipv6 any any time-range SCHOOL'])assert.ok(text.includes(line),line);
  assert.deepEqual(errors,[]);await writeFile(join(output,'result.json'),JSON.stringify({status:'passed',checks:['JSON import','device clock control','scheduled IPv4 and IPv6 access','exact end-time refusal','current schedule inspector','packet tester parity','live schedule edit','JSON configuration persistence'],errors},null,2));console.log('Time-based ACL browser checks passed.');
}catch(error){await writeFile(join(output,'failure.json'),JSON.stringify({message:String(error),errors},null,2));await page?.screenshot({path:join(output,'failure.png'),fullPage:true}).catch(()=>{});throw error;}
finally{await browser?.close();await server?.httpServer.close();}
