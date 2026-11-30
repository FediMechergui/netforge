import {randomBytes} from 'node:crypto';
import {mkdir,readFile,writeFile,rename} from 'node:fs/promises';
import {resolve,join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {realmConfiguration,schoolOrigin,samlConfiguration,subjectMapper,profileMappers} from './identity/config.mjs';
import {identityAdmin} from './identity/admin.mjs';
import {privateDirectory} from './identity/private-files.mjs';

const workspace=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const directory=join(workspace,'.netforge/identity'),privatePath=join(directory,'operator.json');
const [command,argument]=process.argv.slice(2);
function parsePrivate(value){try{return JSON.parse(value);}catch{throw new Error('Invalid JSON in an identity configuration file.');}}
async function privateWrite(path,data,exclusive=false){await writeFile(path,typeof data==='string'?data:JSON.stringify(data,null,2)+'\n',{flag:exclusive?'wx':'w',mode:0o600});}
function envText(config){return Object.entries({NETFORGE_PUBLIC_ORIGIN:config.origin,NETFORGE_IDENTITY_URL:config.origin+'/identity',NETFORGE_IDENTITY_DB_PASSWORD:config.databasePassword,NETFORGE_IDENTITY_ADMIN_PASSWORD:config.adminPassword,NETFORGE_OIDC_ISSUER:config.origin+'/identity/realms/netforge',NETFORGE_OIDC_CLIENT_ID:'netforge-school',NETFORGE_OIDC_CLIENT_SECRET:config.clientSecret,NETFORGE_OIDC_MFA_ACR:''}).map(([key,value])=>key+'='+value).join('\n')+'\n';}
async function save(config){
  // Generate replacements before switching the environment. Re-running sync-client-secret repairs an interrupted rotation.
  await privateWrite(privatePath+'.new',config);await rename(privatePath+'.new',privatePath);
  await privateWrite(join(directory,'identity.env.new'),envText(config));await rename(join(directory,'identity.env.new'),join(directory,'identity.env'));
  const path=join(directory,'import/netforge-realm.json');const realm=parsePrivate(await readFile(path,'utf8'));realm.clients.find(c=>c.clientId==='netforge-school').secret=config.clientSecret;await privateWrite(path,realm);
}
async function main(){
  if(command==='init'){
    const origin=schoolOrigin(argument??'http://localhost:8080');
    await mkdir(dirname(directory),{recursive:true});await privateDirectory(directory);
    await mkdir(join(directory,'import'),{mode:0o700});
    const secret=()=>randomBytes(36).toString('base64url');
    const config={format:'netforge.identity/1',origin,adminUrl:'http://127.0.0.1:18081/identity',adminUsername:'netforge-operator',adminPassword:secret(),databasePassword:secret(),clientSecret:secret()};
    await privateWrite(privatePath,config,true);await privateWrite(join(directory,'identity.env'),envText(config),true);
    await privateWrite(join(directory,'import/netforge-realm.json'),realmConfiguration(origin,config.clientSecret),true);
    console.log('Created protected identity configuration in .netforge/identity. No accounts or live authentication settings were changed.');return;
  }
  if(!['status','secure-operator','configure-saml','create-user','rotate-client-secret','sync-client-secret'].includes(command))throw new Error('Usage: node scripts/school-identity.mjs init [origin] | status | secure-operator | configure-saml file.json | create-user file.json | rotate-client-secret | sync-client-secret');
  const config=parsePrivate(await readFile(privatePath,'utf8'));
  if(config.format!=='netforge.identity/1')throw new Error('Unknown identity configuration format.');schoolOrigin(config.origin);
  const admin=await identityAdmin(config.adminUrl,config.adminUsername,config.adminPassword),root='/realms/netforge';
  if(command==='secure-operator'){
    if(config.adminUsername==='netforge-maintainer'){console.log('The permanent school identity operator is already configured.');return;}
    const pendingPath=join(directory,'operator-recovery.json');let pending;
    try{pending=parsePrivate(await readFile(pendingPath,'utf8'));}catch(error){if(error.code!=='ENOENT')throw error;pending={...config,adminUsername:'netforge-maintainer',adminPassword:randomBytes(36).toString('base64url')};await privateWrite(pendingPath,pending,true);}
    const users=await admin('GET','/realms/master/users?exact=true&username=netforge-maintainer');
    if(!users.length)await admin('POST','/realms/master/users',{username:pending.adminUsername,enabled:true,credentials:[{type:'password',value:pending.adminPassword,temporary:false}]});
    const user=(await admin('GET','/realms/master/users?exact=true&username=netforge-maintainer'))[0];
    // Existing accounts must prove possession of the saved recovery credential before receiving privileges.
    await identityAdmin(pending.adminUrl,pending.adminUsername,pending.adminPassword);
    const role=await admin('GET','/realms/master/roles/admin');await admin('POST','/realms/master/users/'+user.id+'/role-mappings/realm',[role]);
    const verified=await identityAdmin(pending.adminUrl,pending.adminUsername,pending.adminPassword);await verified('GET',root);
    const previous=await admin('GET','/realms/master/users?exact=true&username='+encodeURIComponent(config.adminUsername));
    await save(pending);
    for(const old of previous)if(old.id!==user.id)await verified('DELETE','/realms/master/users/'+old.id);
    console.log('Permanent identity operator verified; temporary bootstrap account removed. Credentials remain in protected local files.');return;
  }
  if(command==='status'){
    const realm=await admin('GET',root),providers=await admin('GET',root+'/identity-provider/instances');
    console.log(JSON.stringify({realm:realm.realm,enabled:realm.enabled,issuer:config.origin+'/identity/realms/netforge',providers:providers.map(p=>({alias:p.alias,enabled:p.enabled,protocol:p.providerId})),users:await admin('GET',root+'/users/count')},null,2));return;
  }
  if(command==='configure-saml'){
    if(!argument)throw new Error('Supply a reviewed SAML configuration JSON file.');
    const input=parsePrivate(await readFile(resolve(argument),'utf8'));
    const value=samlConfiguration(input,config.origin+'/identity/realms/netforge',{local:config.origin.startsWith('http:')});
    const path=root+'/identity-provider/instances/'+value.alias,existing=await admin('GET',path,undefined,{allowMissing:true});
    if(existing&&(existing.providerId!=='saml'||existing.config.idpEntityId!==value.config.idpEntityId||existing.config.principalType!=='SUBJECT'))throw new Error('Existing provider identity cannot be replaced. Use a new alias and explicitly migrate school memberships.');
    await admin(existing?'PUT':'POST',existing?path:root+'/identity-provider/instances',value);
    const mappers=await admin('GET',path+'/mappers'),desired=[subjectMapper(value.alias),...profileMappers(value.alias,input.profileAttributes)];
    for(const mapper of desired){const mapped=mappers.find(m=>m.name===mapper.name);await admin(mapped?'PUT':'POST',path+'/mappers'+(mapped?'/'+mapped.id:''),{...mapper,...(mapped?{id:mapped.id}:{})});}
    for(const mapper of mappers)if(['NetForge profile firstName','NetForge profile lastName','NetForge profile email'].includes(mapper.name)&&!desired.some(m=>m.name===mapper.name))await admin('DELETE',path+'/mappers/'+mapper.id);
    console.log('Configured signed SAML with persistent subject identity and school authenticator verification.');
    console.log('Export service-provider metadata: '+config.origin+'/identity/realms/netforge/broker/'+value.alias+'/endpoint/descriptor');return;
  }
  if(command==='create-user'){
    if(!argument)throw new Error('Supply a protected JSON file with username, password, firstName and lastName.');
    const input=parsePrivate(await readFile(resolve(argument),'utf8'));
    if(!Object.keys(input).every(k=>['username','password','firstName','lastName'].includes(k))||typeof input.username!=='string'||!/^[A-Za-z0-9_.-]{1,100}$/.test(input.username)||typeof input.password!=='string'||input.password.length<14||input.password.length>128||['firstName','lastName'].some(k=>typeof input[k]!=='string'||input[k].length<1||input[k].length>100))throw new Error('Supply a username, names and temporary password of 14–128 characters.');
    await admin('POST',root+'/users',{username:input.username,firstName:input.firstName,lastName:input.lastName,enabled:true,requiredActions:['UPDATE_PASSWORD','CONFIGURE_TOTP'],credentials:[{type:'password',value:input.password,temporary:true}]});
    const users=await admin('GET',root+'/users?exact=true&username='+encodeURIComponent(input.username));
    console.log(JSON.stringify({issuer:config.origin+'/identity/realms/netforge',subject:users[0].id,username:input.username,schoolMembership:'Not assigned; provision an administrator or issue a school invitation.'},null,2));return;
  }
  const clients=await admin('GET',root+'/clients?clientId=netforge-school');if(clients.length!==1)throw new Error('School OIDC client is missing or ambiguous.');
  const value=await admin(command==='rotate-client-secret'?'POST':'GET',root+'/clients/'+clients[0].id+'/client-secret');
  if(typeof value.value!=='string'||value.value.length<32)throw new Error('Provider returned an invalid client secret.');
  config.clientSecret=value.value;await save(config);console.log('Saved the current client secret privately. Recreate the API using the identity environment file.');
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
