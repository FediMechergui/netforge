import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {mkdir,writeFile} from 'node:fs/promises';
import {join,dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {platformFixture} from '../platform-fixture.ts';
import {contentFixture} from '../content-fixture.ts';
import {engineBuild} from '../../src/engine-service.ts';
import {readArtifact} from '../../src/artifacts.ts';
import {runGradingContainer} from '../../src/grading-container.ts';
import {startLtiWorker} from '../../src/lti/grades.ts';
import {LTI,DL,AGS,NRPS} from '../../src/lti/types.ts';
import {preview as servePreview} from 'vite';
import {generateKeyPair,exportJWK,SignJWT,jwtVerify,createLocalJWKSet} from 'jose';
import pg from 'pg';
const require=createRequire(import.meta.url),{chromium}=require(process.env.NETFORGE_PLAYWRIGHT_MODULE??'playwright'),workspace=resolve(dirname(fileURLToPath(import.meta.url)),'../../../..'),root=resolve(process.env.NETFORGE_QA_DIRECTORY??join(workspace,'.netforge/qa/lti'));
await mkdir(root,{recursive:true});
const f=await platformFixture();let browser,web,provider,dispatcher,worker;const errors=[],returned=[],scores=[];let registration,assignment,classroom,issuer;const origin='http://127.0.0.1:4174';
try{
 const apiOrigin=f.config.publicOrigin,teacher=await f.login('instructor');
 const database=new URL(f.config.databaseUrl);database.username='netforge_dispatcher';database.password='netforge-local-dispatcher';dispatcher=new pg.Pool({connectionString:database.href});await dispatcher.query('SELECT register_grading_build($1)',[await engineBuild()]);
 const key=()=>({'Idempotency-Key':randomUUID()});
 classroom=(await f.request('POST',f.base+'/classes',teacher,{name:'LMS browser course'},key())).body;
 const lab=await f.request('POST',f.base+'/labs',teacher,{title:'LMS browser assignment',content:contentFixture()},key()),published=await f.request('POST',f.base+`/labs/${lab.body.id}/publish`,teacher,{}, {...key(),'If-Match':'"1"'});assert.equal(published.status,201);
 assignment=(await f.request('POST',f.base+`/classes/${classroom.id}/assignments`,teacher,{title:'LMS browser assignment',labRevisionId:published.body.id},key())).body;
 f.config.publicOrigin=origin;
 web=await servePreview({root:join(workspace,'apps/web'),configFile:false,logLevel:'warn',preview:{host:'127.0.0.1',port:4174,strictPort:true,proxy:{'/api':{target:apiOrigin,changeOrigin:false}}}});
 const keys=await generateKeyPair('RS256',{extractable:true}),publicKey={...await exportJWK(keys.publicKey),kid:'browser-lms',alg:'RS256',use:'sig'};
 async function verify(jwt){const jwks=await(await fetch(origin+'/api/v1/lti/keys')).json();return(await jwtVerify(jwt,createLocalJWKSet(jwks),{issuer:'browser-client',audience:issuer,algorithms:['RS256']})).payload;}
 provider=createServer((request,response)=>{void(async()=>{
  const url=new URL(request.url,issuer),chunks=[];for await(const chunk of request)chunks.push(chunk);const body=Buffer.concat(chunks).toString('utf8');
  if(url.pathname==='/keys'){response.writeHead(200,{'Content-Type':'application/json'});response.end(JSON.stringify({keys:[publicKey]}));return;}
  if(url.pathname==='/start'){const target=origin+`/api/v1/lti/${registration.id}/launch`,query=new URLSearchParams({iss:issuer,client_id:'browser-client',login_hint:url.searchParams.get('user')??'teacher',target_link_uri:target,lti_message_hint:url.searchParams.get('mode')??'deep'});response.writeHead(302,{Location:origin+`/api/v1/lti/${registration.id}/login?`+query});response.end();return;}
  if(url.pathname==='/authorize'){
   const target=url.searchParams.get('redirect_uri'),deep=url.searchParams.get('lti_message_hint')==='deep',learner=url.searchParams.get('login_hint')==='learner';
   const payload={iss:issuer,aud:'browser-client',sub:learner?'learner-subject':'teacher-subject',nonce:url.searchParams.get('nonce'),name:learner?'LMS learner':'Example instructor',[LTI+'deployment_id']:'browser-deployment',[LTI+'version']:'1.3.0',[LTI+'message_type']:deep?'LtiDeepLinkingRequest':'LtiResourceLinkRequest',[LTI+'target_link_uri']:target,[LTI+'roles']:['http://purl.imsglobal.org/vocab/lis/v2/membership#'+(learner?'Learner':'Instructor')],[LTI+'context']:{id:'browser-course',title:classroom.name},[NRPS+'claim/namesroleservice']:{context_memberships_url:issuer+'/members',service_versions:['2.0']},...(deep?{[DL+'deep_linking_settings']:{deep_link_return_url:issuer+'/select',accept_types:['ltiResourceLink'],accept_presentation_document_targets:['window'],accept_multiple:true,accept_lineitem:true,data:'browser-course-state'}}:{[LTI+'resource_link']:{id:'browser-resource'},[LTI+'custom']:{netforge_assignment:assignment.id},[AGS+'claim/endpoint']:{lineitem:issuer+'/lineitem',scope:[AGS+'scope/score']}})};
   const token=await new SignJWT(payload).setProtectedHeader({alg:'RS256',kid:'browser-lms'}).setIssuedAt().setExpirationTime('3m').sign(keys.privateKey);
   response.writeHead(200,{'Content-Type':'text/html'});response.end('<!doctype html><html><title>LMS sign-in</title><body><form method="POST" action="'+target+'"><input type="hidden" name="state" value="'+url.searchParams.get('state')+'"><input type="hidden" name="id_token" value="'+token+'"></form><script>document.forms[0].submit()</script></body></html>');return;
  }
  if(url.pathname==='/select'){
   const payload=await verify(new URLSearchParams(body).get('JWT'));assert.equal(payload[DL+'data'],'browser-course-state');assert.ok(payload.nonce);assert.equal(payload[DL+'content_items'][0].custom.netforge_assignment,assignment.id);returned.push(payload);
   response.writeHead(200,{'Content-Type':'text/html'});response.end('<!doctype html><title>Course updated</title><h1>Assignment links received</h1>');return;
  }
  if(url.pathname==='/token'){
   const fields=new URLSearchParams(body),jwks=await(await fetch(origin+'/api/v1/lti/keys')).json(),payload=(await jwtVerify(fields.get('client_assertion'),createLocalJWKSet(jwks),{issuer:'browser-client',audience:issuer+'/token',algorithms:['RS256']})).payload;assert.equal(payload.sub,'browser-client');assert.ok([AGS+'scope/score',NRPS+'scope/contextmembership.readonly'].includes(fields.get('scope')));
   response.writeHead(200,{'Content-Type':'application/json'});response.end(JSON.stringify({access_token:'browser-service-token',token_type:'Bearer',expires_in:60,scope:fields.get('scope')}));return;
  }
  if(url.pathname==='/members'){
   assert.equal(request.headers.authorization,'Bearer browser-service-token');response.writeHead(200,{'Content-Type':'application/vnd.ims.lti-nrps.v2.membershipcontainer+json'});response.end(JSON.stringify({context:{id:'browser-course'},members:[{user_id:'teacher-subject',name:'Example instructor',status:'Active',roles:['http://purl.imsglobal.org/vocab/lis/v2/membership#Instructor']},{user_id:'learner-subject',name:'LMS learner',status:'Active',roles:['http://purl.imsglobal.org/vocab/lis/v2/membership#Learner']},{user_id:'additional-learner',name:'<img src=x onerror="window.ltiInjected=true">',status:'Active',roles:['http://purl.imsglobal.org/vocab/lis/v2/membership#Learner']}]}));return;
  }
  if(url.pathname==='/lineitem/scores'){assert.equal(request.headers.authorization,'Bearer browser-service-token');scores.push(JSON.parse(body));response.writeHead(204);response.end();return;}
  response.writeHead(404);response.end();
 })().catch(error=>{errors.push('Mock LMS: '+error.message);response.writeHead(400);response.end('Mock LMS request failed');});});
 await new Promise(done=>provider.listen(0,'127.0.0.1',done));issuer='http://127.0.0.1:'+provider.address().port;worker=startLtiWorker(f.pool,f.config);
 browser=await chromium.launch({channel:process.env.NETFORGE_BROWSER_CHANNEL??(process.platform==='win32'?'msedge':undefined),headless:true,args:['--enable-unsafe-swiftshader']});const admin=await browser.newPage({viewport:{width:1440,height:1000}}),instructor=await browser.newPage({viewport:{width:1440,height:1000}}),student=await browser.newPage({viewport:{width:1440,height:1000}});
 for(const page of [admin,instructor,student]){page.setDefaultTimeout(45000);page.on('pageerror',e=>errors.push(String(e)));page.on('console',e=>{if(e.type()==='error'&&!e.text().includes('Failed to load resource'))errors.push(e.text());});}
 await student.addInitScript(()=>{const Original=window.Worker;window.Worker=class extends Original{constructor(...args){super(...args);window.__qaWorker=this;}};let sequence=0;window.__qaRpc=(method,args)=>new Promise((resolve,reject)=>{const worker=window.__qaWorker,id='qa-'+(++sequence),timer=setTimeout(()=>reject(new Error('RPC timed out')),60000);const listener=e=>{if(e.data.id!==id)return;clearTimeout(timer);worker.removeEventListener('message',listener);if(e.data.type==='RAW')resolve(e.data.value);else reject(new Error(JSON.stringify(e.data)));};worker.addEventListener('message',listener);worker.postMessage({id,type:'APPLY',path:[method],argumentList:args.map(value=>({type:'RAW',value}))});});});
 const rpc=(method,...args)=>student.evaluate(({method,args})=>window.__qaRpc(method,args),{method,args});
 await admin.goto(origin+'/classroom',{waitUntil:'networkidle'});await admin.getByRole('button',{name:/^School administrator/}).click();await admin.getByRole('button',{name:'LMS connections',exact:true}).click();
 for(const [label,value] of [['Connection name','Browser LMS'],['LMS issuer',issuer],['Client ID','browser-client'],['Deployment ID','browser-deployment'],['Authorization endpoint',issuer+'/authorize'],['LMS public keys URL',issuer+'/keys'],['OAuth token endpoint',issuer+'/token'],['Approved LMS service origins',issuer]])await admin.getByLabel(label,{exact:label!=='Approved LMS service origins'}).fill(value);
 await admin.getByRole('button',{name:'Register LMS connection',exact:true}).click();await admin.getByText('LMS connection saved.',{exact:true}).waitFor();
 registration=await admin.evaluate(async school=>(await(await fetch('/api/v1/schools/'+school+'/lms/connections')).json()).items[0],f.tenant);
 await admin.getByText('Link an existing school account',{exact:true}).click();await admin.getByLabel('LMS subject identifier',{exact:true}).fill('teacher-subject');await admin.getByLabel('Existing school account',{exact:true}).selectOption('20000000-0000-4000-8000-000000000002');await admin.getByRole('button',{name:'Link LMS identity',exact:true}).click();await admin.getByText('LMS identity linked to the selected school account.',{exact:true}).waitFor();
 await admin.getByText('Connect an existing class',{exact:true}).click();await admin.getByLabel('LMS context identifier',{exact:true}).fill('browser-course');await admin.getByLabel('Existing NetForge class',{exact:true}).selectOption(classroom.id);await admin.getByRole('button',{name:'Connect class',exact:true}).click();await admin.getByText('Class connected to the LMS course.',{exact:true}).waitFor();
 await instructor.goto(issuer+'/start?mode=deep&user=teacher',{waitUntil:'networkidle'});await instructor.getByRole('checkbox',{name:assignment.title,exact:true}).check();await instructor.getByRole('button',{name:'Add selected assignments to LMS',exact:true}).click();await instructor.getByRole('heading',{name:'Assignment links received',exact:true}).waitFor();assert.equal(returned.length,1);
 await student.goto(issuer+'/start?mode=resource&user=learner',{waitUntil:'networkidle'});await student.getByRole('button',{name:'Start assignment',exact:true}).waitFor();await student.getByRole('button',{name:'Start assignment',exact:true}).click();await student.getByRole('button',{name:'Classroom',exact:true}).waitFor();await rpc('pause');await rpc('stepTime',90e9);assert.equal((await rpc('configure','d_1',['hostname Campus'])).ok,true);await student.getByRole('button',{name:'Classroom',exact:true}).click();await student.getByRole('button',{name:'Save and submit attempt',exact:true}).click();
 let job,lease=randomUUID();for(let i=0;i<100&&!job;i++){job=(await dispatcher.query('SELECT * FROM claim_grading_job($1)',[lease])).rows[0];if(!job)await new Promise(done=>setTimeout(done,100));}assert.ok(job);
 const input=await readArtifact(f.config,job.tenant_id,job.input_digest),graded=await runGradingContainer(job.engine_build,input);assert.equal(graded.failure,null);assert.equal(graded.result.score,10);assert.equal((await dispatcher.query('SELECT finish_grading_job($1,$2,$3,$4,$5,$6,$7,$8) AS ok',[job.tenant_id,job.id,job.generation,lease,job.input_digest,graded.result,graded.review,graded.failure])).rows[0].ok,true);
 await student.getByText('Score: 100%',{exact:true}).waitFor();
 await instructor.goto(issuer+'/start?mode=resource&user=teacher',{waitUntil:'networkidle'});await instructor.getByRole('button',{name:'Preview LMS roster',exact:true}).click();await instructor.getByRole('button',{name:'Apply reviewed LMS roster',exact:true}).waitFor();assert.equal(await instructor.evaluate(()=>window.ltiInjected),undefined);await instructor.getByRole('button',{name:'Apply reviewed LMS roster',exact:true}).click();await instructor.getByText(/Roster synchronized: 3 active memberships, 0 removed/).waitFor();
 await instructor.getByRole('checkbox',{name:'Automatically return released grade changes',exact:true}).check();await instructor.getByText('Released grade changes will be returned automatically.',{exact:true}).waitFor();await instructor.getByText('Delivered',{exact:true}).waitFor();assert.equal(scores.at(-1).scoreGiven,100);assert.equal(scores.at(-1).userId,'learner-subject');
 await instructor.screenshot({path:join(root,'platform-lti-browser.png'),fullPage:true});await instructor.setViewportSize({width:390,height:844});assert.equal(await instructor.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true);await instructor.getByRole('checkbox',{name:'Automatically return released grade changes',exact:true}).scrollIntoViewIfNeeded();await instructor.screenshot({path:join(root,'platform-lti-mobile.png'),fullPage:true});
 assert.deepEqual(errors,[]);await writeFile(join(root,'platform-lti-browser.json'),JSON.stringify({outcome:'passed',errors,checks:['Administrator registration','Explicit teacher identity mapping','Existing class mapping','LMS-initiated instructor sign-in','Signed deep-link form return','Learner provisioning and course navigation','Personal workspace solve and isolated Docker grading','NRPS preview and apply','Inert roster names','Automatic AGS score return','Mobile width']},null,2));console.log('LTI launch, deep linking, roster and Docker-graded score return browser workflow passed.');
}catch(error){console.error(error);await writeFile(join(root,'platform-lti-errors.json'),JSON.stringify(errors,null,2));if(browser)for(const [index,context]of browser.contexts().entries())for(const page of context.pages()){await page.screenshot({path:join(root,'platform-lti-failure-'+index+'.png'),fullPage:true}).catch(()=>{});await writeFile(join(root,'platform-lti-failure-'+index+'.html'),await page.content()).catch(()=>{});}process.exitCode=1;}
finally{await browser?.close();await worker?.stop();await dispatcher?.end();if(provider)await new Promise(done=>provider.close(()=>done()));if(web)await new Promise(done=>web.httpServer.close(()=>done()));await f.close();}
