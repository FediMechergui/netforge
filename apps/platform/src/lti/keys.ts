import { randomUUID } from 'node:crypto';
import { calculateJwkThumbprint,exportJWK,generateKeyPair,importJWK,SignJWT,type JWK,type JWTPayload } from 'jose';
import type pg from 'pg';
import { transaction,type Transaction } from '../db.ts';

interface KeyRow {kid:string;private_jwk:JWK;public_jwk:JWK}
const activeKey='SELECT kid,private_jwk,public_jwk FROM lti_signing_keys WHERE signing_from<=now() ORDER BY signing_from DESC,kid DESC LIMIT 1';
async function currentKey(tx:Transaction):Promise<KeyRow>{
  const available=(await tx.query<KeyRow>(activeKey)).rows[0];if(available)return available;
  await tx.query("SELECT pg_advisory_xact_lock(hashtext('netforge-lti-signing-key'))");
  const previous=(await tx.query<KeyRow>(activeKey)).rows[0];if(previous)return previous;
  return insertKey(tx,new Date());
}
async function insertKey(tx:Transaction,signingFrom:Date):Promise<KeyRow>{
  const key=await generateKeyPair('RS256',{modulusLength:2048,extractable:true}),publicJwk=await exportJWK(key.publicKey),kid=await calculateJwkThumbprint(publicJwk);
  const public_jwk={...publicJwk,kid,alg:'RS256',use:'sig'},private_jwk={...await exportJWK(key.privateKey),kid,alg:'RS256',use:'sig'};
  await tx.query('INSERT INTO lti_signing_keys(kid,private_jwk,public_jwk,signing_from) VALUES($1,$2,$3,$4)',[kid,private_jwk,public_jwk,signingFrom]);return {kid,private_jwk,public_jwk};
}
/** Publish first so LMS caches can discover the replacement before it signs requests. */
export async function stageSigningKey(pool:pg.Pool,delaySeconds=900){
  if(!Number.isInteger(delaySeconds)||delaySeconds<600||delaySeconds>86400)throw new Error('Activation delay must be 600–86400 seconds.');
  return transaction(pool,async tx=>{
    await tx.query("SELECT pg_advisory_xact_lock(hashtext('netforge-lti-signing-key'))");await currentKey(tx);
    const keys=(await tx.query<{pending:boolean}>('SELECT signing_from>now() AS pending FROM lti_signing_keys')).rows;
    if(keys.some(key=>key.pending))throw new Error('A replacement signing key is already awaiting activation.');
    if(keys.length>=64)throw new Error('Retire an expired signing key before staging another replacement.');
    const signingFrom=new Date(Date.now()+delaySeconds*1000),row=await insertKey(tx,signingFrom);return {kid:row.kid,signingFrom:signingFrom.toISOString()};
  });
}
/** Requires the deployment owner's DELETE privilege, never exposed through the API. */
export async function retireSigningKey(pool:pg.Pool,kid:string){
  if(!/^[A-Za-z0-9_-]{43}$/.test(kid))throw new Error('Invalid signing key identifier.');
  return transaction(pool,async tx=>{
    await tx.query("SELECT pg_advisory_xact_lock(hashtext('netforge-lti-signing-key'))");const current=await currentKey(tx);
    const removed=await tx.query("DELETE FROM lti_signing_keys WHERE kid=$1 AND kid<>$2 AND signing_from<(SELECT signing_from FROM lti_signing_keys WHERE kid=$2) AND (SELECT signing_from FROM lti_signing_keys WHERE kid=$2)<now()-interval '10 minutes' RETURNING kid",[kid,current.kid]);
    if(!removed.rowCount)throw new Error('Only an older key may be retired, at least ten minutes after its replacement became active.');
    return {retired:kid};
  });
}
export async function publicKeys(pool:pg.Pool){return transaction(pool,async tx=>{await currentKey(tx);return {keys:(await tx.query<{public_jwk:JWK}>('SELECT public_jwk FROM lti_signing_keys ORDER BY created_at DESC LIMIT 64')).rows.map(row=>row.public_jwk)};});}
export async function signMessage(tx:Transaction,payload:JWTPayload,issuer:string,audience:string,seconds=300):Promise<string>{
  const row=await currentKey(tx),key=await importJWK(row.private_jwk,'RS256');
  return new SignJWT(payload).setProtectedHeader({alg:'RS256',kid:row.kid,typ:'JWT'}).setIssuer(issuer).setAudience(audience).setIssuedAt().setExpirationTime(Math.floor(Date.now()/1000)+seconds).setJti(randomUUID()).sign(key);
}
