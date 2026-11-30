export type SchoolRole='student'|'instructor'|'administrator';
export interface School {id:string;name:string;role:SchoolRole;require_mfa:boolean}
export interface SchoolSession {user:{id:string;name:string};csrf:string;expiresAt:string;mfa:boolean;memberships:School[]}
export interface ClassInfo {id:string;name:string;description:string;owner_id:string;archived:boolean;revision:number;can_manage:boolean}
export interface Member {user_id:string;display_name:string;role:SchoolRole;state:'active'|'removed';revision:number}
export interface RosterMember extends Member {role:'student'|'instructor';external_id:string|null}
export interface Page<T>{items:T[];next:string|null}
export interface SignInOptions {mode:'development'|'oidc';accounts?:{id:string;name:string;role:SchoolRole}[];login?:string}

export class SchoolError extends Error {
  readonly status:number;readonly code:string;
  constructor(status:number,code:string,message:string){super(message);this.status=status;this.code=code;}
}
let csrf='';

export async function schoolRequest<T>(path:string,options:{method?:string;body?:unknown;revision?:number;key?:string;signal?:AbortSignal}={}):Promise<T>{
  const method=options.method??'GET';
  let response:Response;
  try{
    response=await fetch('/api/v1'+path,{method,credentials:'same-origin',signal:options.signal,headers:{
      Accept:'application/json',...(options.body!==undefined?{'Content-Type':'application/json'}:{}),
      ...(method!=='GET'?{'X-CSRF-Token':csrf}:{}),...(options.revision!==undefined?{'If-Match':`"${options.revision}"`}:{}),
      ...(options.key?{'Idempotency-Key':options.key}:{}),
    },...(options.body===undefined?{}:{body:JSON.stringify(options.body)})});
  }catch(error){if(error instanceof Error && error.name==='AbortError')throw error;throw new SchoolError(0,'connection','The school service could not be reached. Your browser simulator is still available.');}
  let data:unknown;
  try{data=await response.json();}catch{throw new SchoolError(response.status,'unavailable','The school service is unavailable at this address.');}
  if(!response.ok){const detail=(data as {error?:{code?:string;message?:string}})?.error;throw new SchoolError(response.status,detail?.code??'request_failed',detail?.message??'The request could not be completed.');}
  if(data && typeof data==='object' && 'csrf' in data && typeof data.csrf==='string')csrf=data.csrf;
  return data as T;
}

export const schoolPath=(school:string,path=''):string=>`/schools/${encodeURIComponent(school)}${path}`;
export const requestKey=():string=>crypto.randomUUID();
