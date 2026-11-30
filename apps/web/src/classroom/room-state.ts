import { useSyncExternalStore } from 'react';
import type { RoomClient } from './room-client';
import type { RoomState } from './room-protocol';
import type { PracticeCheck } from './assessment-types';

export interface RoomNote {id:string;text:string;x:number;y:number;owner:string;color:'blue'|'amber'|'green'}
export interface SharedRoomView {client:RoomClient|null;status:'idle'|'connecting'|'connected'|'disconnected';state:RoomState|null;notes:RoomNote[];feedback:PracticeCheck['grade'];notice:string;error:string}
const idle:SharedRoomView={client:null,status:'idle',state:null,notes:[],feedback:null,notice:'',error:''};
let view:SharedRoomView=idle;const listeners=new Set<()=>void>();
export function getSharedRoom(){return view;}
export function updateSharedRoom(patch:Partial<SharedRoomView>){view={...view,...patch};for(const listener of listeners)listener();}
export function clearSharedRoom(){view=idle;for(const listener of listeners)listener();}
export const subscribeSharedRoom=(listener:()=>void)=>{listeners.add(listener);return()=>{listeners.delete(listener);};};
export const useSharedRoom=()=>useSyncExternalStore(subscribeSharedRoom,getSharedRoom,getSharedRoom);
