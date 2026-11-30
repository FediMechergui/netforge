import type { SimSnapshot,TraceEvent } from '../../../../packages/engine/src/index.js';

export function visibleEvent(event:TraceEvent,sessions:ReadonlyMap<string,string>):boolean {
  return !event.kind.startsWith('cli')||('session' in event&&sessions.has(String(event.session)));
}
export function visibleSnapshot<T extends SimSnapshot>(snapshot:T,sessions:ReadonlyMap<string,string>):T {
  return {...snapshot,sessions:snapshot.sessions.filter(session=>sessions.has(session.id))};
}
/** RPC results and streamed batches enforce the same console ownership boundary. */
export function visibleResult(method:string,result:unknown,sessions:ReadonlyMap<string,string>):unknown {
  if(['snapshot','stepEvent','stepTime','runToIdle','leaveReview'].includes(method)&&result&&typeof result==='object'&&'sessions' in result)return visibleSnapshot(result as SimSnapshot,sessions);
  if(['seek','stepToNext','runUntilStop'].includes(method)&&result&&typeof result==='object'&&'snapshot' in result){const value=result as {snapshot:SimSnapshot};return {...value,snapshot:visibleSnapshot(value.snapshot,sessions)};}
  if(method==='traceQuery'){const value=result as {events:{event:TraceEvent}[]};return {...value,events:value.events.filter(row=>visibleEvent(row.event,sessions))};}
  if(method==='timelineMarks')return (result as {event:TraceEvent}[]).filter(row=>visibleEvent(row.event,sessions));
  return result;
}
