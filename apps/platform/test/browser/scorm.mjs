import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import pg from 'pg';
import {preview as servePreview} from 'vite';
import {unzipSync,strFromU8} from 'fflate';
import {platformFixture} from '../platform-fixture.ts';
import {contentFixture} from '../content-fixture.ts';
import {engineBuild} from '../../src/engine-service.ts';
import {readArtifact} from '../../src/artifacts.ts';
import {runGradingContainer} from '../../src/grading-container.ts';

const require=createRequire(import.meta.url),{chromium}=require(process.env.NETFORGE_PLAYWRIGHT_MODULE??'playwright');
const workspace=resolve(dirname(fileURLToPath(import.meta.url)),'../../../..'),output=resolve(process.env.NETFORGE_QA_DIRECTORY??join(workspace,'.netforge/qa/scorm'));
await mkdir(output,{recursive:true});const f=await platformFixture(),origin='http://127.0.0.1:4176';let browser,web,lmsServer,dispatcher,files={},lmsOrigin;const errors=[];
try{
  const teacher=await f.login('instructor'),key=()=>({'Idempotency-Key':randomUUID()});
  const database=new URL(f.config.databaseUrl);database.username='netforge_dispatcher';database.password='netforge-local-dispatcher';dispatcher=new pg.Pool({connectionString:database.href});await dispatcher.query('SELECT register_grading_build($1)',[await engineBuild()]);
  const classroom=(await f.request('POST',f.base+'/classes',teacher,{name:'SCORM browser class'},key())).body;
  assert.equal((await f.request('POST',f.base+`/classes/${classroom.id}/roster`,teacher,{userId:'20000000-0000-4000-8000-000000000003'},key())).status,201);
  const lab=await f.request('POST',f.base+'/labs',teacher,{title:'Legacy LMS assignment',content:contentFixture()},key()),published=await f.request('POST',f.base+`/labs/${lab.body.id}/publish`,teacher,{}, {...key(),'If-Match':'"1"'});assert.equal(published.status,201);
  const assignment=(await f.request('POST',f.base+`/classes/${classroom.id}/assignments`,teacher,{title:'Legacy LMS assignment',labRevisionId:published.body.id},key())).body;
  const apiOrigin=f.config.publicOrigin;f.config.publicOrigin=origin;
  web=await servePreview({root:join(workspace,'apps/web'),configFile:false,logLevel:'warn',preview:{host:'127.0.0.1',port:4176,strictPort:true,proxy:{'/api':{target:apiOrigin,changeOrigin:false}}}});
  lmsServer=createServer((request,response)=>{
    const path=new URL(request.url,'http://localhost').pathname;
    if(path==='/lms'){
      response.writeHead(200,{'Content-Type':'text/html'});response.end(`<!doctype html><html><head><title>Legacy LMS test course</title><style>body{font-family:system-ui;margin:0}h1{font-size:20px;padding:16px 24px;margin:0}iframe{width:100%;height:900px;border:0}</style></head><body><h1>Legacy LMS test course</h1><script>
      window.scormMock={active:false,finished:false,code:'0',failCommit:0,data:{'cmi.core.lesson_status':'not attempted','cmi.core.score.raw':''},saved:{},calls:[]};
      function call(name,args){scormMock.calls.push([name,...args]);scormMock.code='0';}
      window.API={
       LMSInitialize(value){call('LMSInitialize',[value]);if(value!==''||scormMock.active||scormMock.finished){scormMock.code='101';return 'false';}scormMock.active=true;return 'true';},
       LMSGetValue(name){call('LMSGetValue',[name]);return scormMock.data[name]??'';},
       LMSSetValue(name,value){call('LMSSetValue',[name,value]);if(!scormMock.active){scormMock.code='301';return 'false';}scormMock.data[name]=value;return 'true';},
       LMSCommit(value){call('LMSCommit',[value]);if(!scormMock.active||value!==''){scormMock.code='301';return 'false';}if(scormMock.failCommit-->0){scormMock.code='101';return 'false';}scormMock.saved=structuredClone(scormMock.data);return 'true';},
       LMSFinish(value){call('LMSFinish',[value]);if(!scormMock.active||value!==''){scormMock.code='301';return 'false';}scormMock.active=false;scormMock.finished=true;return 'true';},
       LMSGetLastError(){return scormMock.code;}
      };</script><iframe title="Legacy LMS activity" src="/package/launch.html"></iframe></body></html>`);return;
    }
    if(path.startsWith('/package/')){const name=path.slice('/package/'.length),bytes=files[name];if(bytes){response.writeHead(200,{'Content-Type':name.endsWith('.js')?'text/javascript':name.endsWith('.css')?'text/css':name.endsWith('.json')?'application/json':name.endsWith('.html')?'text/html':'text/plain'});response.end(Buffer.from(bytes));return;}}
    if(path==='/favicon.ico'){response.writeHead(204);response.end();return;}response.writeHead(404);response.end();
  });await new Promise(done=>lmsServer.listen(0,'127.0.0.1',done));lmsOrigin='http://127.0.0.1:'+lmsServer.address().port;
  browser=await chromium.launch({channel:process.env.NETFORGE_BROWSER_CHANNEL??(process.platform==='win32'?'msedge':undefined),headless:true,args:['--enable-unsafe-swiftshader']});
  const admin=await browser.newPage({viewport:{width:1440,height:1000}}),instructor=await browser.newPage({viewport:{width:1440,height:1000}}),learnerContext=await browser.newContext({viewport:{width:1440,height:1000}});
  function observe(page){page.setDefaultTimeout(45000);page.on('pageerror',e=>errors.push(String(e)));page.on('console',event=>{if(event.type()==='error'&&!event.text().includes('Failed to load resource'))errors.push(event.text());});}
  observe(admin);observe(instructor);learnerContext.on('page',observe);
  await learnerContext.addInitScript(()=>{const Original=window.Worker;window.Worker=class extends Original{constructor(...args){super(...args);window.__qaWorker=this;}};let sequence=0;window.__qaRpc=(method,args)=>new Promise((resolve,reject)=>{const worker=window.__qaWorker,id='qa-'+(++sequence),timer=setTimeout(()=>reject(new Error('RPC timed out')),60000);const listener=e=>{if(e.data.id!==id)return;clearTimeout(timer);worker.removeEventListener('message',listener);if(e.data.type==='RAW')resolve(e.data.value);else reject(new Error(JSON.stringify(e.data)));};worker.addEventListener('message',listener);worker.postMessage({id,type:'APPLY',path:[method],argumentList:args.map(value=>({type:'RAW',value}))});});});
  await admin.goto(origin+'/classroom');await admin.getByRole('button',{name:/^School administrator/}).click();await admin.getByRole('button',{name:'LMS connections',exact:true}).click();await admin.getByText('Legacy SCORM settings',{exact:true}).click();
  await admin.getByLabel('Approved SCORM LMS origins',{exact:true}).fill(lmsOrigin);await admin.getByRole('button',{name:'Save SCORM settings',exact:true}).click();await admin.getByText('Approved SCORM origins saved.',{exact:true}).waitFor();
  await instructor.goto(origin+'/classroom');await instructor.getByRole('button',{name:/^Example instructor/}).click();await instructor.getByRole('button',{name:classroom.name,exact:true}).click();await instructor.getByRole('button',{name:assignment.title,exact:true}).click();
  await instructor.getByText('Export for a legacy LMS',{exact:true}).click();await instructor.getByLabel('SCORM LMS origin',{exact:true}).selectOption(lmsOrigin);
  const downloadPromise=instructor.waitForEvent('download');await instructor.getByRole('button',{name:'Download SCORM 1.2 package',exact:true}).click();const download=await downloadPromise;await download.saveAs(join(output,'legacy.zip'));files=unzipSync(await readFile(join(output,'legacy.zip')));const configuration=JSON.parse(strFromU8(files['config.json']));
  const lms=await learnerContext.newPage();await lms.goto(lmsOrigin+'/lms');const frame=lms.frameLocator('iframe');await frame.getByRole('button',{name:'Open school assignment',exact:true}).waitFor();
  const childPromise=learnerContext.waitForEvent('page');await frame.getByRole('button',{name:'Open school assignment',exact:true}).click();const student=await childPromise;
  await student.getByRole('button',{name:/^Example student/}).click();await student.getByRole('button',{name:'Start assignment',exact:true}).waitFor();
  assert.equal((await lms.evaluate(()=>scormMock.saved['cmi.core.lesson_status'])),'incomplete');
  const rpc=(method,...args)=>student.evaluate(({method,args})=>window.__qaRpc(method,args),{method,args});
  await student.getByRole('button',{name:'Start assignment',exact:true}).click();await student.getByRole('button',{name:'Classroom',exact:true}).waitFor();await rpc('pause');await rpc('stepTime',90e9);assert.equal((await rpc('configure','d_1',['hostname Campus'])).ok,true);
  await student.getByRole('button',{name:'Classroom',exact:true}).click();await lms.evaluate(()=>{scormMock.failCommit=100;});await student.getByRole('button',{name:'Save and submit attempt',exact:true}).click();
  let job;const lease=randomUUID();for(let i=0;i<100&&!job;i++){job=(await dispatcher.query('SELECT * FROM claim_grading_job($1)',[lease])).rows[0];if(!job)await new Promise(done=>setTimeout(done,100));}assert.ok(job);
  const input=await readArtifact(f.config,job.tenant_id,job.input_digest),graded=await runGradingContainer(job.engine_build,input);assert.equal(graded.failure,null);assert.equal(graded.result.score,10);
  assert.equal((await dispatcher.query('SELECT finish_grading_job($1,$2,$3,$4,$5,$6,$7,$8) AS ok',[job.tenant_id,job.id,job.generation,lease,job.input_digest,graded.result,graded.review,graded.failure])).rows[0].ok,true);
  await student.getByText('Score: 100%',{exact:true}).waitFor();await student.getByRole('button',{name:'Return current grade to LMS',exact:true}).click();
  await frame.getByRole('alert').filter({hasText:'LMSCommit'}).waitFor();await student.getByRole('alert').filter({hasText:'The LMS could not save the grade.'}).waitFor();assert.equal(await lms.evaluate(()=>scormMock.saved['cmi.core.score.raw']),'');
  await lms.evaluate(()=>{scormMock.failCommit=0;});await student.getByRole('button',{name:'Return current grade to LMS',exact:true}).click();await student.getByText('Your reviewed score was saved in the LMS.',{exact:true}).waitFor();await frame.getByText('Reviewed score saved to the LMS: 100%. Use Finish LMS session when you are done.',{exact:true}).waitFor();
  assert.equal(await lms.evaluate(()=>scormMock.saved['cmi.core.lesson_status']),'passed');assert.equal(await lms.evaluate(()=>scormMock.saved['cmi.core.score.raw']),'100');
  const nonce=new URL(student.url()).searchParams.get('scorm_nonce')??await student.evaluate(()=>JSON.parse(sessionStorage.getItem('netforge.scorm.pending')).nonce);
  await lms.frames().find(item=>item.url().endsWith('/package/launch.html')).evaluate(({origin,nonce})=>window.dispatchEvent(new MessageEvent('message',{origin,source:null,data:{type:'netforge.scorm',nonce,state:'graded',score:1}})),{origin,nonce});
  assert.equal(await lms.evaluate(()=>scormMock.calls.some(call=>call[0]==='LMSSetValue'&&call[1]==='cmi.core.score.raw'&&call[2]==='1')),false);
  await lms.screenshot({path:join(output,'lms-score.png'),fullPage:true});await student.setViewportSize({width:390,height:844});await student.getByRole('region',{name:'Legacy LMS activity'}).scrollIntoViewIfNeeded();
  assert.equal(await student.evaluate(()=>{const shell=document.querySelector('.school-shell');return shell.scrollWidth<=shell.clientWidth;}),true);await student.screenshot({path:join(output,'school-mobile.png'),fullPage:true});
  await instructor.getByRole('button',{name:'Disable package '+configuration.packageId.slice(0,8),exact:true}).click();await instructor.getByText('SCORM package disabled.',{exact:true}).waitFor();
  await student.getByRole('button',{name:'Return current grade to LMS',exact:true}).click();await student.getByRole('alert').filter({hasText:'This SCORM package or assignment is no longer active.'}).waitFor();
  await frame.getByRole('button',{name:'Finish LMS session',exact:true}).click();await student.getByText('The LMS session has finished. Your school workspace remains available.',{exact:true}).waitFor();
  assert.equal(await lms.evaluate(()=>scormMock.calls.filter(call=>call[0]==='LMSFinish').length),1);assert.equal(await student.evaluate(()=>sessionStorage.getItem('netforge.scorm.pending')),null);
  assert.deepEqual(errors,[]);await writeFile(join(output,'results.json'),JSON.stringify({outcome:'passed',errors,checks:['Administrator origin approval','Instructor ZIP export','SCORM API discovery and initialization','Popup school sign-in and account binding','Real simulator solve and Docker grading','Failed commit surfaced without claiming delivery','Score retry and completion','Foreign-window message refusal','Package revocation','Explicit finish and cleanup','Mobile width']},null,2));
  console.log('SCORM ZIP launch, Docker-graded completion, failed-commit retry and session finish passed.');
}catch(error){console.error(error);process.exitCode=1;await writeFile(join(output,'errors.json'),JSON.stringify(errors,null,2));if(browser)for(const [index,context]of browser.contexts().entries())for(const [part,page]of context.pages().entries()){await page.screenshot({path:join(output,`failure-${index}-${part}.png`),fullPage:true}).catch(()=>{});await writeFile(join(output,`failure-${index}-${part}.html`),await page.content()).catch(()=>{});}}
finally{await browser?.close();await dispatcher?.end();if(lmsServer)await new Promise(done=>lmsServer.close(()=>done()));if(web)await new Promise(done=>web.httpServer.close(()=>done()));await f.close();}
