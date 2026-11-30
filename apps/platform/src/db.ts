import pg from 'pg';
import type { PoolClient } from 'pg';
import { ApiError } from './errors.ts';

export type Role = 'student' | 'instructor' | 'administrator';
export interface Identity { userId: string; sessionHash: string; mfa: boolean }
export interface TenantIdentity extends Identity { tenantId: string; role: Role }
export type Transaction = PoolClient;

export function createPool(connectionString: string): pg.Pool {
  return new pg.Pool({ connectionString, max: 12, connectionTimeoutMillis: 5_000, idleTimeoutMillis: 30_000,
    application_name: 'netforge-platform', statement_timeout: 15_000, idle_in_transaction_session_timeout: 45_000 });
}

/** A dedicated connection and transaction-local settings prevent identity leaking through the pool. */
export async function transaction<T>(pool: pg.Pool, action: (tx: Transaction) => Promise<T>): Promise<T> {
  const tx = await pool.connect();
  try {
    await tx.query('BEGIN');
    const result = await action(tx);
    await tx.query('COMMIT');
    return result;
  } catch (error) {
    await tx.query('ROLLBACK').catch(() => {});
    throw error;
  } finally { tx.release(); }
}

export async function withUser<T>(pool: pg.Pool, userId: string, action: (tx: Transaction) => Promise<T>): Promise<T> {
  return transaction(pool, async tx => {
    await tx.query("SELECT set_config('netforge.user_id',$1,true)", [userId]);
    // Account deletion waits for already-authorized work; a deleted identity cannot start a new transaction.
    if(!(await tx.query("SELECT id FROM users WHERE id=$1 AND state='active' FOR SHARE",[userId])).rowCount)throw new ApiError(401,'account_unavailable','This account is unavailable.');
    return action(tx);
  });
}

/** Tenant selection is a membership lookup, never a grant derived from a request's tenant field. */
export async function withTenant<T>(pool: pg.Pool, identity: Identity, tenantId: string,
  action: (tx: Transaction, actor: TenantIdentity) => Promise<T>): Promise<T> {
  return withUser(pool, identity.userId, async tx => {
    const { rows } = await tx.query<{ role: Role; settings: { requireMfa?: boolean } }>(
      `SELECT m.role,t.settings FROM memberships m JOIN tenants t ON t.id=m.tenant_id
       JOIN users u ON u.id=m.user_id JOIN sessions s ON s.user_id=u.id
       WHERE m.tenant_id=$1 AND m.user_id=$2 AND m.state='active' AND u.state='active'
         AND s.token_hash=$3 AND s.revoked_at IS NULL AND s.expires_at>now() AND s.auth_version=u.auth_version`,
      [tenantId, identity.userId, identity.sessionHash]);
    const member = rows[0];
    if (!member) throw new ApiError(403, 'membership_required', 'An active school membership is required.');
    if (member.settings.requireMfa && member.role !== 'student' && !identity.mfa) {
      throw new ApiError(403, 'mfa_required', 'Sign in with multi-factor authentication for this school.');
    }
    await tx.query("SELECT set_config('netforge.tenant_id',$1,true)", [tenantId]);
    return action(tx, { ...identity, tenantId, role: member.role });
  });
}

export function requireRole(actor: TenantIdentity, roles: readonly Role[]): void {
  if (!roles.includes(actor.role)) throw new ApiError(403, 'role_required', 'Your role does not permit this action.');
}

export async function audit(tx: Transaction, actor: TenantIdentity, action: string, target: string,
  details: Record<string, string | number | boolean | null> = {}): Promise<void> {
  await tx.query('INSERT INTO audit_events(tenant_id,actor_id,action,target,details) VALUES($1,$2,$3,$4,$5)',
    [actor.tenantId, actor.userId, action, target, details]);
}
