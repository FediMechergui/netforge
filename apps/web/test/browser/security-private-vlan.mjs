import {createRequire} from 'node:module';
import {mkdir,writeFile,readFile} from 'node:fs/promises';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import {preview} from 'vite';

const require=createRequire(import.meta.url),{chromium}=require(process.env.NETFORGE_PLAYWRIGHT_MODULE??'playwright');
const workspace=resolve(dirname(fileURLToPath(import.meta.url)),'../../../..'),output=resolve(process.env.NETFORGE_QA_DIRECTORY??join(workspace,'.netforge/qa/security-private-vlan'));
await mkdir(output,{recursive:true});
const config=sections=>sections.map(lines=>lines.join('\n')).join('\n!\n')+'\nend\n';
const hosts=[['a','ISOLATED-A',1,101],['b','ISOLATED-B',2,101],['c','TEAM-A',3,102],['d','TEAM-B',4,102],['gateway','SERVICE',254,0]];
const topology={schema:'netforge.topology/1.4',seed:7272,profile:'P3',devices:[
  {id:'switch',name:'SW',type:'switch.nfc2960',position:{logical:[300,0]},config:config([
    ['hostname SW'],['vlan 101',' private-vlan isolated'],['vlan 102',' private-vlan community'],['vlan 100',' private-vlan primary',' private-vlan association 101,102'],
    ...hosts.map(([id,name,address,secondary],index)=>[`interface FastEthernet0/${index+1}`,` switchport mode private-vlan ${secondary?'host':'promiscuous'}`,secondary?` switchport private-vlan host-association 100 ${secondary}`:' switchport private-vlan mapping 100 101,102',' spanning-tree portfast'])])},
  ...hosts.map(([id,name,address],index)=>({id,name,type:'pc.nfpc',position:{logical:[index*145,220]},config:config([[`hostname ${name}`],['interface GigabitEthernet0',` ip address 10.50.0.${address} 255.255.255.0`]])})),
],links:hosts.map(([id],index)=>({id:`link-${id}`,a:{device:id,port:'GigabitEthernet0'},b:{device:'switch',port:`FastEthernet0/${index+1}`},media:'auto'}))};
let browser,server,page;const errors=[];
try{
  server=await preview({root:join(workspace,'apps/web'),configFile:false,logLevel:'warn',preview:{host:'127.0.0.1',port:4185,strictPort:true}});
  browser=await chromium.launch({channel:process.env.NETFORGE_BROWSER_CHANNEL??(process.platform==='win32'?'msedge':undefined),headless:true,args:['--enable-unsafe-swiftshader']});
  page=await browser.newPage({viewport:{width:1440,height:1000}});page.setDefaultTimeout(25000);page.on('pageerror',error=>errors.push(String(error)));
  await page.addInitScript(()=>Object.defineProperty(window,'showSaveFilePicker',{value:undefined,configurable:true}));
  await page.goto('http://127.0.0.1:4185');await page.getByRole('main').getByRole('button',{name:'Open the sandbox',exact:true}).click();
  await page.locator('input[type=file][accept*=".netforge"]').setInputFiles({name:'private-vlan.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(topology))});await page.getByText('Opened private-vlan.json: 6 devices, 5 links.',{exact:true}).waitFor();
  async function settle(){const button=page.getByRole('group',{name:'Playback',exact:true}).getByRole('button',{name:'Run to idle',exact:true});if(await button.isEnabled())await button.click();await page.waitForTimeout(150);}
  async function terminal(id,name){const row=page.locator(`[role=treeitem][data-key="d:${id}"]`);await row.focus();await row.press('Enter');await page.getByTitle('Open a console session',{exact:true}).click();return page.getByRole('tabpanel',{name:`Console on ${name}`,exact:true});}
  async function waitText(panel,text){for(let i=0;i<100;i++){const actual=await panel.innerText();if(typeof text==='string'?actual.includes(text):text.test(actual))return;await page.waitForTimeout(100);}throw new Error(`Terminal did not show ${text}: ${await panel.innerText()}`);}
  async function command(panel,line){await panel.locator('.xterm-helper-textarea').focus();await page.keyboard.type(line);await page.keyboard.press('Enter');await page.waitForTimeout(100);}
  await settle();
  const resize=await page.getByRole('separator',{name:'Resize the bottom dock',exact:true}).boundingBox();assert.ok(resize);await page.mouse.move(resize.x+resize.width/2,resize.y+resize.height/2);await page.mouse.down();await page.mouse.move(resize.x+resize.width/2,resize.y-230,{steps:8});await page.mouse.up();
  let panel=await terminal('switch','SW');await command(panel,'show vlan private-vlan');await waitText(panel,'isolated');await command(panel,'show interfaces private-vlan mapping');await waitText(panel,'active mapping');await panel.screenshot({path:join(output,'private-vlan-mappings.png')});
  async function ping(panel,address,received){await command(panel,`ping ${address}`);await settle();for(let i=0;i<100;i++){const text=await panel.innerText(),last=text.match(/Sent 5, received \d+, lost \d+/g)?.at(-1);if(last===`Sent 5, received ${received}, lost ${5-received}`)return;await page.waitForTimeout(100);}throw new Error(`Unexpected ping outcome: ${await panel.innerText()}`);}
  panel=await terminal('a','ISOLATED-A');await ping(panel,'10.50.0.254',5);await ping(panel,'10.50.0.2',0);await panel.screenshot({path:join(output,'gateway-access-lateral-isolation.png')});
  panel=await terminal('c','TEAM-A');await ping(panel,'10.50.0.4',5);
  panel=await terminal('switch','SW');for(const line of ['enable','configure terminal','interface FastEthernet0/2','switchport private-vlan host-association 100 102','end','show interfaces FastEthernet0/2 switchport'])await command(panel,line);await waitText(panel,'primary 100, secondary 102');
  panel=await terminal('c','TEAM-A');await ping(panel,'10.50.0.2',5);await panel.screenshot({path:join(output,'community-change-connectivity.png')});
  panel=await terminal('a','ISOLATED-A');await ping(panel,'10.50.0.2',0);
  const restoreDock=await page.getByRole('separator',{name:'Resize the bottom dock',exact:true}).boundingBox();assert.ok(restoreDock);await page.mouse.move(restoreDock.x+restoreDock.width/2,restoreDock.y+restoreDock.height/2);await page.mouse.down();await page.mouse.move(restoreDock.x+restoreDock.width/2,restoreDock.y+230,{steps:8});await page.mouse.up();
  const swRow=page.locator('[role=treeitem][data-key="d:switch"]');await swRow.focus();await swRow.press('+');const portRow=page.locator('[role=treeitem][data-key="p:switch/FastEthernet0/1"]');await portRow.focus();await portRow.press('Enter');const switching=page.locator('section[aria-label="Switching"]');await switching.waitFor();await waitText(switching,'Private VLAN · host');assert.ok((await switching.innerText()).includes('secondary 101'));await switching.screenshot({path:join(output,'private-port-inspector.png')});
  await page.getByRole('button',{name:'File',exact:true}).click();const savedEvent=page.waitForEvent('download');await page.getByRole('menuitem',{name:'Save as JSON',exact:true}).click();const download=await savedEvent,saved=join(output,'configured.json');await download.saveAs(saved);
  const exported=JSON.parse(await readFile(saved,'utf8')),sw=exported.devices.find(device=>device.id==='switch'),text=sw.runningConfig??sw.config;
  for(const line of ['private-vlan primary','private-vlan isolated','private-vlan community','switchport private-vlan host-association 100 102','switchport private-vlan mapping 100 101,102'])assert.ok(text.includes(line),line);
  assert.deepEqual(errors,[]);await writeFile(join(output,'result.json'),JSON.stringify({status:'passed',checks:['JSON import','private VLAN role and mapping inspection','shared service access','isolated peer refusal','community peer access','live host association change','continued lateral isolation','port inspector','JSON configuration persistence'],errors},null,2));console.log('Private VLAN browser checks passed.');
}catch(error){await writeFile(join(output,'failure.json'),JSON.stringify({message:String(error),errors},null,2));await page?.screenshot({path:join(output,'failure.png'),fullPage:true}).catch(()=>{});throw error;}
finally{await browser?.close();await server?.httpServer.close();}
