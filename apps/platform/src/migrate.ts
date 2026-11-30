import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import pg from 'pg';

export async function migrate(connectionString: string, appPassword: string, dispatcherPassword='netforge-local-dispatcher',collaborationPassword='netforge-local-collaboration'): Promise<void> {
  if (appPassword.length < 16) throw new Error('The application database password needs at least 16 characters.');
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    await client.query("SELECT pg_advisory_lock(hashtext('netforge-migrations'))");
    await client.query("SELECT pg_advisory_lock(hashtext('netforge-backup-retention'))");
    const role = await client.query("SELECT 1 FROM pg_roles WHERE rolname='netforge_app'");
    if (role.rowCount === 0) await client.query('CREATE ROLE netforge_app LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT');
    // PostgreSQL utility statements do not accept bind parameters; obtain a quoted literal from the server.
    const quoted = await client.query<{ literal: string }>('SELECT quote_literal($1) AS literal', [appPassword]);
    await client.query(`ALTER ROLE netforge_app PASSWORD ${quoted.rows[0]!.literal}`);
    if(dispatcherPassword.length<16||dispatcherPassword===appPassword)throw new Error('The dispatcher requires a separate credential of at least 16 characters.');
    const dispatcher=await client.query("SELECT 1 FROM pg_roles WHERE rolname='netforge_dispatcher'");
    if(!dispatcher.rowCount)await client.query('CREATE ROLE netforge_dispatcher LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT');
    const secret=await client.query<{literal:string}>('SELECT quote_literal($1) AS literal',[dispatcherPassword]);
    await client.query(`ALTER ROLE netforge_dispatcher PASSWORD ${secret.rows[0]!.literal}`);
    if(collaborationPassword.length<16||[appPassword,dispatcherPassword].includes(collaborationPassword))throw new Error('The collaboration queue requires a separate credential of at least 16 characters.');
    if(!(await client.query("SELECT 1 FROM pg_roles WHERE rolname='netforge_collaboration'")).rowCount)await client.query('CREATE ROLE netforge_collaboration LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT');
    const collaborationSecret=await client.query<{literal:string}>('SELECT quote_literal($1) AS literal',[collaborationPassword]);
    await client.query(`ALTER ROLE netforge_collaboration PASSWORD ${collaborationSecret.rows[0]!.literal}`);
    await client.query('CREATE TABLE IF NOT EXISTS schema_migrations(version text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())');
    const root = new URL('../migrations/', import.meta.url);
    const files = (await readdir(root)).filter(name => /^\d{3}-[a-z0-9-]+\.sql$/.test(name)).sort();
    for (const version of files) {
      const sql = await readFile(new URL(version, root), 'utf8');
      const checksum = createHash('sha256').update(sql).digest('hex');
      const existing = await client.query<{ checksum: string }>('SELECT checksum FROM schema_migrations WHERE version=$1', [version]);
      if (existing.rows[0]) {
        if (existing.rows[0].checksum !== checksum) throw new Error(`An applied migration changed: ${version}`);
        continue;
      }
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations(version,checksum) VALUES($1,$2)', [version,checksum]);
        await client.query('COMMIT');
      } catch (error) { await client.query('ROLLBACK'); throw error; }
      process.stdout.write(`Applied ${version}\n`);
    }
  } finally { await client.end(); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const production = process.env.NODE_ENV === 'production';
  const url = process.env.NETFORGE_MIGRATION_DATABASE_URL ?? (!production ? 'postgres://netforge_migrator:netforge-local-migrator@localhost:54329/netforge' : undefined);
  const password = process.env.NETFORGE_APP_DB_PASSWORD ?? (!production ? 'netforge-local-app' : undefined);
  if (!url || !password || (production && (password.length < 24 || /netforge-local|password|change-me/i.test(password)))) {
    throw new Error('Explicit migration credentials and a unique application password are required.');
  }
  const migrationPassword=decodeURIComponent(new URL(url).password);
  if(production && (migrationPassword.length<24 || migrationPassword===password || /netforge-local|password|change-me/i.test(migrationPassword))){
    throw new Error('Production requires a separate unique migration credential of at least 24 characters.');
  }
  const dispatcherPassword=process.env.NETFORGE_DISPATCHER_DB_PASSWORD??(!production?'netforge-local-dispatcher':undefined);
  if(!dispatcherPassword||(production&&(dispatcherPassword.length<24||dispatcherPassword===migrationPassword||dispatcherPassword===password||/netforge-local|password|change-me/i.test(dispatcherPassword))))throw new Error('The grading dispatcher requires its own unique database credential.');
  const collaborationPassword=process.env.NETFORGE_COLLABORATION_DB_PASSWORD??(!production?'netforge-local-collaboration':undefined);
  if(!collaborationPassword||(production&&(collaborationPassword.length<24||[migrationPassword,password,dispatcherPassword].includes(collaborationPassword)||/netforge-local|password|change-me/i.test(collaborationPassword))))throw new Error('The collaboration queue requires its own unique database credential.');
  migrate(url,password,dispatcherPassword,collaborationPassword).catch(() => { process.stderr.write('Database migration failed. Inspect migration state with the deployment administrator.\n'); process.exitCode=1; });
}
