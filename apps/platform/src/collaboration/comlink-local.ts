/** Build-time adapter: the browser facade runs inside a Node worker without a browser message port. */
export const transferHandlers=new Map();
export function expose(_api:unknown):void{}
export function transfer<T>(value:T,_transferables:unknown[]):T{return value;}
