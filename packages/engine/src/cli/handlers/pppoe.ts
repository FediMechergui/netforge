import type { CommandHandler } from '../../contracts/cli.js';
import type { PppoeSessionRow } from '../../contracts/tables.js';
import { poolRange } from '../../protocols/pppoe/config.js';
import { PPPOE_HANDLERS as H } from '../grammar/pppoe.js';
import { interfaceLine, outcomeOf, selectedInterface } from './common.js';

const dialerMessage = '% Select a Dialer interface.';
const accessMessage = '% Select a Virtual-Access interface.';
export const pppoeHandlers: Readonly<Record<string,CommandHandler>> = {
  [H.accessPool]: (ctx,a,no) => {
    if (!a.name) return {error:'% Supply the pool name.'};
    if (!no && (!a.first || !a.last || !poolRange(a.first,a.last))) return {error:'% Use a range of 1 to 256 consecutive unicast addresses.'};
    return outcomeOf(ctx.config(['ip','local','pool',a.name,...(no ? [] : [a.first!,a.last!])],no));
  },
  [H.accessService]: (ctx,a,no) => outcomeOf(ctx.config(['pppoe','service-name',...(no ? [] : [a.name!])],no)),
  [H.accessClient]: (ctx,a,no) => {
    const parent = selectedInterface(ctx);
    if (!no && parent && interfaceLine(ctx,parent,['pppoe-server','bind'])) {
      return {error:'% Remove the server binding from this Ethernet port first.'};
    }
    return outcomeOf(ctx.config(['pppoe-client','dial-pool-number',...(no ? [] : [a.number!])],no));
  },
  [H.accessNumber]: (ctx,a,no) => {
    if (!selectedInterface(ctx)?.startsWith('Dialer')) return {error:dialerMessage};
    return outcomeOf(ctx.config(['dialer','pool',...(no ? [] : [a.number!])],no));
  },
  [H.accessAddress]: (ctx,_a,no) => {
    if (!selectedInterface(ctx)?.startsWith('Dialer')) return {error:dialerMessage};
    return outcomeOf(ctx.config(['ip','address','negotiated'],no));
  },
  [H.accessPeer]: (ctx,a,no) => {
    if (!selectedInterface(ctx)?.startsWith('Virtual-Access')) return {error:accessMessage};
    return outcomeOf(ctx.config(['peer','default','ip','address','pool',...(no ? [] : [a.name!])],no));
  },
  [H.accessBind]: (ctx,a,no) => {
    if (!a.iface?.startsWith('Virtual-Access')) return {error:accessMessage};
    const parent = selectedInterface(ctx);
    if (!no && parent && interfaceLine(ctx,parent,['pppoe-client','dial-pool-number'])) {
      return {error:'% Remove the client binding from this Ethernet port first.'};
    }
    return outcomeOf(ctx.config(['pppoe-server','bind',a.iface],no));
  },
  [H.accessShow]: ctx => {
    const rows = ctx.tables.get<PppoeSessionRow>('pppoe-sessions')?.rows() ?? [];
    if (!rows.length) return {output:'No configured PPPoE circuits. Check the pool and Ethernet binding.'};
    return {output:rows.map(r => [
      r.iface + ' via ' + r.port + '  ' + r.role + '  ' + r.state + '  MTU ' + r.mtu,
      '  Service ' + (r.service || 'any') + '  AC ' + (r.acName ?? '-') + '  Requests ' + r.attempts,
      '  Session ' + (r.sessionId ?? '-') + '  Peer MAC ' + (r.peerMac ?? '-'),
      '  Local IP ' + (r.localAddress ?? '-') + '  Peer IP ' + (r.peerAddress ?? '-'),
      ...(r.reason ? ['  ' + r.reason] : []),
    ].join('\n')).join('\n')};
  },
  [H.accessReset]: (ctx,a) => {
    if (!ctx.tables.get<PppoeSessionRow>('pppoe-sessions')?.get(a.iface!)) return {error:'% No circuit on this interface.'};
    ctx.request('ppp',{kind:'pppoe.reset',iface:a.iface!});
    return {output:'Reset requested for ' + a.iface + '.'};
  },
};
