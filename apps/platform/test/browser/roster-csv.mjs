import {createRequire} from 'node:module';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {preview as servePreview} from 'vite';
import {platformFixture} from '../platform-fixture.ts';
import {parseCsv,csvImportedCell} from '../../src/csv.ts';

const require=createRequire(import.meta.url),{chromium}=require(process.env.NETFORGE_PLAYWRIGHT_MODULE??'playwright');
const workspace=resolve(dirname(fileURLToPath(import.meta.url)),'../../../..'),output=resolve(process.env.NETFORGE_QA_DIRECTORY??join(workspace,'.netforge/qa/csv'));
await mkdir(output,{recursive:true});const f=await platformFixture(),origin='http://127.0.0.1:4175',student='20000000-0000-4000-8000-000000000003',other='20000000-0000-4000-8000-000000000004';
let browser,web,page;const errors=[];
try{
  const teacher=await f.login('instructor'),key=()=>({'Idempotency-Key':randomUUID()});
  const classroom=(await f.request('POST',f.base+'/classes',teacher,{name:'CSV browser class'},key())).body;
  assert.equal((await f.request('POST',f.base+`/classes/${classroom.id}/roster`,teacher,{userId:other},key())).status,201);
  const inert='<img src=x onerror="window.csvInjected=true">';await f.owner.query('UPDATE users SET display_name=$2 WHERE id=$1',[student,inert]);
  const apiOrigin=f.config.publicOrigin;f.config.publicOrigin=origin;
  web=await servePreview({root:join(workspace,'apps/web'),configFile:false,logLevel:'warn',preview:{host:'127.0.0.1',port:4175,strictPort:true,proxy:{'/api':{target:apiOrigin,changeOrigin:false}}}});
  browser=await chromium.launch({channel:process.env.NETFORGE_BROWSER_CHANNEL??(process.platform==='win32'?'msedge':undefined),headless:true,args:['--enable-unsafe-swiftshader']});
  page=await browser.newPage({viewport:{width:1440,height:1000}});page.setDefaultTimeout(30000);page.on('pageerror',error=>errors.push(String(error)));page.on('console',event=>{if(event.type()==='error'&&!event.text().includes('Failed to load resource'))errors.push(event.text());});
  await page.goto(origin+'/classroom');await page.getByRole('button',{name:/^Example instructor/}).click();await page.getByRole('button',{name:classroom.name,exact:true}).click();
  await page.getByText('Import or export a CSV roster',{exact:true}).click();
  const csv='user_id,external_id,role,display_name\r\n'+student+',campus-42,student,Reference only\r\n';
  await page.getByLabel('Choose roster CSV',{exact:true}).setInputFiles({name:'roster.csv',mimeType:'text/csv',buffer:Buffer.from(csv)});
  await page.getByRole('button',{name:'Preview CSV roster',exact:true}).click();await page.getByRole('heading',{name:'Review roster changes',exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>window.csvInjected),undefined);assert.equal((await f.owner.query('SELECT count(*) FROM enrollments WHERE class_id=$1',[classroom.id])).rows[0].count,'2');
  await page.getByRole('checkbox',{name:/^Remove absent class members/}).focus();await page.keyboard.press('Space');
  assert.equal(await page.getByRole('checkbox',{name:/^Remove absent class members/}).isChecked(),true);
  await page.getByRole('button',{name:'Apply reviewed CSV roster',exact:true}).click();await page.getByText('CSV roster applied: 1 memberships added or updated, 1 removed.',{exact:true}).waitFor();
  const pendingDownload=page.waitForEvent('download');await page.getByRole('button',{name:'Download active roster CSV',exact:true}).click();const download=await pendingDownload;await download.saveAs(join(output,'class-roster.csv'));
  const exported=await readFile(join(output,'class-roster.csv'),'utf8'),row=parseCsv(exported).find(row=>row[0]===student);assert.equal(csvImportedCell(row[1]),'campus-42');assert.equal(row[3],inert);
  await page.getByLabel('Roster CSV',{exact:true}).fill(exported);await page.getByRole('button',{name:'Preview CSV roster',exact:true}).click();await page.getByRole('heading',{name:'Review roster changes',exact:true}).waitFor();
  await page.getByRole('button',{name:'Apply reviewed CSV roster',exact:true}).click();await page.getByText('CSV roster applied: 0 memberships added or updated, 0 removed.',{exact:true}).waitFor();
  await page.getByRole('button',{name:'Preview CSV roster',exact:true}).click();await page.getByRole('heading',{name:'Review roster changes',exact:true}).waitFor();
  await f.owner.query('UPDATE classes SET revision=revision+1 WHERE id=$1',[classroom.id]);
  await page.getByRole('button',{name:'Apply reviewed CSV roster',exact:true}).click();await page.getByRole('alert').filter({hasText:'Review a fresh preview.'}).waitFor();
  await page.getByLabel('Roster CSV',{exact:true}).fill('user_id,external_id,role,display_name\n'+randomUUID()+',unknown,student,Unknown account');
  await page.getByRole('button',{name:'Preview CSV roster',exact:true}).click();await page.getByRole('alert').filter({hasText:'Resolve the blocked rows'}).waitFor();assert.equal(await page.getByRole('button',{name:'Apply reviewed CSV roster',exact:true}).isDisabled(),true);
  await page.screenshot({path:join(output,'roster-desktop.png'),fullPage:true});await page.setViewportSize({width:390,height:844});await page.getByRole('heading',{name:'Review roster changes',exact:true}).scrollIntoViewIfNeeded();
  const width=await page.evaluate(()=>{const shell=document.querySelector('.school-shell');return {document:document.documentElement.scrollWidth,viewport:innerWidth,shell: shell.scrollWidth,client:shell.clientWidth,overflow:[...document.querySelectorAll('.school-shell *')].filter(e=>e.getBoundingClientRect().right>innerWidth&&!e.closest('.school-table-scroll')).map(e=>({tag:e.tagName,class:e.className,width:e.getBoundingClientRect().width,text:e.textContent.slice(0,100)})).slice(0,30)};});await writeFile(join(output,'mobile-width.json'),JSON.stringify(width,null,2));assert.equal(width.shell<=width.client&&width.document<=width.viewport,true);
  await page.screenshot({path:join(output,'roster-mobile.png'),fullPage:true});assert.deepEqual(errors,[]);
  await writeFile(join(output,'results.json'),JSON.stringify({outcome:'passed',errors,checks:['UTF-8 file import','Preview without enrollment mutation','Inert names','Keyboard-controlled removal','Reviewed apply','CSV export and round trip','Stale preview refusal','Blocked unknown accounts','Mobile width']},null,2));
  console.log('CSV roster upload, reconciliation, export and browser controls passed.');
}catch(error){console.error(error);process.exitCode=1;if(page){await page.screenshot({path:join(output,'failure.png'),fullPage:true}).catch(()=>{});await writeFile(join(output,'failure.html'),await page.content()).catch(()=>{});}}
finally{await browser?.close();if(web)await new Promise(done=>web.httpServer.close(()=>done()));await f.close();}
