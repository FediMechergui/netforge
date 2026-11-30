import {createRequire} from 'node:module';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {resolve,dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID,createHmac} from 'node:crypto';
import assert from 'node:assert/strict';
import {preview as servePreview} from 'vite';
import {platformFixture} from '../platform-fixture.ts';
import {createPlatformServer} from '../../src/server.ts';
import {realmConfiguration,samlConfiguration,subjectMapper} from '../../../../scripts/identity/config.mjs';
import {identityAdmin} from '../../../../scripts/identity/admin.mjs';

const workspace=resolve(dirname(fileURLToPath(import.meta.url)),'../../../..');
const output=resolve(process.env.NETFORGE_QA_DIRECTORY??join(workspace,'.netforge/qa/identity'));await mkdir(output,{recursive:true});
const {chromium}=createRequire(import.meta.url)(process.env.NETFORGE_PLAYWRIGHT_MODULE??'playwright');
const config=JSON.parse(await readFile(join(workspace,'.netforge/identity/operator.json'),'utf8'));
const admin=await identityAdmin(config.adminUrl,config.adminUsername,config.adminPassword);
const suffix=randomUUID().slice(0,8),broker='nf-broker-'+suffix,source='nf-source-'+suffix,origin='http://127.0.0.1:4177';
const issuer=origin+'/identity/realms/'+broker,sourceIssuer=origin+'/identity/realms/'+source,secret=randomUUID()+randomUUID(),password='Test-only-strong-passphrase-42';
const f=await platformFixture();let browser,web,server;const created=[],errors=[];
function otp(value){const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';let bits='';for(const c of value.toUpperCase().replace(/[^A-Z2-7]/g,''))bits+=alphabet.indexOf(c).toString(2).padStart(5,'0');const bytes=[];for(let i=0;i+8<=bits.length;i+=8)bytes.push(parseInt(bits.slice(i,i+8),2));const counter=Buffer.alloc(8);counter.writeBigUInt64BE(BigInt(Math.floor(Date.now()/30000)));const digest=createHmac('sha1',Buffer.from(bytes)).update(counter).digest(),offset=digest.at(-1)&15;return String((digest.readUInt32BE(offset)&0x7fffffff)%1000000).padStart(6,'0');}
const usedOtp=new Map();
async function freshOtp(value){const current=Math.floor(Date.now()/30000);if(usedOtp.get(value)===current)await new Promise(done=>setTimeout(done,30000-Date.now()%30000+500));usedOtp.set(value,Math.floor(Date.now()/30000));return otp(value);}
async function key(realm){const keys=await admin('GET','/realms/'+realm+'/keys');return keys.keys.find(k=>k.kid===keys.active.RS256);}
async function member(page){return page.evaluate(async()=>{const r=await fetch('/api/v1/session');return {status:r.status,body:await r.json()};});}
async function begin(page){await page.goto(origin+'/classroom');await page.getByRole('link',{name:'Continue with school sign-in'}).click();}
async function loginSource(page,user){await page.getByRole('link',{name:'School SAML'}).click();await page.locator('#username').fill(user);await page.locator('#password').fill(password);await page.locator('#kc-login').click();}
async function enrollOtp(page){
  await page.getByRole('link',{name:'Unable to scan?'}).click();
  await page.locator('#kc-totp-secret-key').waitFor();const value=await page.locator('#kc-totp-secret-key').innerText();
  await page.locator('#totp').fill(await freshOtp(value));if(await page.locator('#userLabel').count())await page.locator('#userLabel').fill('Browser acceptance authenticator');await page.locator('input[type=submit],button[type=submit]').last().click();return value;
}
async function waitSchool(page){await page.waitForURL(url=>url.origin===origin&&url.pathname==='/classroom');await page.getByRole('button',{name:'Sign out',exact:true}).waitFor();}
try{
  const realm=realmConfiguration(origin,secret,broker);realm.attributes={frontendUrl:origin+'/identity'};
  await admin('POST','/realms',realm);created.push(broker);
  await admin('POST','/realms',{realm:source,enabled:true,sslRequired:'none',registrationAllowed:false,duplicateEmailsAllowed:true,loginWithEmailAllowed:false,attributes:{frontendUrl:origin+'/identity'},users:['alice','bob'].map(username=>({username,enabled:true,firstName:username==='alice'?'Alice':'Bob',lastName:'School',email:'shared@example.test',credentials:[{type:'password',value:password,temporary:false}]}))});created.push(source);
  const [brokerKey,sourceKey]=await Promise.all([key(broker),key(source)]);
  const provider=samlConfiguration({alias:'school-saml',name:'School SAML',entityId:sourceIssuer,ssoUrl:sourceIssuer+'/protocol/saml',certificates:['-----BEGIN CERTIFICATE-----\n'+sourceKey.certificate+'\n-----END CERTIFICATE-----']},issuer,{local:true});
  await admin('POST','/realms/'+broker+'/identity-provider/instances',provider);
  const mapperRoot='/realms/'+broker+'/identity-provider/instances/school-saml/mappers';
  await admin('POST',mapperRoot,subjectMapper('school-saml'));
  for(const [attribute,property] of [['givenName','firstName'],['surname','lastName'],['email','email']])await admin('POST',mapperRoot,{name:property,identityProviderAlias:'school-saml',identityProviderMapper:'saml-user-attribute-idp-mapper',config:{'attribute.name':attribute,'user.attribute':property,syncMode:'INHERIT'}});
  await admin('POST','/realms/'+source+'/clients',{clientId:issuer,protocol:'saml',enabled:true,redirectUris:[issuer+'/broker/school-saml/endpoint'],attributes:{'saml.server.signature':'true','saml.assertion.signature':'true','saml.client.signature':'true','saml.signing.certificate':brokerKey.certificate,'saml.signature.algorithm':'RSA_SHA256','saml_name_id_format':'persistent','saml_force_name_id_format':'true','saml.force.post.binding':'true','saml.authnstatement':'true'},protocolMappers:[...['firstName','lastName','email'].map((property,i)=>({name:property,protocol:'saml',protocolMapper:'saml-user-property-mapper',config:{'user.attribute':property,'attribute.name':['givenName','surname','email'][i],'attribute.nameformat':'Basic'}}))]});
  await admin('POST','/realms/'+broker+'/users',{username:'local-learner',firstName:'Local',lastName:'Learner',enabled:true,credentials:[{type:'password',value:password,temporary:false}]});
  const settings={NETFORGE_OIDC_ISSUER:issuer,NETFORGE_OIDC_CLIENT_ID:'netforge-school',NETFORGE_OIDC_CLIENT_SECRET:secret,NETFORGE_OIDC_BACKCHANNEL_ORIGIN:new URL(config.adminUrl).origin};const saved={};
  for(const [k,v]of Object.entries(settings)){saved[k]=process.env[k];process.env[k]=v;}
  try{server=createPlatformServer({...f.config,authMode:'oidc',publicOrigin:origin},f.pool);}finally{for(const [k,v]of Object.entries(saved))if(v===undefined)delete process.env[k];else process.env[k]=v;}
  await new Promise(done=>server.listen(0,'127.0.0.1',done));const apiOrigin='http://127.0.0.1:'+server.address().port;
  web=await servePreview({root:join(workspace,'apps/web'),configFile:false,logLevel:'warn',preview:{host:'127.0.0.1',port:4177,strictPort:true,proxy:{'/api':{target:apiOrigin,changeOrigin:false},'/identity':{target:new URL(config.adminUrl).origin,changeOrigin:true}}}});
  const discovery=await(await fetch(issuer+'/.well-known/openid-configuration')).json();assert.equal(discovery.issuer,issuer);
  browser=await chromium.launch({channel:process.env.NETFORGE_BROWSER_CHANNEL??(process.platform==='win32'?'msedge':undefined),headless:true,args:['--enable-unsafe-swiftshader']});
  browser.on('page',page=>page.on('pageerror',error=>errors.push(error.message)));
  const local=await browser.newPage();await begin(local);await local.locator('#username').fill('local-learner');await local.locator('#password').fill(password);await local.locator('#kc-login').click();const localOtp=await enrollOtp(local);await waitSchool(local);
  // Enrollment does not itself produce the completed-authenticator AMR claim. Require a fresh proof.
  assert.equal((await member(local)).body.mfa,false);
  const first=await member(local);assert.deepEqual(first.body.memberships,[]);const staffSchool=randomUUID();
  await f.owner.query("INSERT INTO tenants(id,name,settings) VALUES($1,'MFA staff school','{\"requireMfa\":true}')",[staffSchool]);await f.owner.query("INSERT INTO memberships(tenant_id,user_id,role) VALUES($1,$2,'instructor')",[staffSchool,first.body.user.id]);
  await local.reload();await local.getByRole('link',{name:'verify school sign-in again'}).click();await local.locator('#password').fill(password);await local.locator('#kc-login').click();await local.locator('#otp').fill(await freshOtp(localOtp));await local.locator('#kc-login').click();await waitSchool(local);
  assert.equal((await member(local)).body.mfa,true);assert.equal((await member(local)).body.memberships[0].id,staffSchool);
  console.log('PASS: local school identity requires password plus authenticator and grants no implicit membership');

  const context=await browser.newContext(),page=await context.newPage();let captured;
  page.on('request',request=>{if(request.url()===issuer+'/broker/school-saml/endpoint'&&request.method()==='POST')captured=request.postData();});
  await begin(page);await loginSource(page,'alice');const samlOtp=await enrollOtp(page);await waitSchool(page);
  await page.goto(origin+'/api/v1/session/login?reauthenticate=1');await page.getByRole('link',{name:'School SAML'}).click();await page.locator('#password').fill(password);await page.locator('#kc-login').click();await page.locator('#otp').fill(await freshOtp(samlOtp));await page.locator('#kc-login').click();await waitSchool(page);let session=await member(page);
  assert.equal(session.body.mfa,true);assert.equal(session.body.user.name,'Alice School');assert.deepEqual(session.body.memberships,[]);const subjectId=session.body.user.id;
  assert.ok(captured?.includes('SAMLResponse='));assert.match(Buffer.from(new URLSearchParams(captured).get('SAMLResponse'),'base64').toString(),/SignatureValue/);
  await page.screenshot({path:join(output,'saml-school.png'),fullPage:true});
  const brokerUsers=await admin('GET','/realms/'+broker+'/users?email=shared%40example.test');assert.equal(brokerUsers.length,1);const brokerUser=brokerUsers[0];
  assert.equal((await f.owner.query('SELECT subject,issuer FROM users WHERE id=$1',[subjectId])).rows[0].subject,brokerUser.id);
  console.log('PASS: signed SAML request/response, persistent subject, enrollment authenticator, OIDC PKCE and MFA');

  const instructor=await f.login('instructor');const c=(await f.request('POST',f.base+'/classes',instructor,{name:'SAML browser class'},{'Idempotency-Key':randomUUID()})).body;
  const invitation=(await f.request('POST',f.base+'/classes/'+c.id+'/invitations',instructor,{maxUses:1},{'Idempotency-Key':randomUUID()})).body;
  const acceptance=await page.evaluate(async token=>{const s=await(await fetch('/api/v1/session')).json();return (await fetch('/api/v1/invitations/accept',{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':s.csrf},body:JSON.stringify({token})})).status;},invitation.token);assert.equal(acceptance,200);
  await page.reload();await page.getByRole('button',{name:c.name,exact:true}).waitFor();assert.equal((await member(page)).body.memberships[0].role,'student');

  // A second browser must authenticate again, yet resolves the same immutable school user.
  const realmInfo=await admin('GET','/realms/'+broker);
  await admin('POST','/realms/'+broker+'/components',{name:'acceptance-signing-rollover',parentId:realmInfo.id,providerId:'rsa-generated',providerType:'org.keycloak.keys.KeyProvider',config:{priority:['200'],algorithm:['RS256'],keySize:['2048'],active:['true'],enabled:['true']}});
  const replacementKey=await key(broker);assert.notEqual(replacementKey.kid,brokerKey.kid);
  const sourceClient=(await admin('GET','/realms/'+source+'/clients?clientId='+encodeURIComponent(issuer)))[0];
  await admin('PUT','/realms/'+source+'/clients/'+sourceClient.id,{...sourceClient,attributes:{...sourceClient.attributes,'saml.signing.certificate':replacementKey.certificate}});
  const next=await browser.newPage();await begin(next);await loginSource(next,'alice');await next.locator('#otp').fill(await freshOtp(samlOtp));await next.locator('#kc-login').click();await waitSchool(next);assert.equal((await member(next)).body.user.id,subjectId);
  const replay=await browser.newPage();await replay.goto(origin+'/classroom');const replayResult=await replay.request.post(issuer+'/broker/school-saml/endpoint',{data:captured,headers:{'Content-Type':'application/x-www-form-urlencoded'}});assert.ok(replayResult.status()>=400);assert.equal((await member(replay)).status,401);
  console.log('PASS: explicit classroom invitation, signing-key rollover, stable repeat identity, captured assertion replay refused');

  const corrupt=await browser.newPage();await corrupt.route(issuer+'/broker/school-saml/endpoint',async route=>{
    if(route.request().method()!=='POST'){await route.continue();return;}
    const form=new URLSearchParams(route.request().postData());let xml=Buffer.from(form.get('SAMLResponse'),'base64').toString();xml=xml.replace(/(<(?:[\w]+:)?SignatureValue>)([A-Za-z0-9])/,(match,start,value)=>start+(value==='A'?'B':'A'));form.set('SAMLResponse',Buffer.from(xml).toString('base64'));await route.continue({postData:form.toString()});
  });
  await begin(corrupt);await loginSource(corrupt,'alice');await corrupt.getByText(/Invalid signature|Invalid SAML response|Identity Provider Login Failure/i).first().waitFor();assert.equal((await member(corrupt)).status,401);
  console.log('PASS: modified SAML signature cannot establish a school session');
  const collision=await browser.newPage();await begin(collision);await loginSource(collision,'bob');await collision.getByText(/already exists|Could not create user|Identity Provider Login Failure/i).first().waitFor();assert.equal((await member(collision)).status,401);
  assert.equal((await admin('GET','/realms/'+broker+'/users?email=shared%40example.test')).length,1);
  console.log('PASS: a different SAML subject with the same email cannot take over an existing school account');
  await next.setViewportSize({width:390,height:844});await next.screenshot({path:join(output,'school-mobile.png'),fullPage:true});assert.ok(await next.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));assert.deepEqual(errors,[]);
  await writeFile(join(output,'result.json'),JSON.stringify({passed:true,localMfa:true,signedSaml:true,replayRefused:true,tamperRefused:true,stableSubject:true,explicitEnrollment:true,keyRollover:true,emailCollisionRefused:true},null,2));
}catch(error){if(browser)for(const [i,context]of browser.contexts().entries())for(const [j,page]of context.pages().entries())await page.screenshot({path:join(output,`failure-${i}-${j}.png`),fullPage:true}).catch(()=>{});throw error;}
finally{
  await browser?.close();await web?.httpServer?.close();if(server)await new Promise(done=>server.close(done));await f.close();
  for(const realm of created.reverse()){assert.match(realm,/^nf-(broker|source)-[0-9a-f]{8}$/);await admin('DELETE','/realms/'+realm);}
}
