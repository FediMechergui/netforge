/** Connects bounded endpoint/range state to one simulation world's clock and power lifecycle. */
import type {SimTime} from '../contracts/time.js';
import type {PersistedEndpoint,SecurityCommand,SecurityCommandResult,TopologySecurity} from '../contracts/security.js';
import {SecurityEndpoint} from './endpoint.js';
import {EndpointShell} from './endpoint-shell.js';
import {SecurityRange} from './range.js';
import {endpointCommandDriver} from './range-endpoints.js';
import {parsePersistedEndpoint,MAX_SECURITY_ENDPOINTS,MAX_SECURITY_FIXTURE_CHARS} from './topology.js';

export class SecurityWorld {
  readonly endpoints=new Map<string,SecurityEndpoint>();
  range:SecurityRange|undefined;
  private at:SimTime;
  constructor(at:SimTime=0){this.at=at;}
  get active():boolean{return this.endpoints.size>0||this.range!==undefined;}
  prepare(value:PersistedEndpoint,power:boolean):SecurityEndpoint{
    if(this.endpoints.size>=MAX_SECURITY_ENDPOINTS)throw new Error(`A security world supports at most ${MAX_SECURITY_ENDPOINTS} endpoints.`);
    const parsed=parsePersistedEndpoint(value),endpoint=parsed.format==='netforge.endpoint-state/1'?SecurityEndpoint.fromCheckpoint(parsed):new SecurityEndpoint(parsed,this.at);
    if([...this.endpoints.values()].reduce((sum,e)=>sum+e.fixtureSize,endpoint.fixtureSize)>MAX_SECURITY_FIXTURE_CHARS)throw new Error('The shared endpoint storage budget is full.');
    if(parsed.format==='netforge.endpoint-state/1'){
      if(parsed.at!==this.at||parsed.powered!==power)throw new Error('Endpoint checkpoint clock and power must match the world.');
    }else endpoint.setDevicePower(power);
    return endpoint;
  }
  attach(id:string,endpoint:SecurityEndpoint):void{
    this.endpoints.set(id,endpoint);
    endpoint.setFixtureAdmission(characters=>[...this.endpoints].reduce((sum,[key,value])=>sum+(key===id?0:value.fixtureSize),characters)<=MAX_SECURITY_FIXTURE_CHARS);
  }
  loadRange(state:TopologySecurity['range'],devices:readonly string[]):void{
    if(state===undefined)return;
    const drivers=[endpointCommandDriver(this.endpoints)];
    this.range=state.format==='netforge.range-state/1'?SecurityRange.fromCheckpoint(state,devices,drivers):new SecurityRange(state,devices,drivers,this.at);
  }
  /** Reads and facade calls may update the clock, but never dispatch a queued event. */
  syncClock(at:SimTime):void{for(const endpoint of this.endpoints.values())endpoint.syncClock(at);this.range?.syncClock(at);this.at=at;}
  nextWakeAt():SimTime|undefined{
    const times=[...this.endpoints.values()].map(e=>e.nextWakeAt());times.push(this.range?.nextWakeAt());
    const defined=times.filter((t):t is SimTime=>t!==undefined);return defined.length?Math.min(...defined):undefined;
  }
  /** Called only by a securityWake scheduler event. Endpoint jobs precede range actions at a shared instant. */
  dispatch(at:SimTime):void{
    for(const endpoint of this.endpoints.values())endpoint.advance(at);
    this.range?.advance(at);this.at=at;
  }
  power(id:string,on:boolean):void{this.endpoints.get(id)?.setDevicePower(on);if(!on)this.range?.cancelDevice(id);}
  assertRemovable(id:string):void{
    if(this.range&&(this.range.definition.actors.some(a=>a.devices.includes(id))||this.range.definition.targets.some(t=>t.device===id)))throw new Error('This device is part of the range scope. Load or reset the range before removing it.');
  }
  remove(id:string):void{this.power(id,false);this.endpoints.delete(id);}
  command(request:SecurityCommand):SecurityCommandResult{
    if(request.kind==='endpoint-command'){
      if(this.range)return {ok:false,reason:'Use the assigned range actor to access an endpoint in this exercise.'};
      const endpoint=this.endpoints.get(request.device);if(!endpoint)return {ok:false,reason:'This device has no security endpoint fixture.'};
      const shell=new EndpointShell(endpoint,request.principal,request.cwd),result=shell.execute(request.command);return {...result,cwd:shell.workingDirectory()};
    }
    const range=this.range;if(!range)return {ok:false,reason:'No security range is loaded.'};
    const result=request.kind==='range.accept'?range.acceptScope(request.actor,request.version,request.confirmation)
      :request.kind==='range.start'?range.start(request.actor,request.family,request.source,request.target,request.input)
      :request.kind==='range.cancel'?range.cancel(request.actor,request.action):range.setPaused(request.actor,request.paused);
    if(!result.ok)return result;
    if(typeof result.value!=='number')return {ok:true};
    const action=range.view(request.actor).actions.find(a=>a.id===result.value);
    return action?.cwd!==undefined?{ok:true,action:result.value,cwd:action.cwd}:{ok:true,action:result.value};
  }
  checkpoint():TopologySecurity|undefined{
    if(!this.active)return undefined;
    return this.range?{at:this.at,range:this.range.checkpoint()}:{at:this.at};
  }
  dispose():void{this.range?.dispose();for(const endpoint of this.endpoints.values())endpoint.setDevicePower(false);}
}
