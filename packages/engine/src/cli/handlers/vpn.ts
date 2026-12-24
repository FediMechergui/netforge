import type {CommandHandler} from '../../contracts/cli.js';
import type {PortalCommand} from '../../contracts/process.js';
import {hostOk} from '../../protocols/remote-access/common.js';
import {VPN_HANDLERS as H} from '../grammar/vpn.js';
import {outcomeOf} from './common.js';

const badHost = {error:'% Specify a unicast IPv4 address.'};

export const vpnHandlers:Readonly<Record<string,CommandHandler>> = {
  [H.vpnState]:(ctx,a)=>outcomeOf(ctx.config(['service','vpn',a.state!],false,[])),
  [H.vpnUser]:(ctx,a)=>outcomeOf(ctx.config(['vpn','user',a.user!,a.code!,a.status!],false,[])),
  [H.vpnIdentity]:(ctx,a)=>outcomeOf(ctx.config(['vpn','identity',a.name!,a.issuer!,a.status!],false,[])),
  [H.vpnTrust]:(ctx,a)=>outcomeOf(ctx.config(['vpn','trust',a.name!,a.issuer!],false,[])),
  [H.vpnRoute]:(ctx,a)=>hostOk(a.host) ? outcomeOf(ctx.config(['vpn','route',a.host,a.route!],false,[])) : badHost,
  [H.vpnPublish]:(ctx,a)=>hostOk(a.host) ? outcomeOf(ctx.config(['vpn','publish',a.host,a.path!,a.action!],false,[])) : badHost,
  [H.vpnCommand]:(ctx,a)=>{
    const session = ctx.session.id;
    const cmd:PortalCommand = a.op === 'connect' ? {op:'connect',gateway:a.gateway!,user:a.user!,code:a.code!}
      : a.op === 'get' ? {op:'get',host:a.host!,path:a.path!} : {op:'disconnect'};
    ctx.block({process:'http-client',abort:{kind:'job.abort',session},label:'vpn'});
    ctx.request('http-client',{kind:'vpn.command',...cmd,token:'vpn:'+session+'@'+ctx.now,session});
    return {};
  },
  [H.vpnStatus]:(ctx)=>{
    const portal = ctx.processState('http-server')?.state.portal as {
      listening:boolean;connections:{user:string;peer:string}[];resources:{page:string;allow:boolean}[];
      users:{user:string;active:boolean}[];history:{peer:string;event:string}[];
    } | undefined;
    const client = ctx.processState('http-client')?.state.vpn as {
      state:string;gateway?:string;user?:string;reason?:string;routes:{host:string;route:string}[];trust?:{name:string;issuer:string};
    } | undefined;
    const lines = ['Web VPN (simulated TLS)'];
    if (portal) {
      lines.push(portal.listening ? 'Portal listening on TCP 443' : 'Portal stopped',
        ...portal.users.map(row=>row.user+' '+(row.active?'active':'revoked')),
        ...portal.resources.map(row=>row.page+' '+(row.allow?'allow':'deny')),
        ...portal.connections.map(row=>'Session '+row.user+' from '+row.peer),
        ...portal.history.slice(-4).map(row=>row.peer+' '+row.event));
    }
    if (client) {
      lines.push('Client '+client.state+(client.gateway ? ' '+client.gateway+' '+client.user : ''),
        ...client.routes.map(row=>row.host+' '+row.route));
      if (client.trust) lines.push('Trust '+client.trust.name+' from '+client.trust.issuer);
      if (client.reason) lines.push(client.reason);
    }
    if (!portal && !client) lines.push('No profile configured');
    return {output:lines.join('\n')};
  },
};
