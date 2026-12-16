import {endpointParent,endpointPermission,parseSecurityCommand,type Simulation,type SecurityCommand,type SecurityCommandResult} from '@netforge/engine';
import type {EndpointDesktopView} from '../../security/model';
import { endpointArgument } from '../../security/model';

/** The GUI always uses the published learner actor. Instructor controls have a separate authorized classroom path. */
export function createWorkerSecurity(simulation:()=>Simulation){
  return {
    desktop(device:string,requestedPrincipal?:string):EndpointDesktopView|undefined{
      const sim=simulation(),state=sim.endpointState(device);if(!state)return undefined;
      const scope=sim.securityScope(),actor=scope?.actors.find(a=>a.id===scope.learnerActor),target=scope?.targets.find(t=>t.device===device);
      if(scope&&(!actor||!target?.principals[actor.id]))return undefined;
      const principal=scope?target!.principals[actor!.id]!:requestedPrincipal??state.fixture.users.find(u=>!u.disabled&&!u.administrator)?.id??state.fixture.users.find(u=>!u.disabled)?.id;
      if(!principal)throw new Error('All accounts on this endpoint are disabled. Restore the exercise to recover an account.');
      if(scope&&requestedPrincipal!==undefined&&requestedPrincipal!==principal)throw new Error('Use the endpoint identity assigned by this exercise.');
      const user=state.fixture.users.find(u=>u.id===principal&&!u.disabled);if(!user)throw new Error('This endpoint account is unavailable.');
      const files=state.fixture.files.filter(file=>{
        let parent=endpointParent(file.path,state.fixture.os);
        if(parent===null)return endpointPermission(state.fixture.policy,user,file,'read',state.at)===null;
        let first=true;while(parent!==null){const directory=state.fixture.files.find(f=>f.path===parent);if(!directory||endpointPermission(state.fixture.policy,user,directory,'execute',state.at)!==null||first&&endpointPermission(state.fixture.policy,user,directory,'read',state.at)!==null)return false;first=false;parent=endpointParent(parent,state.fixture.os);}return true;
      }).map(({content,threat,...file})=>file);
      const events=state.events.filter(event=>user.administrator||event.actor===user.id||event.actor==='system');
      const view:EndpointDesktopView={device,at:state.at,os:state.fixture.os,hostname:state.fixture.hostname,powered:state.powered,principal,
        users:state.fixture.users.filter(u=>!scope||u.id===principal).map(({id,name,administrator,disabled})=>({id,name,administrator,disabled})),
        files,processes:state.processes,sockets:state.sockets,services:state.fixture.services,policy:state.fixture.policy,events:events.slice(-200),droppedEvents:state.droppedEvents+Math.max(0,events.length-200),pendingJobs:state.pendingJobs};
      if(scope&&actor)view.range={actor:actor.id,source:actor.devices[0]!,scopeVersion:scope.scopeVersion,purpose:scope.purpose,view:sim.rangeState(actor.id)!};
      return view;
    },
    downloadEvidence(device: string, principal: string, path: string): string {
      const view = this.desktop(device, principal);
      if (!view?.files.some(file => file.path === path && file.kind === 'file' && !file.quarantined)) {
        throw new Error('The evidence file is unavailable to this account.');
      }
      const command = 'evidence verify ' + endpointArgument(path);
      const result = this.command(view.range
        ? { kind: 'range.start', actor: view.range.actor, family: 'endpoint-command', source: view.range.source, target: device, input: { command } }
        : { kind: 'endpoint-command', device, principal: view.principal, command });
      if (!result.ok) throw new Error(result.reason ?? result.output ?? 'Evidence verification failed.');
      // Verification used the learner's normal, audited command. The full package can exceed the retained terminal excerpt.
      const file = simulation().endpointState(device)?.fixture.files.find(item => item.path === path);
      if (!file) throw new Error('The verified evidence file is unavailable.');
      return file.content;
    },
    command(input:SecurityCommand):SecurityCommandResult{
      const sim=simulation(),request=parseSecurityCommand(input),scope=sim.securityScope();
      if(scope){if(request.kind==='endpoint-command'||request.actor!==scope.learnerActor||request.kind==='range.pause')throw new Error('Use the learner actor assigned by this exercise.');}
      else if(request.kind!=='endpoint-command')throw new Error('No range is loaded.');
      const result=sim.securityCommand(request);
      if(result.action!==undefined&&scope){
        const view=sim.rangeState(scope.learnerActor)!,action=view.actions.find(a=>a.id===result.action),records=view.evidence.filter(item=>item.action===result.action);
        const output=records.at(-1)?.kind==='incident-part'?records.map(item=>item.message).join(''):records.at(-1)?.message;
        return {...result,ok:action?.status!=='failed',...(output!==undefined?{output}:{}),...(action?.status==='failed'?{reason:action.reason}:{})};
      }
      return result;
    },
  };
}
