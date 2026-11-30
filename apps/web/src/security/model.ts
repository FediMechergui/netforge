import type {EndpointEvent,EndpointFile,EndpointPolicy,EndpointProcess,EndpointService,EndpointSocket,EndpointUser,EndpointView,RangeView} from '@netforge/engine/contracts';

/** Learner-facing projection. File contents, threat markers and other actors' range evidence are never included. */
export interface EndpointDesktopView {
  device:string;at:number;os:'linux'|'windows';hostname:string;powered:boolean;principal:string;
  users:readonly Pick<EndpointUser,'id'|'name'|'administrator'|'disabled'>[];
  files:readonly Omit<EndpointFile,'content'|'threat'>[];
  processes:readonly EndpointProcess[];sockets:readonly EndpointSocket[];services:readonly EndpointService[];
  policy:EndpointPolicy;events:readonly EndpointEvent[];droppedEvents:number;pendingJobs:EndpointView['pendingJobs'];
  range?:{actor:string;source:string;scopeVersion:number;purpose:string;view:RangeView};
}

export const endpointArgument=(value:string):string=>'"'+value.replace(/"/g,'\\"')+'"';
export function processDepth(process:EndpointProcess,all:readonly EndpointProcess[]):number{
  const seen=new Set([process.pid]);let parent=process.parent,depth=0;
  while(parent!==null&&depth<12){const next=all.find(p=>p.pid===parent);if(!next||seen.has(next.pid))break;seen.add(next.pid);depth++;parent=next.parent;}
  return depth;
}
