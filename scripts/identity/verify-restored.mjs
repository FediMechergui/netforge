import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {readFile} from 'node:fs/promises';
import {createPrivateKey,createPublicKey,sign,verify,randomBytes} from 'node:crypto';

// Operator-only proof that the restored private signing identity matches currently published public keys.
const name=process.argv[2];if(!/^identity_restore_[0-9]+_[0-9a-f]{6}$/.test(name??''))throw new Error('Pass a separate identity restore database returned by school-backup.mjs.');
const config=JSON.parse(await readFile('.netforge/identity/operator.json','utf8'));
const jwks=await(await fetch(config.adminUrl+'/realms/netforge/protocol/openid-connect/certs',{signal:AbortSignal.timeout(10000)})).json();
const sql="SELECT json_agg(json_build_object('key',p.value,'certificate',k.value)) FROM component c JOIN realm r ON r.id=c.realm_id JOIN component_config p ON p.component_id=c.id AND p.name='privateKey' JOIN component_config k ON k.component_id=c.id AND k.name='certificate' WHERE r.name='netforge' AND c.provider_id='rsa-generated'";
const {stdout}=await promisify(execFile)('docker',['compose','--env-file','.netforge/identity/identity.env','-f','compose.yaml','-f','compose.identity.yaml','exec','-T','identity-db','psql','-U','identity','-d',name,'-Atq','-v','ON_ERROR_STOP=1','-c',sql],{windowsHide:true,maxBuffer:1024*1024});
const keys=JSON.parse(stdout);let count=0;
for(const entry of keys){
  const published=jwks.keys.find(key=>key.x5c?.[0]===entry.certificate&&key.use==='sig');if(!published)continue;
  let privateKey;try{privateKey=createPrivateKey({key:Buffer.from(entry.key,'base64'),format:'der',type:'pkcs8'});}catch{privateKey=createPrivateKey({key:Buffer.from(entry.key,'base64'),format:'der',type:'pkcs1'});}const publicKey=createPublicKey({key:published,format:'jwk'});
  const challenge=randomBytes(64);if(!verify('sha256',challenge,publicKey,sign('sha256',challenge,privateKey)))throw new Error('Restored identity signing key does not match the original public identity.');count++;
}
if(count<1)throw new Error('No restored school signing key matched the original public identity.');
console.log('PASS: restored private school signing identity verifies against the original published public key ('+count+' keys)');
