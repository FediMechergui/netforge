import {createRequire} from 'node:module';
import {mkdir,writeFile,readFile} from 'node:fs/promises';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import {preview} from 'vite';

const require=createRequire(import.meta.url),{chromium}=require(process.env.NETFORGE_PLAYWRIGHT_MODULE??'playwright');
const workspace=resolve(dirname(fileURLToPath(import.meta.url)),'../../../..'),output=resolve(process.env.NETFORGE_QA_DIRECTORY??join(workspace,'.netforge/qa/security-fragments'));
await mkdir(output,{recursive:true});
const config=sections=>sections.map(lines=>lines.join('\n')).join('\n!\n')+'\nend\n';
const topology={schema:'netforge.topology/1.4',seed:4747,profile:'P3',devices:[
  {id:'source',name:'SOURCE',type:'dcswitch.nfn9k-48',position:{logical:[0,0]},config:config([['hostname SOURCE'],['ip routing'],['ip fragmentation'],['interface Ethernet1/1',' no switchport',' ip address 10.1.0.1 255.255.255.0',' no shutdown'],['ip route 10.2.0.0 255.255.255.0 10.1.0.2']])},
  {id:'edge',name:'EDGE',type:'dcswitch.nfn9k-48',position:{logical:[250,0]},config:config([['hostname EDGE'],['ip routing'],['ip fragmentation'],['interface Ethernet1/1',' no switchport',' ip address 10.1.0.2 255.255.255.0',' no shutdown'],['interface Ethernet1/2',' no switchport',' ip address 10.2.0.1 255.255.255.0',' ip mtu 620',' no shutdown']])},
  {id:'target',name:'TARGET',type:'router.nf2911',position:{logical:[500,0]},config:config([['hostname TARGET'],['ip fragmentation'],['interface GigabitEthernet0/0',' ip address 10.2.0.2 255.255.255.0',' no shutdown'],['ip route 10.1.0.0 255.255.255.0 10.2.0.1']])},
],links:[{id:'ingress',a:{device:'source',port:'Ethernet1/1'},b:{device:'edge',port:'Ethernet1/1'},media:'auto'},{id:'egress',a:{device:'edge',port:'Ethernet1/2'},b:{device:'target',port:'GigabitEthernet0/0'},media:'auto'}]};
let browser,server,page;const errors=[];
try{
  server=await preview({root:join(workspace,'apps/web'),configFile:false,logLevel:'warn',preview:{host:'127.0.0.1',port:4183,strictPort:true}});
  browser=await chromium.launch({channel:process.env.NETFORGE_BROWSER_CHANNEL??(process.platform==='win32'?'msedge':undefined),headless:true,args:['--enable-unsafe-swiftshader']});
  page=await browser.newPage({viewport:{width:1440,height:1000}});page.setDefaultTimeout(25000);page.on('pageerror',error=>errors.push(String(error)));
  await page.addInitScript(()=>Object.defineProperty(window,'showSaveFilePicker',{value:undefined,configurable:true}));
  await page.goto('http://127.0.0.1:4183');await page.getByRole('main').getByRole('button',{name:'Open the sandbox',exact:true}).click();
  await page.locator('input[type=file][accept*=".netforge"]').setInputFiles({name:'fragments.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(topology))});await page.getByText('Opened fragments.json: 3 devices, 2 links.',{exact:true}).waitFor();
  async function settle(){const button=page.getByRole('group',{name:'Playback',exact:true}).getByRole('button',{name:'Run to idle',exact:true});if(await button.isEnabled())await button.click();}
  async function terminal(id,name){const row=page.locator(`[role=treeitem][data-key="d:${id}"]`);await row.focus();await row.press('Enter');await page.getByTitle('Open a console session',{exact:true}).click();return page.getByRole('tabpanel',{name:`Console on ${name}`,exact:true});}
  async function waitText(panel,text){for(let i=0;i<100;i++){if((await panel.innerText()).includes(text))return;await page.waitForTimeout(100);}throw new Error(`Terminal did not show ${text}: ${await panel.innerText()}`);}
  async function command(panel,line){await panel.locator('.xterm-helper-textarea').focus();await page.keyboard.type(line);await page.keyboard.press('Enter');}
  await settle();let panel=await terminal('source','SOURCE');await command(panel,'ping 10.2.0.2 size 3200 repeat 2');await waitText(panel,'Sending 2 echo requests');await settle();await waitText(panel,'Sent 2, received 2');await panel.screenshot({path:join(output,'fragmented-echo.png')});
  panel=await terminal('target','TARGET');await command(panel,'show ip reassembly');await waitText(panel,'Completed: 2');await waitText(panel,'buffered bytes: 0');
  for(const line of ['enable','configure terminal','ip fragmentation overlap last','ipv6 reassembly','end']){await command(panel,line);await page.waitForTimeout(100);}
  await command(panel,'show ip reassembly');await waitText(panel,'Overlap policy: last');await command(panel,'show ipv6 reassembly');await waitText(panel,'IPv6 destination reassembly (simulator)');await panel.screenshot({path:join(output,'reassembly-state.png')});
  await page.getByRole('button',{name:'File',exact:true}).click();const savedEvent=page.waitForEvent('download');await page.getByRole('menuitem',{name:'Save as JSON',exact:true}).click();const download=await savedEvent,saved=join(output,'configured.json');await download.saveAs(saved);const exported=JSON.parse(await readFile(saved,'utf8')),target=exported.devices.find(d=>d.id==='target');assert.match(target.runningConfig??target.config,/ip fragmentation overlap last/);assert.match(target.runningConfig??target.config,/ipv6 reassembly/);
  assert.deepEqual(errors,[]);await writeFile(join(output,'result.json'),JSON.stringify({status:'passed',checks:['JSON import','real console fragmented echo','live destination counters','overlap control','IPv6 enable and state','saved configuration'],errors},null,2));console.log('Fragmentation browser checks passed.');
}catch(error){await writeFile(join(output,'failure.json'),JSON.stringify({message:String(error),errors},null,2));await page?.screenshot({path:join(output,'failure.png'),fullPage:true}).catch(()=>{});throw error;}
finally{await browser?.close();await server?.httpServer.close();}
