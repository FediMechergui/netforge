// Read-only release smoke for the loopback development school; disposable data tests live in analytics.mjs.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mkdir,writeFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {verifyPersonalExport} from '../../../../scripts/verify-personal-export.mjs';

const origin=process.env.NETFORGE_QA_ORIGIN??'http://localhost:8080',url=new URL(origin);
assert.ok(['localhost','127.0.0.1','[::1]'].includes(url.hostname),'This smoke check uses local development identities.');
const require=createRequire(import.meta.url),{chromium}=require(process.env.NETFORGE_PLAYWRIGHT_MODULE??'playwright');
const output=resolve('.netforge/qa/live'),errors=[];await mkdir(output,{recursive:true});
const browser=await chromium.launch({channel:process.env.NETFORGE_BROWSER_CHANNEL??(process.platform==='win32'?'msedge':undefined),headless:true,args:['--enable-unsafe-swiftshader']});
try{
  const page=await browser.newPage({viewport:{width:1440,height:1000}});page.setDefaultTimeout(40_000);page.on('pageerror',e=>errors.push(String(e)));
  await page.goto(origin+'/classroom');await page.getByRole('button',{name:/^School administrator/}).click();
  await page.getByRole('button',{name:'School settings',exact:true}).click();await page.getByRole('heading',{name:'Learning data and retention',exact:true}).waitFor();
  await page.getByLabel('Hold archived assessment records',{exact:true}).waitFor();await page.screenshot({path:join(output,'school-settings.png'),fullPage:true});
  const state=await page.evaluate(async()=>{
    const session=await(await fetch('/api/v1/session')).json(),school=session.memberships.find(s=>s.role==='administrator');
    const prefix='/api/v1/schools/'+school.id;
    const retention=await(await fetch(prefix+'/retention')).json(),api=await(await fetch('/api/v1/openapi.json')).json();
    const report=await(await fetch(prefix+'/analytics/graphql',{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':session.csrf},body:JSON.stringify({query:'{ learner(days:30) { reviewed pending window { days workspaceLimit } } }'})})).json();
    return {retention,report,openapi:api.openapi,exportRoute:!!api.paths?.['/api/v1/account/export'],ready:(await fetch('/health/ready')).status};
  });
  assert.equal(state.ready,200);assert.equal(state.openapi,'3.0.3');assert.equal(state.exportRoute,true);assert.equal(state.report.errors,undefined);assert.equal(state.report.data.learner.window.workspaceLimit,5000);
  await page.getByText('Account data and privacy',{exact:true}).click();await page.getByRole('heading',{name:'Your account data',exact:true}).waitFor();
  const pending=page.waitForEvent('download');await page.getByRole('link',{name:'Download my account data',exact:true}).click();const download=await pending;await download.saveAs(join(output,'personal-data.jsonl'));
  const exported=await verifyPersonalExport(join(output,'personal-data.jsonl'));assert.equal(exported.verified,true);
  await page.setViewportSize({width:390,height:844});await page.screenshot({path:join(output,'privacy-mobile.png'),fullPage:true});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
  assert.deepEqual(errors,[]);await writeFile(join(output,'result.json'),JSON.stringify({status:'passed',checkedAt:new Date().toISOString(),checks:['school settings','retention status','GraphQL','OpenAPI','verified account download','mobile width'],retentionCheckedAt:state.retention.status?.checked_at??null,exportRecords:exported.records,errors},null,2)+'\n');
  console.log('Live school browser checks passed.');
}finally{await browser.close();}
