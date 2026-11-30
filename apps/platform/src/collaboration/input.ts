import { z } from 'zod';
import { ApiError } from '../errors.ts';
import { parse,uuidSchema } from '../http.ts';
import {securityCommandSchema} from '../../../../packages/engine/src/security/command-schema.ts';

export const roomInput=z.discriminatedUnion('kind',[
  z.object({kind:z.literal('call'),id:uuidSchema,epoch:uuidSchema,method:z.string().min(1).max(80),args:z.array(z.unknown()).max(8)}).strict(),
  z.object({kind:z.literal('edit'),id:uuidSchema,epoch:uuidSchema,update:z.instanceof(Uint8Array)}).strict(),
  z.object({kind:z.literal('presence'),selected:z.string().max(1000).nullable(),cursor:z.object({x:z.number().finite().min(-1e6).max(1e6),y:z.number().finite().min(-1e6).max(1e6)}).strict().nullable()}).strict(),
  z.object({kind:z.literal('heartbeat')}).strict(),
]);
export type RoomInput=z.infer<typeof roomInput>;
export const readMethods=new Set(['snapshot','exportTopology','pdu','validateLink','cliCanOpen','cliComplete','cliHelp','aclLists','aclEvaluate','timelineBuckets','timelineMarks','traceQuery','captures','listCaptures','queryCapture','captureRecord','followStream','captureStats','exportCapture','listScenarios']);
export const deviceMethods=new Set(['renameDevice','moveDevice','setPower','insertModule','removeModule','setDeviceUi','configure','hostRequest','cliOpen']);
export const sessionMethods=new Set(['cliExec','cliComplete','cliHelp','cliInterrupt','cliClose','sendBreak']);
export const captureMethods=new Set(['stopCapture','removeCapture','queryCapture','captureRecord','followStream','captureStats','exportCapture']);
export const clockMethods=new Set(['play','pause','setRate','stepEvent','stepTime','runToIdle','stepToNext','runUntilStop','setPlaybackMode','setSimFilters','seek','leaveReview']);
export const observationMethods=new Set(['setWatchedDevices','setClockPolicy','setTimeTravelBudget']);
readMethods.add('endpointDesktop');
export const controlMethods=new Set(['save','lease','releaseLease','takeover','assignDevices','fault']);
const allowed=new Set([...readMethods,...deviceMethods,...sessionMethods,...captureMethods,...clockMethods,...observationMethods,...controlMethods,'addDevice','removeDevice','addLink','removeLink','setImpairments','setCanvasScale','startCapture','importCapture','checkLab','securityCommand']);
/** Budget before schema traversal: even an invalid collection cannot allocate an unbounded validation error tree. */
export function boundedInput(value:unknown,depth=0,budget={nodes:0}):void{
  if(++budget.nodes>12000||depth>24)throw new ApiError(413,'room_input_limit','This shared command is too complex.');
  if(value instanceof Uint8Array){if(value.length>6*1024*1024)throw new ApiError(413,'room_input_limit','A capture upload must fit within 6 MiB.');return;}
  if(Array.isArray(value)){if(value.length>4096)throw new ApiError(413,'room_input_limit','This shared command has too many values.');for(const item of value)boundedInput(item,depth+1,budget);}
  else if(value&&typeof value==='object'){for(const key in value)if(Object.hasOwn(value,key)){if(['__proto__','constructor','prototype'].includes(key))throw new ApiError(400,'room_input_key','Unsupported command field.');boundedInput((value as Record<string,unknown>)[key],depth+1,budget);}}
  else if(typeof value==='string'&&value.length>65536)throw new ApiError(413,'room_input_limit','A shared command field is too large.');
}
export function parseRoomInput(value:unknown){boundedInput(value);const parsed=parse(roomInput,value);if(parsed.kind==='call'&&!allowed.has(parsed.method))throw new ApiError(403,'room_method','This action is unavailable in a shared assignment. Return to your personal simulator to load other content.');return parsed;}
export function validateCall(method:string,args:unknown[]){
  if(method==='securityCommand')parse(z.tuple([securityCommandSchema]),args);
  if(method==='endpointDesktop')parse(z.tuple([z.string().min(1).max(100),z.string().min(1).max(100).optional()]),[args[0],args[1]]);
  if(['configure','cliExec','cliComplete','cliHelp'].includes(method)){
    if(method==='configure')parse(z.tuple([z.string().max(1000),z.array(z.string().max(4096)).max(100),z.record(z.string(),z.unknown()).optional()]),[args[0],args[1],args[2]]);
    else parse(z.tuple([z.string().max(1000),z.string().max(4096)]),args);
  }
  if(method==='stepTime')parse(z.number().finite().min(0).max(90e9),args[0]);
  if(method==='runUntilStop')parse(z.number().finite().min(0).max(86_400e9),args[0]);
  if(method==='setRate')parse(z.number().finite().min(.001).max(1000),args[0]);
  if(method==='runToIdle'){if(args[0]===undefined)args[0]=20000;else args[0]=Math.min(20000,parse(z.number().int().positive(),args[0]));}
  if(method==='importCapture'&&(!(args[0] instanceof Uint8Array)||typeof args[1]!=='string'||args[1].length>200))throw new ApiError(400,'capture_input','Choose a capture and a short filename.');
  if(method==='save')parse(z.object({responses:z.record(z.string().max(100),z.string().max(12000)).optional()}).strict(),args[0]??{});
  if(method==='takeover')parse(z.object({enabled:z.boolean(),reason:z.string().trim().min(1).max(2000)}).strict(),args[0]);
  if(method==='assignDevices')parse(z.record(z.string().max(1000),uuidSchema.nullable()),args[0]);
}
