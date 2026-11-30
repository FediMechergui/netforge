import type { EngineBatch } from '../bridge/protocol';
import type { PracticeCheck } from './assessment-types';

export interface RoomPeer {id:string;user:string;name:string;instructor:boolean;editing:boolean;selected:string|null;cursor:{x:number;y:number}|null}
export interface DeviceLease {device:string;peer:string;user:string;name:string;expires:number}
export interface RoomPolicy {canEdit:boolean;canManage:boolean;frozen:boolean;closed:boolean;liveFeedback:boolean;takeover:string|null;assigned:Record<string,string>}
export interface RoomState {workspace:string;epoch:string;sequence:number;workspaceRevision:number;policy:RoomPolicy;peers:RoomPeer[];leases:DeviceLease[];playing:boolean;rate:number;dirty:boolean}
export type RoomEvent=
  |{type:'hello';peer:string;user:string;state:RoomState;batch:EngineBatch;document:Uint8Array}
  |{type:'state';state:RoomState}
  |{type:'batch';sequence:number;batch:EngineBatch}
  |{type:'document';sequence:number;document:Uint8Array}
  |{type:'feedback';sequence:number;grade:PracticeCheck['grade']}
  |{type:'response';id:string;ok:boolean;result?:unknown;code?:string;message?:string}
  |{type:'saved';workspace:string;revision:number}
  |{type:'notice';message:string;author?:string};
export function encodeRoom(value:unknown):string{
  return JSON.stringify(value,(_key,item)=>{
    if(typeof item==='bigint')return {__netforgeType:'bigint',value:item.toString()};
    if(item instanceof Uint8Array){let raw='';for(let offset=0;offset<item.length;offset+=16384)raw+=String.fromCharCode(...item.subarray(offset,offset+16384));return {__netforgeType:'bytes',value:btoa(raw)};}
    return item;
  });
}
export function decodeRoom(text:string):unknown{
  return JSON.parse(text,(_key,item)=>{
    if(item&&typeof item==='object'&&typeof item.__netforgeType==='string'){
      if(Object.keys(item).length!==2||typeof item.value!=='string')throw new Error('Invalid shared-session value.');
      if(item.__netforgeType==='bigint'&&/^-?\d{1,30}$/.test(item.value))return BigInt(item.value);
      if(item.__netforgeType==='bytes'&&item.value.length<=8*1024*1024){const raw=atob(item.value);return Uint8Array.from(raw,char=>char.charCodeAt(0));}
      throw new Error('Unsupported shared-session value.');
    }
    return item;
  });
}
