import { isLoopback,type PlatformConfig } from '../config.ts';
import { ApiError } from '../errors.ts';
import type { LtiRegistration } from './types.ts';
import { inputBudget } from '../input-budget.ts';

export function endpoint(config:Pick<PlatformConfig,'production'>,value:string):URL {
  let url:URL;try{url=new URL(value);}catch{throw new ApiError(400,'lti_endpoint','Choose a complete LMS endpoint URL.');}
  if(value.length>2048||url.username||url.password||url.hash||(url.protocol!=='https:'&&(config.production||url.protocol!=='http:'||!isLoopback(url.hostname))))throw new ApiError(400,'lti_endpoint','LMS endpoints require HTTPS. Loopback HTTP is available for local provider tests.');
  return url;
}
/** Claims and pagination may only use origins explicitly approved by the school administrator. */
export function serviceUrl(config:Pick<PlatformConfig,'production'>,registration:LtiRegistration,value:unknown):string {
  if(typeof value!=='string')throw new ApiError(401,'lti_service','The LMS service address is missing.');
  const url=endpoint(config,value);
  if(!registration.service_origins.includes(url.origin))throw new ApiError(401,'lti_service','The LMS returned a service outside its registered origins. Ask the administrator to review the connection.');
  return url.href;
}
export async function limitedResponse(response:Response,limit=1024*1024):Promise<unknown>{
  if(!response.ok||!response.body){await response.body?.cancel().catch(()=>{});throw new ApiError(502,'lti_provider','The LMS service is unavailable. Try again shortly.');}
  const reader=response.body.getReader(),chunks:Uint8Array[]=[];let size=0;
  try{for(;;){const value=await reader.read();if(value.done)break;size+=value.value.length;if(size>limit)throw new Error('limit');chunks.push(value.value);}
    const parsed:unknown=JSON.parse(Buffer.concat(chunks).toString('utf8'));inputBudget(parsed);return parsed;
  }catch{await reader.cancel().catch(()=>{});throw new ApiError(502,'lti_provider_response','The LMS returned an invalid or oversized response.');}
}
export async function providerFetch(url:string,options:RequestInit={}):Promise<Response>{
  try{return await fetch(url,{...options,redirect:'error',signal:AbortSignal.timeout(5000)});}catch{throw new ApiError(502,'lti_provider','The LMS service could not be reached securely. Try again shortly.');}
}
