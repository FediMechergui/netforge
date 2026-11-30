import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface PlatformConfig {
  production: boolean;
  authMode: 'development' | 'oidc';
  publicOrigin: string;
  bind: string;
  port: number;
  databaseUrl: string;
  artifactRoot: string;
  sessionSeconds: number;
  maxBodyBytes: number;
}

export function isLoopback(host: string): boolean {
  return ['localhost', '127.0.0.1', '[::1]', '::1', '::ffff:127.0.0.1'].includes(host.toLowerCase());
}

export function readConfig(env: NodeJS.ProcessEnv = process.env): PlatformConfig {
  const production = env.NODE_ENV === 'production';
  const authMode = env.NETFORGE_AUTH_MODE ?? (production ? 'oidc' : 'development');
  if (authMode !== 'development' && authMode !== 'oidc') throw new Error('NETFORGE_AUTH_MODE must be development or oidc.');
  const origin = new URL(env.NETFORGE_PUBLIC_ORIGIN ?? 'http://localhost:8080');
  if (origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash || !['http:', 'https:'].includes(origin.protocol)) {
    throw new Error('NETFORGE_PUBLIC_ORIGIN must be an HTTP(S) origin without a path or credentials.');
  }
  if (authMode === 'development' && (production || !isLoopback(origin.hostname))) {
    throw new Error('Development identity requires a loopback public origin and a non-production environment.');
  }
  if (production && origin.protocol !== 'https:') throw new Error('Production requires an HTTPS public origin.');
  const databaseUrl = env.NETFORGE_DATABASE_URL ?? 'postgres://netforge_app:netforge-local-app@localhost:54329/netforge';
  const database = new URL(databaseUrl);
  if (!['postgres:', 'postgresql:'].includes(database.protocol)) throw new Error('A PostgreSQL connection is required.');
  if (production && (!database.password || /netforge-local|change-me|password|example/i.test(decodeURIComponent(database.password)) || decodeURIComponent(database.password).length < 24)) {
    throw new Error('Production requires a unique database credential of at least 24 characters.');
  }
  const port = Number(env.NETFORGE_API_PORT ?? 4000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('NETFORGE_API_PORT is invalid.');
  return {
    production, authMode, publicOrigin: origin.origin, bind: env.NETFORGE_API_BIND ?? '127.0.0.1', port, databaseUrl,
    artifactRoot: env.NETFORGE_ARTIFACT_ROOT ? resolve(env.NETFORGE_ARTIFACT_ROOT) : fileURLToPath(new URL('../../../.netforge/artifacts/',import.meta.url)),
    sessionSeconds: 8 * 60 * 60, maxBodyBytes: 8 * 1024 * 1024,
  };
}
