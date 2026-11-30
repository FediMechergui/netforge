import { createHash, randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { z, type ZodTypeAny } from 'zod';
import type { Transaction, TenantIdentity } from './db.ts';
import { ApiError } from './errors.ts';
import { inputBudget } from './input-budget.ts';

export const uuidSchema=z.string().uuid();
export const paginationSchema=z.object({limit:z.coerce.number().int().min(1).max(100).default(30),after:z.string().uuid().optional()}).strict();

export async function readForm(request:IncomingMessage,limit=64*1024):Promise<Record<string,string>>{
  if(!(request.headers['content-type']??'').toLowerCase().startsWith('application/x-www-form-urlencoded'))throw new ApiError(415,'form_required','Send application/x-www-form-urlencoded.');
  const chunks:Buffer[]=[];let total=0;
  for await(const value of request){const chunk=Buffer.isBuffer(value)?value:Buffer.from(value);total+=chunk.length;if(total>limit)throw new ApiError(413,'body_too_large','This form is too large.');chunks.push(chunk);}
  const form=new URLSearchParams(Buffer.concat(chunks).toString('utf8')),result:Record<string,string>=Object.create(null) as Record<string,string>;
  if(form.size>20)throw new ApiError(400,'invalid_form','This form has too many fields.');
  for(const [key,value] of form){if(key in result||['__proto__','constructor','prototype'].includes(key))throw new ApiError(400,'invalid_form','Duplicate or reserved form fields are not accepted.');result[key]=value;}
  return result;
}

export async function readJson(request: IncomingMessage, limit: number): Promise<unknown> {
  if (!(request.headers['content-type'] ?? '').toLowerCase().startsWith('application/json')) throw new ApiError(415,'json_required','Send application/json.');
  const stated=Number(request.headers['content-length'] ?? 0);
  if (!Number.isFinite(stated) || stated>limit) throw new ApiError(413,'body_too_large','This request is too large.');
  const chunks:Buffer[]=[];let total=0;
  for await (const value of request) {
    const chunk=Buffer.isBuffer(value)?value:Buffer.from(value);
    total+=chunk.length;
    if(total>limit)throw new ApiError(413,'body_too_large','This request is too large.');
    chunks.push(chunk);
  }
  try{return JSON.parse(Buffer.concat(chunks).toString('utf8'));}
  catch{throw new ApiError(400,'invalid_json','The request is not valid JSON.');}
}

export function parse<S extends ZodTypeAny>(schema:S, value:unknown):z.infer<S> {
  inputBudget(value);
  const result=schema.safeParse(value);
  if(!result.success)throw new ApiError(400,'invalid_input',result.error.issues.slice(0,5).map(i=>`${i.path.join('.') || 'input'}: ${i.message}`).join('; '));
  return result.data;
}

export function json(response:ServerResponse,status:number,body:unknown,extra:Record<string,string>={}):void {
  response.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff',...extra});
  response.end(JSON.stringify(body));
}

export function errorResponse(response:ServerResponse,error:unknown,requestId=randomUUID()):void {
  if(response.headersSent){response.end();return;}
  // Database constraints describe invalid/competing data without exposing the SQL or values.
  const code=typeof error==='object' && error!==null && 'code' in error ? String(error.code) : '';
  const safe=error instanceof ApiError ? error : ['23503','23505','23514','40001','40P01'].includes(code)
    ? new ApiError(409,'conflict','This change conflicts with the current state. Refresh and try again.')
    : new ApiError(500,'internal_error','The request could not be completed.');
  json(response,safe.status,{error:{code:safe.code,message:safe.message,requestId}});
  if(safe.status===500)process.stderr.write(JSON.stringify({level:'error',event:'request_failed',requestId})+'\n');
}

export function expectedRevision(request:IncomingMessage):number {
  const match=/^"([1-9][0-9]*)"$/.exec(String(request.headers['if-match'] ?? ''));
  if(!match)throw new ApiError(428,'revision_required','Send the current revision in If-Match.');
  const value=Number(match[1]);
  if(!Number.isSafeInteger(value))throw new ApiError(400,'invalid_revision','Invalid revision.');
  return value;
}

export async function idempotent<T>(tx:Transaction,actor:TenantIdentity,request:IncomingMessage,route:string,body:unknown,status:number,
  action:()=>Promise<T>):Promise<T> {
  const key=request.headers['idempotency-key'];
  if(typeof key!=='string' || !/^[A-Za-z0-9_.:-]{8,160}$/.test(key))throw new ApiError(400,'idempotency_key_required','Send a unique Idempotency-Key for this request.');
  const hash=createHash('sha256').update(JSON.stringify(body)).digest('hex');
  // Serialize only this actor/route/key; all effects and the response commit in the same transaction.
  await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`${actor.tenantId}:${actor.userId}:${route}:${key}`]);
  const previous=await tx.query<{request_hash:string;response:T}>(
    'SELECT request_hash,response FROM idempotency_keys WHERE tenant_id=$1 AND user_id=$2 AND route=$3 AND key=$4',
    [actor.tenantId,actor.userId,route,key]);
  if(previous.rows[0]){
    if(previous.rows[0].request_hash!==hash)throw new ApiError(409,'idempotency_conflict','This key was already used for a different request.');
    return previous.rows[0].response;
  }
  const result=await action();
  await tx.query('INSERT INTO idempotency_keys(tenant_id,user_id,route,key,request_hash,response_status,response) VALUES($1,$2,$3,$4,$5,$6,$7)',
    [actor.tenantId,actor.userId,route,key,hash,status,result]);
  return result;
}
