import { createServer, type Server } from 'node:http';
import { createHash } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';

/** A real HTTP test provider: signed tokens, discovery, JWKS and a PKCE-checked code exchange. */
export async function testProvider(options:{publicIssuer?:string}={}){
  const pair=await generateKeyPair('RS256');
  const publicKey={...await exportJWK(pair.publicKey),kid:'test-key',alg:'RS256',use:'sig'};
  let issuer='',mode:'valid'|'audience'|'nonce'|'expired'|'issuer'|'foreign-endpoint'|'stale-auth'='valid';
  const prefix=options.publicIssuer?new URL(options.publicIssuer).pathname:'';
  const codes=new Map<string,{nonce:string;challenge:string}>();
  const server=createServer((request,response)=>{void(async()=>{
    const url=new URL(request.url!,issuer);
    response.setHeader('Content-Type','application/json');
    if(url.pathname===prefix+'/.well-known/openid-configuration'){
      response.end(JSON.stringify({issuer,authorization_endpoint:issuer+'/authorize',token_endpoint:mode==='foreign-endpoint'?'https://other.example/token':issuer+'/token',jwks_uri:issuer+'/keys'}));return;
    }
    if(url.pathname===prefix+'/keys'){response.end(JSON.stringify({keys:[publicKey]}));return;}
    if(url.pathname===prefix+'/token' && request.method==='POST'){
      let text='';for await(const chunk of request)text+=chunk;
      const form=new URLSearchParams(text),code=form.get('code')??'',entry=codes.get(code);codes.delete(code);
      const challenge=createHash('sha256').update(form.get('code_verifier')??'').digest('base64url');
      if(!entry || challenge!==entry.challenge || request.headers.authorization!=='Basic '+Buffer.from('school-client:test-provider-secret').toString('base64')){response.statusCode=400;response.end('{}');return;}
      const token=await new SignJWT({nonce:mode==='nonce'?'wrong':entry.nonce,auth_time:Math.floor(Date.now()/1000)-(mode==='stale-auth'?3600:0),name:'OIDC learner',amr:['pwd','mfa'],roles:['administrator'],email:'admin@example.test'})
        .setProtectedHeader({alg:'RS256',kid:'test-key'}).setSubject('stable-provider-subject')
        .setIssuer(mode==='issuer'?'https://wrong.example':issuer).setAudience(mode==='audience'?'wrong-client':'school-client')
        .setIssuedAt().setExpirationTime(mode==='expired'?Math.floor(Date.now()/1000)-120:'5m').sign(pair.privateKey);
      response.end(JSON.stringify({id_token:token,access_token:'unused-test-access-token',token_type:'Bearer'}));return;
    }
    response.statusCode=404;response.end('{}');
  })().catch(()=>{response.statusCode=500;response.end('{}');});});
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const transportOrigin=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;issuer=options.publicIssuer??transportOrigin;
  return {issuer,transportOrigin,setMode(value:typeof mode){mode=value;},register(code:string,authorizationUrl:URL){codes.set(code,{nonce:authorizationUrl.searchParams.get('nonce')!,challenge:authorizationUrl.searchParams.get('code_challenge')!});},close:()=>closeServer(server)};
}

export const closeServer=(server:Server):Promise<void>=>new Promise(resolve=>server.close(()=>resolve()));
