import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { createPool,transaction } from './db.ts';

const provisioningSchema=z.object({name:z.string().trim().min(1).max(160),issuer:z.string().url(),subject:z.string().min(1).max(255),displayName:z.string().trim().min(1).max(160),tenant:z.string().uuid().optional()}).strict();
export async function provisionAdministrator(databaseUrl:string,input:z.infer<typeof provisioningSchema>):Promise<{tenantId:string;userId:string}>{
  const values=provisioningSchema.parse(input),pool=createPool(databaseUrl);
  try{return await transaction(pool,async tx=>{
    const tenantId=values.tenant??randomUUID();
    if(values.tenant){
      if(!(await tx.query('SELECT id FROM tenants WHERE id=$1',[values.tenant])).rowCount)throw new Error('This school does not exist.');
    }else{
      await tx.query(`INSERT INTO tenants(id,name,settings) VALUES($1,$2,'{"analytics":true,"retentionDays":365,"requireMfa":true,"storageQuotaBytes":10737418240}'::jsonb)`,[tenantId,values.name]);
    }
    const user=await tx.query<{id:string}>(`INSERT INTO users(id,issuer,subject,display_name) VALUES($1,$2,$3,$4)
      ON CONFLICT(issuer,subject) DO UPDATE SET display_name=excluded.display_name WHERE users.state='active' RETURNING id`,[randomUUID(),values.issuer,values.subject,values.displayName]);
    const userId=user.rows[0]?.id;
    if(!userId)throw new Error('An inactive identity cannot be provisioned.');
    await tx.query(`INSERT INTO memberships(tenant_id,user_id,role) VALUES($1,$2,'administrator')
      ON CONFLICT(tenant_id,user_id) DO UPDATE SET role='administrator',state='active',revision=memberships.revision+1`,[tenantId,userId]);
    await tx.query("INSERT INTO audit_events(tenant_id,actor_id,action,target) VALUES($1,$2::uuid,'administrator.provisioned',$2::text)",[tenantId,userId]);
    return {tenantId,userId};
  });}finally{await pool.end();}
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const {values}=parseArgs({options:{name:{type:'string'},issuer:{type:'string'},subject:{type:'string'},'display-name':{type:'string'},tenant:{type:'string'}},strict:true});
  const url=process.env.NETFORGE_MIGRATION_DATABASE_URL;
  if(!url)throw new Error('Set NETFORGE_MIGRATION_DATABASE_URL for this administrative operation.');
  const input=provisioningSchema.parse({name:values.name,issuer:values.issuer,subject:values.subject,displayName:values['display-name'],tenant:values.tenant});
  provisionAdministrator(url,input).then(result=>process.stdout.write(JSON.stringify(result)+'\n')).catch(()=>{process.stderr.write('Administrator provisioning failed. Verify the school and provider subject with the deployment administrator.\n');process.exitCode=1;});
}
