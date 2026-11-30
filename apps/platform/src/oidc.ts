import { randomUUID, createHash } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type pg from 'pg';
import { createRemoteJWKSet, customFetch, jwtVerify, type JWTPayload } from 'jose';
import { z } from 'zod';
import type { PlatformConfig } from './config.ts';
import { isLoopback } from './config.ts';
import { transaction } from './db.ts';
import { ApiError } from './errors.ts';
import { cookies, createSession, newToken, sessionHash } from './sessions.ts';

export interface OidcSettings { issuer:string; clientId:string; clientSecret:string; mfaAcr:string[]; backchannelOrigin?:string }
const discoverySchema=z.object({issuer:z.string().url(),authorization_endpoint:z.string().url(),token_endpoint:z.string().url(),jwks_uri:z.string().url()});
type Discovery=z.infer<typeof discoverySchema>;

export function oidcSettings(config:PlatformConfig,env:NodeJS.ProcessEnv=process.env):OidcSettings|undefined {
  if(config.authMode!=='oidc')return undefined;
  const issuer=env.NETFORGE_OIDC_ISSUER,clientId=env.NETFORGE_OIDC_CLIENT_ID,clientSecret=env.NETFORGE_OIDC_CLIENT_SECRET;
  if(!issuer || !clientId || !clientSecret)throw new Error('OIDC issuer, client ID and client secret are required.');
  const url=new URL(issuer);
  if(url.username || url.password || url.search || url.hash || (url.protocol!=='https:' && (config.production || !isLoopback(url.hostname))))throw new Error('OIDC requires HTTPS; local provider tests may use loopback HTTP.');
  const backchannelOrigin=env.NETFORGE_OIDC_BACKCHANNEL_ORIGIN||undefined;
  if(backchannelOrigin){
    const internal=new URL(backchannelOrigin);
    if(internal.origin!==backchannelOrigin || internal.username || internal.password ||
      (internal.protocol!=='https:' && backchannelOrigin!=='http://identity:8080' && (config.production || !isLoopback(internal.hostname))))throw new Error('OIDC backchannel must be an HTTPS origin, the private Compose identity service, or development loopback.');
  }
  return {issuer,clientId,clientSecret,mfaAcr:(env.NETFORGE_OIDC_MFA_ACR??'').split(',').filter(Boolean),...(backchannelOrigin?{backchannelOrigin}:{})};
}

/** Explicit transport override for the optional school broker. Identity and browser URLs stay public. */
export function oidcTransportUrl(endpoint:string,settings:OidcSettings):string {
  if(!settings.backchannelOrigin)return endpoint;
  const url=new URL(endpoint),issuer=new URL(settings.issuer);
  const prefix=issuer.pathname.replace(/\/$/,'');
  if(url.origin!==issuer.origin || !url.pathname.startsWith(prefix+'/') || url.username || url.password || url.hash)throw new ApiError(502,'identity_provider_metadata','The identity endpoint is outside the configured broker realm.');
  return settings.backchannelOrigin+url.pathname+url.search;
}

async function limitedJson(response:Response):Promise<unknown> {
  if(!response.ok || !response.body)throw new ApiError(502,'identity_provider_unavailable','The identity provider is unavailable. Try signing in again.');
  const reader=response.body.getReader(),chunks:Uint8Array[]=[];let size=0;
  try{
    for(;;){const chunk=await reader.read();if(chunk.done)break;size+=chunk.value.byteLength;if(size>128*1024)throw new Error('Provider response too large');chunks.push(chunk.value);}
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  }catch{await reader.cancel().catch(()=>{});throw new ApiError(502,'identity_provider_response','The identity provider returned an invalid response.');}
}

