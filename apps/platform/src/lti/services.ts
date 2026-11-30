import { z } from 'zod';
import type { Transaction } from '../db.ts';
import type { PlatformConfig } from '../config.ts';
import { ApiError } from '../errors.ts';
import { signMessage } from './keys.ts';
import { limitedResponse,providerFetch,serviceUrl } from './network.ts';
import { AGS,NRPS,type LtiRegistration } from './types.ts';

const tokenSchema=z.object({access_token:z.string().min(1).max(16000),token_type:z.string(),expires_in:z.number().positive().optional(),scope:z.string().max(2000).optional()});
export async function serviceToken(tx:Transaction,registration:LtiRegistration,scope:string):Promise<string>{
  if(![AGS+'scope/score',AGS+'scope/lineitem',NRPS+'scope/contextmembership.readonly'].includes(scope))throw new Error('Unapproved LMS scope.');
  const assertion=await signMessage(tx,{sub:registration.client_id},registration.client_id,registration.token_url,60);
  const response=await providerFetch(registration.token_url,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'client_credentials',client_assertion_type:'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',client_assertion:assertion,scope})});
  const parsed=tokenSchema.safeParse(await limitedResponse(response,64*1024));
  if(!parsed.success||parsed.data.token_type.toLowerCase()!=='bearer'||parsed.data.scope!==undefined&&!parsed.data.scope.split(' ').includes(scope))throw new ApiError(502,'lti_token','The LMS did not grant the required service scope.');return parsed.data.access_token;
}
export function nextPage(config:PlatformConfig,registration:LtiRegistration,header:string|null,current:string):string|undefined{
  if(!header)return undefined;if(header.length>16000)throw new ApiError(502,'lti_roster_pagination','The LMS pagination header is too large.');
  const next:string[]=[];
  for(const item of header.split(/,(?=\s*<)/)){const match=/^\s*<([^>]+)>(.*)$/.exec(item);if(!match)continue;const rel=/;\s*rel\s*=\s*(?:"([^"]*)"|([^;\s]+))/i.exec(match[2]!);if((rel?.[1]??rel?.[2]??'').split(/\s+/).includes('next'))next.push(serviceUrl(config,registration,new URL(match[1]!,current).href));}
  if(next.length>1)throw new ApiError(502,'lti_roster_pagination','The LMS returned conflicting next pages.');return next[0];
}
