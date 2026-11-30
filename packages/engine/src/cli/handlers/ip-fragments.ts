import type {CommandHandler} from '../../contracts/cli.js';
import {FRAGMENT_HANDLERS as H} from '../grammar/ip-fragments.js';
import {outcomeOf} from './common.js';
import {SEC} from '../../contracts/time.js';
import type {IpFragmentReceiver} from '../../protocols/ip-fragments.js';

function show(family:4|6):CommandHandler{return ctx=>{
  const state=ctx.processState(family===4?'ipv4':'ipv6');
  if(!state)return {error:`% This device has no IPv${family} stack.`};
  const view=state.state.reassembly as ReturnType<IpFragmentReceiver['snapshot']>;
  if(!view)return {output:`IPv${family} destination reassembly is disabled.\nSimulator control: ${family===4?'ip fragmentation':'ipv6 reassembly'}.`};
  const lines=[`IPv${family} destination reassembly (simulator)`,`Overlap policy: ${view.overlap}; buffered bytes: ${view.bufferBytes}`,`Completed: ${view.completed}; expired: ${view.expired}; dropped: ${view.dropped}; duplicates: ${view.duplicates}; overlaps: ${view.overlaps}`];
  if(!view.contexts.length)lines.push('No incomplete datagrams.');
  for(const row of view.contexts)lines.push(`${row.key}: ${row.bytes}/${row.length??'?'} bytes, ${row.fragments} fragments, first header ${row.first?'present':'missing'}, expires at ${row.expiresAt/SEC}s${row.blocked?`; discarded: ${row.blocked}`:''}`);
  return {output:lines.join('\n')};
};}
export const fragmentHandlers:Record<string,CommandHandler>={
  [H.configFragment4]:(ctx,_args,no)=>outcomeOf(ctx.config(['ip','fragmentation'],no,[])),
  [H.configFragmentOverlap]:(ctx,args,no)=>outcomeOf(ctx.config(['ip','fragmentation','overlap',...(no?[]:[args.policy!])],no,[])),
  [H.configReassembly6]:(ctx,_args,no)=>outcomeOf(ctx.config(['ipv6','reassembly'],no,[])),
  [H.showReassembly4]:show(4),[H.showReassembly6]:show(6),
};
