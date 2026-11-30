import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {describe,it,expect} from 'vitest';
import {platformFixture} from './platform-fixture.ts';
import {testProvider,closeServer} from './oidc-provider.ts';
import {createOidc} from '../src/oidc.ts';
import {errorResponse} from '../src/http.ts';

describe('broker backchannel with public signed identity',()=>{
  it('verifies public issuer via private discovery/token/JWKS without changing browser URLs or accepting foreign issuers',async()=>{
    const f=await platformFixture(),provider=await testProvider({publicIssuer:'https://school.example/identity/realms/netforge'});
    const config={...f.config,production:true,publicOrigin:'https://school.example'};
    let oidc=createOidc(f.pool,config,{issuer:provider.issuer,clientId:'school-client',clientSecret:'test-provider-secret',mfaAcr:[],backchannelOrigin:provider.transportOrigin});
    const server=createServer((req,res)=>{const url=new URL(req.url!,config.publicOrigin);void(url.pathname==='/login'?oidc.begin(res,'/classroom',url.searchParams.has('fresh')):oidc.finish(req,res,url)).catch(error=>errorResponse(res,error));});
    await new Promise<void>(done=>server.listen(0,'127.0.0.1',done));const base=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    async function signIn(code:string,fresh=false){
      const start=await fetch(base+'/login'+(fresh?'?fresh=1':''),{redirect:'manual'});expect(start.status).toBe(302);
      const target=new URL(start.headers.get('location')!);expect(target.origin).toBe('https://school.example');expect(target.searchParams.get('redirect_uri')).toBe('https://school.example/api/v1/session/callback');
      if(fresh){expect(target.searchParams.get('prompt')).toBe('login');expect(target.searchParams.get('max_age')).toBe('0');}
      const cookie=start.headers.getSetCookie()[0]!.split(';')[0]!;provider.register(code,target);
      return fetch(base+'/callback?'+new URLSearchParams({state:target.searchParams.get('state')!,code}),{redirect:'manual',headers:{Cookie:cookie}});
    }
    try{
      const development=await f.login('administrator');f.config.authMode='oidc';
      expect((await f.request('GET','/api/v1/session',development)).status).toBe(401);f.config.authMode='development';
      expect((await signIn('good')).status).toBe(303);
      expect((await f.pool.query('SELECT issuer FROM users WHERE subject=$1',['stable-provider-subject'])).rows).toEqual([{issuer:provider.issuer}]);
      provider.setMode('issuer');expect((await signIn('bad')).status).toBe(401);
      provider.setMode('stale-auth');expect((await signIn('stale-ordinary')).status).toBe(303);expect((await signIn('stale-fresh',true)).status).toBe(401);
      provider.setMode('valid');expect((await signIn('fresh',true)).status).toBe(303);
      provider.setMode('foreign-endpoint');oidc=createOidc(f.pool,config,{issuer:provider.issuer,clientId:'school-client',clientSecret:'test-provider-secret',mfaAcr:[],backchannelOrigin:provider.transportOrigin});
      expect((await fetch(base+'/login',{redirect:'manual'})).status).toBe(502);
    }finally{await closeServer(server);await provider.close();await f.close();}
  });
});
