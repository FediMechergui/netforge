import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPool } from './db.ts';
import { readConfig } from './config.ts';
import { publicKeys,retireSigningKey,stageSigningKey } from './lti/keys.ts';

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const pool=createPool(process.env.NETFORGE_MIGRATION_DATABASE_URL??readConfig().databaseUrl);
  try{
    const [command,value,...extra]=process.argv.slice(2);if(extra.length)throw new Error('Unexpected arguments.');
    if(command==='stage')process.stdout.write(JSON.stringify(await stageSigningKey(pool,value===undefined?900:Number(value)))+'\n');
    else if(command==='retire'&&value)process.stdout.write(JSON.stringify(await retireSigningKey(pool,value))+'\n');
    else if(command==='list'&&!value){await publicKeys(pool);process.stdout.write(JSON.stringify((await pool.query('SELECT kid,signing_from,created_at,signing_from>now() AS pending FROM lti_signing_keys ORDER BY signing_from DESC')).rows,null,2)+'\n');}
    else throw new Error('Usage: node src/lti-key-admin.ts list | stage [delay-seconds] | retire <kid>');
  }catch(error){process.stderr.write(error instanceof Error?error.message+'\n':'LTI key operation failed.\n');process.exitCode=1;}finally{await pool.end();}
}
