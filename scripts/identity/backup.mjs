import {createHash,randomBytes} from 'node:crypto';
import {createReadStream,openSync,closeSync} from 'node:fs';
import {mkdir,readFile,writeFile,lstat} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {KEYCLOAK_IMAGE} from './config.mjs';

const names=['database.dump','operator.json','identity.env','netforge-realm.json'];
async function digest(path){const hash=createHash('sha256');for await(const data of createReadStream(path))hash.update(data);return hash.digest('hex');}
export async function backupIdentity(folder,docker){
  await mkdir(folder,{mode:0o700});
  const db=process.env.NETFORGE_IDENTITY_DATABASE_NAME??'identity';if(!/^[a-z][a-z0-9_]{0,62}$/.test(db))throw new Error('Invalid identity database.');
  const output=openSync(join(folder,'database.dump'),'wx',0o600);
  try{await docker(['exec','-T','identity-db','pg_dump','-U','identity','-d',db,'-Fc'],{output});}finally{closeSync(output);}
  const root=resolve('.netforge/identity');
  for(const [name,path]of [['operator.json','operator.json'],['identity.env','identity.env'],['netforge-realm.json','import/netforge-realm.json']])await writeFile(join(folder,name),await readFile(join(root,path)),{flag:'wx',mode:0o600});
  const files=[];for(const name of names)files.push({name,size:(await lstat(join(folder,name))).size,sha256:await digest(join(folder,name))});
  const manifest={format:'netforge.identity-backup/1',image:KEYCLOAK_IMAGE,database:db,files};
  await writeFile(join(folder,'backup.json'),JSON.stringify(manifest,null,2)+'\n',{flag:'wx',mode:0o600});
  return {manifestSha256:await digest(join(folder,'backup.json'))};
}
export async function verifyIdentity(folder,reference){
  if(!reference||!/^[0-9a-f]{64}$/.test(reference.manifestSha256)||await digest(join(folder,'backup.json'))!==reference.manifestSha256)throw new Error('Identity backup manifest integrity failed.');
  const manifest=JSON.parse(await readFile(join(folder,'backup.json'),'utf8'));
  if(manifest.format!=='netforge.identity-backup/1'||manifest.image!==KEYCLOAK_IMAGE||!Array.isArray(manifest.files)||manifest.files.length!==names.length||new Set(manifest.files.map(f=>f.name)).size!==names.length)throw new Error('Unsupported identity backup format or image.');
  for(const file of manifest.files){
    if(!names.includes(file.name)||!/^[0-9a-f]{64}$/.test(file.sha256))throw new Error('Invalid identity backup file.');
    const path=join(folder,file.name),stat=await lstat(path);
    if(!stat.isFile()||stat.isSymbolicLink()||stat.size!==file.size||await digest(path)!==file.sha256)throw new Error('Identity backup integrity failed.');
  }
  const operator=JSON.parse(await readFile(join(folder,'operator.json'),'utf8'));
  if(operator.format!=='netforge.identity/1')throw new Error('Invalid identity operator backup.');
  return manifest;
}
export async function restoreIdentity(folder,reference,docker){
  await verifyIdentity(folder,reference);
  const name='identity_restore_'+Date.now()+'_'+randomBytes(3).toString('hex');
  if(!/^identity_restore_[0-9]+_[0-9a-f]{6}$/.test(name))throw new Error('Invalid identity restore target.');
  await docker(['exec','-T','identity-db','createdb','-U','identity',name]);
  await docker(['exec','-T','identity-db','pg_restore','-U','identity','-d',name,'--no-owner','--single-transaction','--exit-on-error'],{input:join(folder,'database.dump')});
  const result=JSON.parse(await docker(['exec','-T','identity-db','psql','-U','identity','-d',name,'-Atq','-v','ON_ERROR_STOP=1','-c',"SELECT json_build_object('realms',(SELECT count(*) FROM realm),'users',(SELECT count(*) FROM user_entity),'federatedIdentities',(SELECT count(*) FROM federated_identity),'credentials',(SELECT count(*) FROM credential),'keys',(SELECT count(*) FROM component WHERE provider_type='org.keycloak.keys.KeyProvider'))"]));
  if(result.realms<2||result.keys<2)throw new Error('Restored identity realm/key inventory is incomplete.');
  // Secrets remain in the verified, private backup. Activation is an explicit deployment step.
  return {database:name,configuration:resolve(folder),...result};
}
