import { describe,expect,it } from 'vitest';
import { readConfig } from '../src/config.ts';
import { validateIdentityClaims,oidcSettings,oidcTransportUrl } from '../src/oidc.ts';

describe('deployment boundaries',()=>{
  it('offers explicit local defaults and refuses public development identity',()=>{
    expect(readConfig({})).toMatchObject({authMode:'development',bind:'127.0.0.1',publicOrigin:'http://localhost:8080'});
    expect(()=>readConfig({NETFORGE_PUBLIC_ORIGIN:'http://school.example'})).toThrow('loopback');
    expect(()=>readConfig({NODE_ENV:'production',NETFORGE_AUTH_MODE:'development'})).toThrow('non-production');
  });
  it('requires HTTPS and a unique production database credential',()=>{
    expect(()=>readConfig({NODE_ENV:'production'})).toThrow('HTTPS');
    expect(()=>readConfig({NODE_ENV:'production',NETFORGE_PUBLIC_ORIGIN:'https://school.example'})).toThrow('unique database');
    expect(readConfig({NODE_ENV:'production',NETFORGE_PUBLIC_ORIGIN:'https://school.example',NETFORGE_DATABASE_URL:'postgres://netforge_app:K4vq7Yt6Vf3Rz9Mw8Pd5Nx2Ca1Bs0EhJ@db/netforge'}).authMode).toBe('oidc');
  });
  it('rejects misleading origins, invalid ports and connection schemes',()=>{
    for(const origin of ['http://localhost/path','http://user:secret@localhost','http://localhost?x=1','file:///'])expect(()=>readConfig({NETFORGE_PUBLIC_ORIGIN:origin})).toThrow();
    for(const port of ['NaN','0','65536','3.5'])expect(()=>readConfig({NETFORGE_API_PORT:port})).toThrow();
    expect(()=>readConfig({NETFORGE_DATABASE_URL:'http://localhost'})).toThrow('PostgreSQL');
  });
});

describe('optional broker transport',()=>{
  const config={...readConfig({}),authMode:'oidc' as const,production:true};
  const env={NETFORGE_OIDC_ISSUER:'https://school.example/identity/realms/netforge',NETFORGE_OIDC_CLIENT_ID:'netforge-school',NETFORGE_OIDC_CLIENT_SECRET:'private'};
  it('keeps public identity while limiting private transport to configured realm endpoints',()=>{
    const settings=oidcSettings(config,{...env,NETFORGE_OIDC_BACKCHANNEL_ORIGIN:'http://identity:8080'})!;
    expect(oidcTransportUrl(env.NETFORGE_OIDC_ISSUER+'/protocol/openid-connect/token',settings)).toBe('http://identity:8080/identity/realms/netforge/protocol/openid-connect/token');
    for(const endpoint of ['https://other.example/identity/realms/netforge/token','https://school.example/identity/realms/master/token','https://school.example/identity/realms/netforge2/token','https://school.example/identity/realms/netforge/../master/token'])expect(()=>oidcTransportUrl(endpoint,settings)).toThrow('outside');
    expect(oidcSettings(config,env)?.issuer).toBe(env.NETFORGE_OIDC_ISSUER);
  });
  it('refuses ambiguous origins, credentials and arbitrary private HTTP services',()=>{
    for(const origin of ['http://identity:8080/','http://identity:8080/path','http://db:5432','http://localhost:8080','https://user:secret@idp.example','file:///','https://idp.example?x=1'])expect(()=>oidcSettings(config,{...env,NETFORGE_OIDC_BACKCHANNEL_ORIGIN:origin})).toThrow();
    expect(oidcSettings({...config,production:false},{...env,NETFORGE_OIDC_BACKCHANNEL_ORIGIN:'http://127.0.0.1:8000'})?.backchannelOrigin).toBe('http://127.0.0.1:8000');
  });
});

describe('OIDC claim binding after cryptographic verification',()=>{
  const settings={issuer:'https://identity.example',clientId:'school-client',clientSecret:'fixture-secret',mfaAcr:['urn:school:mfa']};
  const payload={sub:'durable-subject',nonce:'nonce',exp:2_000_000_000,iat:1_999_999_900,aud:'school-client',name:'Learner',email:'teacher@example.test',roles:['administrator']};
  it('takes identity from subject, never email or claimed application roles',()=>{
    expect(validateIdentityClaims(payload,settings,'nonce')).toEqual({subject:'durable-subject',name:'Learner',mfa:false});
  });
  it('binds nonce and authorized party including multi-audience tokens',()=>{
    expect(()=>validateIdentityClaims(payload,settings,'other')).toThrow('invalid');
    expect(()=>validateIdentityClaims({...payload,aud:['school-client','other']},settings,'nonce')).toThrow('another client');
    expect(()=>validateIdentityClaims({...payload,azp:'other'},settings,'nonce')).toThrow('another client');
    expect(validateIdentityClaims({...payload,aud:['school-client','other'],azp:'school-client'},settings,'nonce').subject).toBe(payload.sub);
  });
  it('requires a provider-confirmed MFA method or explicitly configured assurance context',()=>{
    expect(validateIdentityClaims({...payload,amr:['pwd']},settings,'nonce').mfa).toBe(false);
    expect(validateIdentityClaims({...payload,amr:['pwd','mfa']},settings,'nonce').mfa).toBe(true);
    expect(validateIdentityClaims({...payload,acr:'urn:school:mfa'},settings,'nonce').mfa).toBe(true);
    expect(validateIdentityClaims({...payload,acr:'unknown'},settings,'nonce').mfa).toBe(false);
  });
  it('does not accept stale, missing, fractional or future authentication times for a fresh challenge',()=>{
    const now=Math.floor(Date.now()/1000);
    for(const auth_time of [undefined,now-60,now+60,now+0.5,'recent'])expect(()=>validateIdentityClaims({...payload,auth_time},settings,'nonce',now-5)).toThrow('recent authentication');
    expect(validateIdentityClaims({...payload,auth_time:now},settings,'nonce',now-5).subject).toBe(payload.sub);
  });
});
