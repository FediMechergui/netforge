import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type pg from 'pg';
import type { PlatformConfig } from './config.ts';
import type { Identity, Transaction } from './db.ts';
import { ApiError } from './errors.ts';

export const sessionHash = (value: string): string => createHash('sha256').update(value).digest('hex');
export const newToken = (): string => randomBytes(32).toString('base64url');
const csrfFor = (token: string): string => sessionHash(`netforge-csrf:${token}`);

export function cookies(request: IncomingMessage): Map<string,string> {
  const result = new Map<string,string>();
  for (const part of (request.headers.cookie ?? '').split(';')) {
    const at=part.indexOf('=');
    if (at>0) result.set(part.slice(0,at).trim(),part.slice(at+1).trim());
  }
  return result;
}

export function sessionCookie(config: PlatformConfig): string {
  return config.publicOrigin.startsWith('https:') ? '__Host-netforge-session' : 'netforge-session';
}

function setCookie(response: ServerResponse, config: PlatformConfig, token: string, age: number): void {
  response.setHeader('Set-Cookie', `${sessionCookie(config)}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${config.publicOrigin.startsWith('https:') ? '; Secure' : ''}`);
}

export async function createSession(tx: Transaction, response: ServerResponse, config: PlatformConfig,
  userId: string, mfa: boolean): Promise<{ csrf: string; expiresAt: string }> {
  const token = newToken(), csrf=csrfFor(token);
  const result = await tx.query<{ expires_at: Date }>(
    `INSERT INTO sessions(token_hash,user_id,csrf_hash,auth_version,mfa,expires_at)
     SELECT $1,id,$2,auth_version,$3,now()+($4 * interval '1 second') FROM users WHERE id=$5 AND state='active'
     RETURNING expires_at`, [sessionHash(token),sessionHash(csrf),mfa,config.sessionSeconds,userId]);
  if (!result.rows[0]) throw new ApiError(403,'account_unavailable','This account cannot sign in.');
  setCookie(response,config,token,config.sessionSeconds);
  return {csrf,expiresAt:result.rows[0].expires_at.toISOString()};
}

export function checkOrigin(request: IncomingMessage, config: PlatformConfig): void {
  if (request.headers.origin !== config.publicOrigin) throw new ApiError(403,'origin_refused','Use the configured school site for this action.');
  const site=request.headers['sec-fetch-site'];
  if (site && site!=='same-origin' && site!=='none') throw new ApiError(403,'origin_refused','Cross-site requests are refused.');
}

export interface SessionIdentity extends Identity { csrf: string; displayName: string; expiresAt: string }

export async function authenticate(pool: pg.Pool, request: IncomingMessage, config: PlatformConfig): Promise<SessionIdentity> {
  const token=cookies(request).get(sessionCookie(config));
  if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) throw new ApiError(401,'sign_in_required','Sign in to your school.');
  const hash=sessionHash(token);
  const result=await pool.query<{ user_id:string; mfa:boolean; display_name:string; expires_at:Date; csrf_hash:string;issuer:string }>(
    `SELECT s.user_id,s.mfa,u.display_name,u.issuer,s.expires_at,s.csrf_hash FROM sessions s JOIN users u ON u.id=s.user_id
     WHERE s.token_hash=$1 AND s.revoked_at IS NULL AND s.expires_at>now() AND u.state='active' AND s.auth_version=u.auth_version`,[hash]);
  const row=result.rows[0];
  if (!row || ((config.production || config.authMode==='oidc') && row.issuer==='netforge:development')) throw new ApiError(401,'session_expired','Your session expired. Sign in again.');
  if (!['GET','HEAD','OPTIONS'].includes(request.method ?? 'GET')) {
    checkOrigin(request,config);
    const supplied=request.headers['x-csrf-token'];
    const actual=typeof supplied==='string' ? sessionHash(supplied) : '';
    if (actual.length!==row.csrf_hash.length || !timingSafeEqual(Buffer.from(actual),Buffer.from(row.csrf_hash))) {
      throw new ApiError(403,'csrf_refused','Refresh the page before trying this action again.');
    }
  }
  return {userId:row.user_id,sessionHash:hash,mfa:row.mfa,csrf:csrfFor(token),displayName:row.display_name,expiresAt:row.expires_at.toISOString()};
}

export async function logout(pool: pg.Pool, response: ServerResponse, config: PlatformConfig, identity: Identity): Promise<void> {
  await pool.query('UPDATE sessions SET revoked_at=now() WHERE token_hash=$1',[identity.sessionHash]);
  setCookie(response,config,'',0);
}
