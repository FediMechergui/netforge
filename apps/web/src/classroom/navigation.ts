import { useSyncExternalStore } from 'react';

function subscribe(listener:()=>void):()=>void {window.addEventListener('popstate',listener);return()=>window.removeEventListener('popstate',listener);}
const snapshot=():boolean=>window.location.pathname==='/classroom' || window.location.pathname.startsWith('/classroom/');
export function useClassroomRoute():boolean{return useSyncExternalStore(subscribe,snapshot,()=>false);}
export function navigateClassroom(open:boolean):void {
  window.history.pushState(null,'',open?'/classroom':'/');
  window.dispatchEvent(new PopStateEvent('popstate'));
}
