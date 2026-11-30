import {createRequire} from 'node:module';
import {mkdir,writeFile} from 'node:fs/promises';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import pg from 'pg';
import {preview as servePreview} from 'vite';
import {platformFixture} from '../platform-fixture.ts';
import {contentFixture} from '../content-fixture.ts';
import {engineBuild} from '../../src/engine-service.ts';
import {readArtifact} from '../../src/artifacts.ts';
import {runGradingContainer} from '../../src/grading-container.ts';
import {createSession} from '../../src/sessions.ts';
import {transaction} from '../../src/db.ts';
import {verifyPersonalExport} from '../../../../scripts/verify-personal-export.mjs';

const require=createRequire(import.meta.url),{chromium}=require(process.env.NETFORGE_PLAYWRIGHT_MODULE??'playwright');
const workspace=resolve(dirname(fileURLToPath(import.meta.url)),'../../../..'),output=resolve(process.env.NETFORGE_QA_DIRECTORY??join(workspace,'.netforge/qa/analytics'));
await mkdir(output,{recursive:true});const f=await platformFixture(),origin='http://127.0.0.1:4178';let browser,web,dispatcher;const errors=[],requests=[];
const learnerId='20000000-0000-4000-8000-000000000003';
try{
  const teacher=await f.login('instructor'),key=()=>({'Idempotency-Key':randomUUID()}),revision=n=>({'If-Match':`"${n}"`});
  const database=new URL(f.config.databaseUrl);database.username='netforge_dispatcher';database.password='netforge-local-dispatcher';dispatcher=new pg.Pool({connectionString:database.href});const build=await engineBuild();await dispatcher.query('SELECT register_grading_build($1)',[build]);
  const classroom=(await f.request('POST',f.base+'/classes',teacher,{name:'Learning analytics pilot'},key())).body;
  assert.equal((await f.request('POST',f.base+`/classes/${classroom.id}/roster`,teacher,{userId:learnerId},key())).status,201);
  const content={...contentFixture(),taskObjectives:{hostname:['device-identity']}};
  const lab=await f.request('POST',f.base+'/labs',teacher,{title:'Router identity pilot',content},key());const published=await f.request('POST',f.base+`/labs/${lab.body.id}/publish`,teacher,{}, {...key(),...revision(1)});assert.equal(published.status,201);
  const assignment=(await f.request('POST',f.base+`/classes/${classroom.id}/assignments`,teacher,{title:'Router identity pilot',labRevisionId:published.body.id,attemptLimit:10},key())).body;
  // Five real accepted workspaces give the calibration UI a meaningful duration sample.
  for(let i=0;i<5;i++){
    const id=randomUUID();await f.owner.query('INSERT INTO users(id,issuer,subject,display_name) VALUES($1,$2,$3,$4)',[id,'netforge:development','pilot-'+id,'Pilot learner '+(i+1)]);await f.owner.query("INSERT INTO memberships(tenant_id,user_id,role) VALUES($1,$2,'student')",[f.tenant,id]);
    let cookie;const session=await transaction(f.pool,tx=>createSession(tx,{setHeader:(_name,value)=>{cookie=value.split(';')[0];}},f.config,id,false)),who={cookie,csrf:session.csrf};
    assert.equal((await f.request('POST',f.base+`/classes/${classroom.id}/roster`,teacher,{userId:id},key())).status,201);
    const w=(await f.request('POST',f.base+`/assignments/${assignment.id}/workspaces`,who,{},key())).body;await f.request('GET',f.base+`/workspaces/${w.id}`,who);await f.request('POST',f.base+`/workspaces/${w.id}/analytics/pulse`,who,{});
    await f.owner.query("UPDATE learning_clocks SET received_at=clock_timestamp()-interval '30 seconds' WHERE subject_id IN (SELECT id FROM learning_subjects WHERE user_id=$1)",[id]);
    assert.equal((await f.request('POST',f.base+`/workspaces/${w.id}/analytics/pulse`,who,{})).body.seconds,30);
    // Seed prior permitted pulses for the calibration sample; the browser heartbeat below exercises real elapsed time.
    await f.owner.query(`INSERT INTO learning_events(tenant_id,subject_id,class_id,assignment_id,workspace_id,lab_revision_id,source_key,kind,label,amount,occurred_at)
      SELECT e.tenant_id,e.subject_id,e.class_id,e.assignment_id,e.workspace_id,e.lab_revision_id,'pilot-history:'||n::text,e.kind,e.label,30,now()-n*interval '30 seconds'
      FROM learning_events e CROSS JOIN generate_series(1,13) n WHERE e.workspace_id=$1 AND e.kind='active-time'`,[w.id]);
    assert.equal((await f.request('POST',f.base+`/assignments/${assignment.id}/submissions`,who,{workspaceId:w.id,workspaceRevision:1},key())).status,201);
  }
  async function gradeAll(){let last;for(;;){const token=randomUUID(),job=(await dispatcher.query('SELECT * FROM claim_grading_job($1)',[token])).rows[0];if(!job)break;const result=await runGradingContainer(job.engine_build,await readArtifact(f.config,job.tenant_id,job.input_digest));assert.equal(result.review,false);assert.equal((await dispatcher.query('SELECT finish_grading_job($1,$2,$3,$4,$5,$6,$7,$8) AS ok',[job.tenant_id,job.id,job.generation,token,job.input_digest,result.result,result.review,result.failure])).rows[0].ok,true);last=result.result;}return last;}
  await gradeAll();
  const apiOrigin=f.config.publicOrigin;f.config.publicOrigin=origin;web=await servePreview({root:join(workspace,'apps/web'),configFile:false,logLevel:'warn',preview:{host:'127.0.0.1',port:4178,strictPort:true,proxy:{'/api':{target:apiOrigin,changeOrigin:false}}}});
  browser=await chromium.launch({channel:process.env.NETFORGE_BROWSER_CHANNEL??(process.platform==='win32'?'msedge':undefined),headless:true,args:['--enable-unsafe-swiftshader']});
  const learner=await browser.newPage({viewport:{width:1440,height:1000}}),instructor=await browser.newPage({viewport:{width:1440,height:1000}}),admin=await browser.newPage({viewport:{width:1440,height:1000}});
  await learner.addInitScript(()=>{
    const Original=window.Worker;window.__qaMethods=[];window.Worker=class extends Original{constructor(...args){super(...args);window.__qaWorker=this;}postMessage(value,...rest){if(value?.type==='APPLY'&&!['snapshot','setWatchedDevices'].includes(value.path?.[0]))window.__qaMethods.push(value.path?.[0]);return super.postMessage(value,...rest);}};let sequence=0;
    window.__qaRead=method=>new Promise((resolve,reject)=>{const worker=window.__qaWorker,id='qa-'+(++sequence),timer=setTimeout(()=>reject(new Error('Snapshot timed out')),10000);const listener=e=>{if(e.data.id!==id)return;clearTimeout(timer);worker.removeEventListener('message',listener);if(e.data.type==='RAW')resolve(e.data.value);else reject(new Error(JSON.stringify(e.data)));};worker.addEventListener('message',listener);worker.postMessage({id,type:'APPLY',path:[method],argumentList:[]});});window.__qaSnapshot=()=>window.__qaRead('snapshot');
  });
  for(const page of [learner,instructor,admin]){page.setDefaultTimeout(40000);page.on('pageerror',e=>errors.push(String(e)));}
  learner.on('request',request=>{if(request.url().includes('/analytics/commands'))requests.push(request.postData());});
  async function api(page,method,path,body,headers={}){return page.evaluate(async({method,path,body,headers})=>{const session=await(await fetch('/api/v1/session')).json();const r=await fetch(path,{method,headers:{'Content-Type':'application/json','X-CSRF-Token':session.csrf,...headers},...(body===undefined?{}:{body:JSON.stringify(body)})});return {status:r.status,body:await r.json()};},{method,path:'/api/v1'+f.base.slice('/api/v1'.length)+path,body,headers});}
  async function signIn(page,name){await page.goto(origin+'/classroom');await page.getByRole('button',{name:new RegExp('^'+name)}).click();await page.getByRole('button',{name:classroom.name,exact:true}).waitFor();}
  await signIn(learner,'Example student');await learner.bringToFront();await learner.getByRole('button',{name:classroom.name,exact:true}).click();await learner.getByRole('button',{name:assignment.title,exact:true}).click();
  // Poll the resolved RPC value: this Playwright version treats an async predicate itself as truthy.
  async function waitSnapshot(predicate){const deadline=Date.now()+40000;do{const snapshot=await learner.evaluate(()=>window.__qaSnapshot());if(predicate(snapshot))return snapshot;await new Promise(resolve=>setTimeout(resolve,100));}while(Date.now()<deadline);throw new Error('The simulator did not reach the expected state.');}
  await learner.getByRole('button',{name:'Start assignment',exact:true}).click();await learner.getByRole('button',{name:'Simulate',exact:true}).click();await learner.getByRole('menuitem',{name:'Run to idle',exact:true}).click();await waitSnapshot(s=>s.devices[0]?.booted);await learner.getByRole('tab',{name:/Terminal/}).click();await learner.getByRole('button',{name:'Open console…',exact:true}).click();await learner.getByRole('menuitem',{name:/^R1/}).click();
  const terminal=learner.locator('.terminal-host:not(.is-hidden) .xterm-helper-textarea');
  const stages=[];async function state(stage){stages.push(await learner.evaluate(async stage=>{const s=await window.__qaSnapshot(),e=await window.__qaRead('captureEvidence');return {stage,now:s.now,booted:s.devices[0]?.booted,sessions:s.sessions.map(s=>({mode:s.mode,prompt:s.prompt})),position:e.at,hostname:e.topology.devices[0]?.runningConfig?.match(/^hostname .*$/m)?.[0],entries:e.journal.entries.map(entry=>({at:entry.at,op:entry.op.op}))};},stage));await writeFile(join(output,'stages.json'),JSON.stringify(stages,null,2));}
  // Actual terminal keystrokes pass through the normal browser bridge and its redaction observer.
  async function command(line,mode,prompt){await terminal.pressSequentially(line,{delay:5});await terminal.press('Enter');await waitSnapshot(snapshot=>{const s=snapshot.sessions[0];return s&&(mode==='secret'?s.input?.kind==='secret':s.mode===mode&&!s.input)&&(!prompt||s.prompt.includes(prompt));});}
  await command('enable','priv-exec');await command('configure terminal','config');await command('hostname Campus','config','Campus');await command('enable secret NeverCollectThisSecret','config');await command('end','priv-exec');await command('disable','user-exec');await command('enable','secret');await command('NeverCollectThisSecret','priv-exec');await command('show invalid-private-value','priv-exec');
  await state('commands');
  assert.ok(requests.length>0,'Personal terminal commands should be collected');assert.ok(requests.every(body=>!body.includes('NeverCollectThisSecret')&&!body.includes('invalid-private-value')),'Secrets or command arguments left the browser');
  const pulse=await learner.waitForResponse(response=>response.url().endsWith('/analytics/pulse')&&response.status()===200,{timeout:30000});assert.ok((await pulse.json()).seconds>0,'Visible active browser use should earn bounded time');
  await state('pulse');
  await learner.getByRole('button',{name:'Classroom',exact:true}).click();await learner.getByRole('button',{name:'Classes',exact:true}).click();await learner.getByRole('button',{name:classroom.name,exact:true}).click();await learner.getByRole('button',{name:assignment.title,exact:true}).click();
  await state('classroom');
  await learner.getByRole('button',{name:'Save current work',exact:true}).click();await learner.getByText('Workspace and responses saved.',{exact:true}).waitFor();
  const saved=(await f.owner.query('SELECT content_digest FROM workspaces WHERE owner_id=$1',[learnerId])).rows[0],savedWork=await readArtifact(f.config,f.tenant,saved.content_digest);
  await writeFile(join(output,'saved-diagnostic.json'),JSON.stringify({methods:await learner.evaluate(()=>window.__qaMethods),sessions:await learner.evaluate(async()=>(await window.__qaSnapshot()).sessions.map(s=>({mode:s.mode,prompt:s.prompt}))),position:savedWork.evidence?.at,entries:savedWork.evidence?.journal.entries.map(entry=>entry.op.op),evidence:!!savedWork.evidence,devices:savedWork.topology.devices.map(d=>({id:d.id,name:d.name,startup:d.config?.match(/^hostname .*$/m)?.[0],running:d.runningConfig?.match(/^hostname .*$/m)?.[0]}))},null,2));
  assert.match(savedWork.topology.devices[0].runningConfig??savedWork.topology.devices[0].config,/hostname Campus/);
  const hint=learner.getByText('Hints and point charges',{exact:true});await hint.click();await learner.getByRole('button',{name:/^Hint 1/}).click();
  await learner.getByRole('button',{name:'Save and submit attempt',exact:true}).click();await learner.getByText('Submission saved. Grading will continue even if you leave this page.',{exact:true}).waitFor();const checked=await gradeAll();await writeFile(join(output,'grade-diagnostic.json'),JSON.stringify({score:checked.score,results:checked.results},null,2));assert.equal(checked.score,10);
  await learner.getByRole('button',{name:'Learning progress',exact:true}).click();await learner.getByRole('heading',{name:'Your learning progress',exact:true}).waitFor();await learner.getByText('Configure a router identity.',{exact:true}).waitFor();assert.match(await learner.locator('.school-main').innerText(),/58%/);
  await learner.getByLabel('Class filter',{exact:true}).selectOption(classroom.id);await learner.getByText('Command sequence',{exact:true}).click();await learner.getByRole('cell',{name:'interactive response',exact:true}).first().waitFor();
  await learner.screenshot({path:join(output,'learner-desktop.png'),fullPage:true});
  await signIn(instructor,'Example instructor');await instructor.getByRole('button',{name:classroom.name,exact:true}).click();await instructor.getByRole('button',{name:'Open class analytics',exact:true}).click();await instructor.getByRole('heading',{name:'Objective heat map',exact:true}).waitFor();await instructor.getByRole('button',{name:'Example student',exact:true}).click();await instructor.getByRole('heading',{name:'Example student',exact:true}).waitFor();await instructor.screenshot({path:join(output,'class-heatmap.png'),fullPage:true});
  await instructor.getByRole('button',{name:'Lab studio',exact:true}).click();await instructor.getByLabel('Open a lab',{exact:true}).selectOption(lab.body.id);await instructor.getByRole('button',{name:'Open pilot report',exact:true}).click();await instructor.getByRole('button',{name:'Use 7 minutes in draft',exact:true}).click();assert.equal(await instructor.getByLabel('Estimated minutes',{exact:true}).inputValue(),'7');await instructor.getByRole('button',{name:'Save draft',exact:true}).click();await instructor.getByText('Draft saved.',{exact:true}).waitFor();await instructor.screenshot({path:join(output,'lab-calibration.png'),fullPage:true});
  await signIn(admin,'School administrator');await admin.getByRole('button',{name:'School settings',exact:true}).click();await admin.getByLabel('Learning analytics retention (days)',{exact:true}).fill('30');await admin.getByLabel('Enable optional learning analytics',{exact:true}).uncheck();await admin.getByRole('button',{name:'Save school settings',exact:true}).click();await admin.getByText('School learning and retention settings saved.',{exact:true}).waitFor();
  await learner.getByRole('button',{name:'Refresh report',exact:true}).click();await learner.getByText(/New collection is disabled by this school/).waitFor();
  await learner.getByText('Learning-data preferences',{exact:true}).click();await learner.getByLabel('Delete my collected analytics for this school and disable future collection',{exact:true}).check();await learner.getByRole('button',{name:'Delete my learning analytics',exact:true}).click();await learner.getByText('Learning analytics removed and future collection disabled. Refresh the report to update it.',{exact:true}).waitFor();await learner.getByRole('button',{name:'Refresh report',exact:true}).click();await learner.getByText('No reviewed objective evidence is available in this period.',{exact:true}).waitFor();
  assert.equal((await api(learner,'GET',`/assignments/${assignment.id}/submissions`)).status,200);assert.equal((await f.owner.query('SELECT count(*)::integer AS n FROM submissions WHERE owner_id=$1',[learnerId])).rows[0].n,1);
  await learner.setViewportSize({width:390,height:844});await learner.screenshot({path:join(output,'learner-mobile.png'),fullPage:true});assert.equal(await learner.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
  await admin.setViewportSize({width:390,height:844});await admin.screenshot({path:join(output,'settings-mobile.png'),fullPage:true});assert.equal(await admin.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
  await admin.getByLabel('Hold archived assessment records',{exact:true}).check();await admin.getByLabel('Retention hold reason',{exact:true}).fill('Retain pilot assessments for course review.');await admin.getByRole('button',{name:'Save school settings',exact:true}).click();await admin.getByText('School learning and retention settings saved.',{exact:true}).waitFor();
  await admin.getByText('Account data and privacy',{exact:true}).click();await admin.getByRole('button',{name:'Delete my account from all schools',exact:true}).waitFor();assert.equal(await admin.getByRole('button',{name:'Delete my account from all schools',exact:true}).isDisabled(),true);
  await learner.getByText('Account data and privacy',{exact:true}).click();await learner.getByRole('heading',{name:'Your account data',exact:true}).waitFor();await learner.getByRole('cell',{name:'Retention hold',exact:true}).waitFor();
  const download=learner.waitForEvent('download');await learner.getByRole('link',{name:'Download my account data',exact:true}).click();const exported=await download;await exported.saveAs(join(output,'personal-data.jsonl'));const verification=await verifyPersonalExport(join(output,'personal-data.jsonl'));assert.equal(verification.verified,true);assert.equal(verification.counts.submissions,1);
  await learner.getByLabel('I understand which school records remain after deletion',{exact:true}).check();await learner.getByLabel('Type DELETE MY ACCOUNT',{exact:true}).fill('DELETE MY ACCOUNT');await learner.screenshot({path:join(output,'privacy-mobile.png'),fullPage:true});assert.equal(await learner.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
  await learner.getByRole('button',{name:'Delete my account from all schools',exact:true}).click();await learner.getByText('Your account was deleted and all school sessions were ended. Retained school records follow their published policies.',{exact:true}).waitFor();
  assert.equal((await f.owner.query('SELECT count(*)::integer AS n FROM submissions WHERE owner_id=$1',[learnerId])).rows[0].n,1);assert.equal((await f.owner.query('SELECT state FROM users WHERE id=$1',[learnerId])).rows[0].state,'deleted');
  assert.deepEqual(errors,[]);await writeFile(join(output,'result.json'),JSON.stringify({status:'passed',engineBuild:build,checks:['real terminal redaction','interactive answers','Docker grading','GraphQL learner progress','class heat map','pilot duration to CAS draft','school collection settings','analytics erasure preserves assessments','retention hold','verified personal export','last administrator protection','account deletion preserves held assessment','mobile'],errors},null,2));console.log('Learning analytics and account privacy browser checks passed.');
}catch(error){await writeFile(join(output,'failure.json'),JSON.stringify({message:String(error),errors},null,2));if(browser)for(const [i,page] of browser.contexts().flatMap(c=>c.pages()).entries())await page.screenshot({path:join(output,`failure-${i}.png`),fullPage:true}).catch(()=>{});throw error;}
finally{await browser?.close();await web?.httpServer.close();await dispatcher?.end();await f.close();}
