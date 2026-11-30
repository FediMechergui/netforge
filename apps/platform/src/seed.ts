import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { createPool, transaction } from './db.ts';
import { readConfig } from './config.ts';

export const DEV_TENANT = '10000000-0000-4000-8000-000000000001';
export const DEV_ACCOUNTS = [
  { id: '20000000-0000-4000-8000-000000000001', subject: 'administrator', name: 'School administrator', role: 'administrator' },
  { id: '20000000-0000-4000-8000-000000000002', subject: 'instructor', name: 'Example instructor', role: 'instructor' },
  { id: '20000000-0000-4000-8000-000000000003', subject: 'student', name: 'Example student', role: 'student' },
  { id: '20000000-0000-4000-8000-000000000004', subject: 'student-two', name: 'Second student', role: 'student' },
] as const;

export async function seedDevelopment(): Promise<void> {
  const config = readConfig();
  if (config.authMode !== 'development' || config.production) throw new Error('Example identities are only available in local development mode.');
  const pool = createPool(process.env.NETFORGE_MIGRATION_DATABASE_URL ?? 'postgres://netforge_migrator:netforge-local-migrator@localhost:54329/netforge');
  try {
    await transaction(pool, async tx => {
      await tx.query('INSERT INTO tenants(id,name) VALUES($1,$2) ON CONFLICT DO NOTHING',[DEV_TENANT,'Example school']);
      for (const user of DEV_ACCOUNTS) {
        await tx.query('INSERT INTO users(id,issuer,subject,display_name) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING', [user.id,'netforge:development',user.subject,user.name]);
        await tx.query('INSERT INTO memberships(tenant_id,user_id,role) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',[DEV_TENANT,user.id,user.role]);
      }
    });
  } finally { await pool.end(); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  seedDevelopment().then(()=>process.stdout.write('Local school and four example accounts are ready.\n')).catch(()=>{process.stderr.write('Local seed failed. Run migrations first and check development configuration.\n');process.exitCode=1;});
}
