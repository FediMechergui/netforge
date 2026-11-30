import { lazy,Suspense } from 'react';
import { useSharedRoom } from './room-state';
const Panel=lazy(()=>import('./SharedRoomPanel').then(module=>({default:module.SharedRoomPanel})));
export function SharedRoomShell(){const room=useSharedRoom();return room.client?<Suspense fallback={null}><Panel/></Suspense>:null;}