export function validateIdentityClaims(payload:JWTPayload,settings:OidcSettings,nonce:string,minAuthTime?:number):{subject:string;name:string;mfa:boolean} {
  if(payload.nonce!==nonce || typeof payload.sub!=='string' || payload.sub.length<1 || payload.sub.length>255 || !payload.exp || !payload.iat)throw new ApiError(401,'identity_token_refused','The sign-in response is invalid. Start again.');
  if((Array.isArray(payload.aud) && payload.aud.length>1 && payload.azp!==settings.clientId) || (payload.azp!==undefined && payload.azp!==settings.clientId))throw new ApiError(401,'identity_token_refused','The sign-in response is intended for another client.');
  if(minAuthTime!==undefined && (typeof payload.auth_time!=='number'||!Number.isSafeInteger(payload.auth_time)||payload.auth_time<minAuthTime||payload.auth_time>Math.floor(Date.now()/1000)+5))throw new ApiError(401,'identity_token_refused','The identity provider did not confirm a recent authentication. Start again.');
  const mfa=Array.isArray(payload.amr) && payload.amr.includes('mfa') || typeof payload.acr==='string' && settings.mfaAcr.includes(payload.acr);
  return {subject:payload.sub,name:(typeof payload.name==='string' && payload.name.trim() ? payload.name.trim() : 'School member').slice(0,160),mfa};
}

export function createOidc(pool:pg.Pool,config:PlatformConfig,settings:OidcSettings){
  let cached:{until:number;data:Discovery}|undefined;
  let keys:ReturnType<typeof createRemoteJWKSet>|undefined;
  let keysUri='';
  const callback=`${config.publicOrigin}/api/v1/session/callback`;
  const cookieName=config.publicOrigin.startsWith('https:')?'__Host-netforge-login':'netforge-login';
  const cookie=(value:string,age:number)=>`${cookieName}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${config.publicOrigin.startsWith('https:')?'; Secure':''}`;
  const metadata=async():Promise<Discovery>=>{
    if(cached && cached.until>Date.now())return cached.data;
    const response=await fetch(oidcTransportUrl(`${settings.issuer.replace(/\/$/,'')}/.well-known/openid-configuration`,settings),{redirect:'error',signal:AbortSignal.timeout(5000)});
    const parsed=discoverySchema.safeParse(await limitedJson(response));
    if(!parsed.success || parsed.data.issuer!==settings.issuer)throw new ApiError(502,'identity_provider_metadata','The configured identity provider could not be verified.');
    for(const endpoint of [parsed.data.authorization_endpoint,parsed.data.token_endpoint,parsed.data.jwks_uri]){
      const url=new URL(endpoint);
      if(url.username || url.password || url.hash || (url.protocol!=='https:' && (config.production || !isLoopback(url.hostname))))throw new ApiError(502,'identity_provider_metadata','An identity provider endpoint is invalid.');
      oidcTransportUrl(endpoint,settings);
    }
    cached={until:Date.now()+300_000,data:parsed.data};
    return parsed.data;
  };
  return {
    async begin(response:ServerResponse,returnPath='/classroom',reauthenticate=false):Promise<void>{
      if(!/^\/[A-Za-z0-9/_-]*$/.test(returnPath) || returnPath.startsWith('//'))throw new ApiError(400,'invalid_return_path','Choose a local return path.');
      const meta=await metadata(),state=newToken(),nonce=newToken(),verifier=newToken(),browser=newToken();
      await pool.query('INSERT INTO oidc_states(state_hash,nonce,verifier,issuer,return_path,browser_hash,expires_at,reauthenticate) VALUES($1,$2,$3,$4,$5,$6,now()+interval \'5 minutes\',$7)',
        [sessionHash(state),nonce,verifier,settings.issuer,returnPath,sessionHash(browser),reauthenticate]);
      const url=new URL(meta.authorization_endpoint);
      for(const [key,value] of Object.entries({response_type:'code',client_id:settings.clientId,redirect_uri:callback,scope:'openid profile',state,nonce,code_challenge:createHash('sha256').update(verifier).digest('base64url'),code_challenge_method:'S256',max_age:reauthenticate?'0':'28800',...(reauthenticate?{prompt:'login'}:{})}))url.searchParams.set(key,value);
      response.writeHead(302,{Location:url.href,'Set-Cookie':cookie(browser,300),'Cache-Control':'no-store','Referrer-Policy':'no-referrer'});response.end();
    },
    async finish(request:IncomingMessage,response:ServerResponse,url:URL):Promise<void>{
      const state=url.searchParams.get('state'),code=url.searchParams.get('code'),browser=cookies(request).get(cookieName);
      if(!state || !code || code.length>8192 || !browser || !/^[A-Za-z0-9_-]{43}$/.test(state))throw new ApiError(401,'login_state_refused','This sign-in attempt is missing or expired. Start again.');
      const attempt=await pool.query<{nonce:string;verifier:string;return_path:string;reauthenticate:boolean;requested_at:Date}>(
        `UPDATE oidc_states SET consumed_at=now() WHERE state_hash=$1 AND browser_hash=$2 AND issuer=$3
         AND consumed_at IS NULL AND expires_at>now() RETURNING nonce,verifier,return_path,reauthenticate,requested_at`,[sessionHash(state),sessionHash(browser),settings.issuer]);
      const row=attempt.rows[0];
      if(!row)throw new ApiError(401,'login_state_refused','This sign-in attempt was already used or expired. Start again.');
      const meta=await metadata();
      const credentials=Buffer.from(`${encodeURIComponent(settings.clientId)}:${encodeURIComponent(settings.clientSecret)}`).toString('base64');
      const tokenResponse=await fetch(oidcTransportUrl(meta.token_endpoint,settings),{method:'POST',redirect:'error',signal:AbortSignal.timeout(5000),headers:{'Content-Type':'application/x-www-form-urlencoded',Authorization:`Basic ${credentials}`},body:new URLSearchParams({grant_type:'authorization_code',code,redirect_uri:callback,code_verifier:row.verifier})});
      const tokens=z.object({id_token:z.string().max(32000)}).safeParse(await limitedJson(tokenResponse));
      if(!tokens.success)throw new ApiError(401,'identity_token_refused','The provider did not return a valid identity token.');
      if(!keys || keysUri!==meta.jwks_uri){keysUri=meta.jwks_uri;keys=createRemoteJWKSet(new URL(keysUri),{timeoutDuration:5000,cooldownDuration:1000,cacheMaxAge:300_000,[customFetch]:(url,options)=>fetch(oidcTransportUrl(url,settings),{...options,redirect:'error'})});}
      let identity:ReturnType<typeof validateIdentityClaims>;
      try{
        const {payload}=await jwtVerify(tokens.data.id_token,keys,{issuer:settings.issuer,audience:settings.clientId,algorithms:['RS256','PS256','ES256'],clockTolerance:5,maxTokenAge:'5m'});
        identity=validateIdentityClaims(payload,settings,row.nonce,Math.floor((row.reauthenticate?row.requested_at.getTime():Date.now()-28800_000)/1000)-5);
      }catch{throw new ApiError(401,'identity_token_refused','The sign-in response failed validation. Start again.');}
      await transaction(pool,async tx=>{
        const account=await tx.query<{id:string}>(`INSERT INTO users(id,issuer,subject,display_name) VALUES($1,$2,$3,$4)
          ON CONFLICT(issuer,subject) DO UPDATE SET display_name=excluded.display_name RETURNING id`,[randomUUID(),settings.issuer,identity.subject,identity.name]);
        await createSession(tx,response,config,account.rows[0]!.id,identity.mfa);
      });
      const session=response.getHeader('Set-Cookie');
      response.setHeader('Set-Cookie',[...(Array.isArray(session)?session:session?[String(session)]:[]),cookie('',0)]);
      response.writeHead(303,{Location:row.return_path,'Cache-Control':'no-store','Referrer-Policy':'no-referrer'});response.end();
    },
  };
}
