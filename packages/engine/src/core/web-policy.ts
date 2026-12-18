import { WEB_APPS, type WebProfile, type WebRule, type WebDecision, type WebApp } from '../contracts/zones.js';

export const PROFILE_MAX_RULES = 128;
const HOST = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;
const PATH = /^\/(?:[A-Za-z0-9._~-]+(?:\/[A-Za-z0-9._~-]+)*\/?)?$/;

function validPath(path: string): boolean {
  return path.length <= 256 && PATH.test(path) && !path.split('/').some(part => part === '.' || part === '..');
}

export function parseWebRule(args: readonly string[]): WebRule | undefined {
  const [number, action, appWord, id, hostWord, hostname, pathWord, path] = args;
  const seq = Number(number);
  if (args.length !== 8 || appWord !== 'application' || hostWord !== 'host' || pathWord !== 'path') return;
  if (!Number.isInteger(seq) || seq < 1 || seq > 65535 || (action !== 'permit' && action !== 'deny')) return;
  const application = id === 'any' ? id : WEB_APPS.find(app => app === id);
  const host = hostname?.toLowerCase();
  if (!application || !host || !HOST.test(host) || !path || (path !== 'any' && !validPath(path))) return;
  return {seq, action, application, host, path};
}

export const ruleTokens = (r: WebRule) =>
  ['rule', String(r.seq), r.action, 'application', r.application, 'host', r.host, 'path', r.path];

/** Compare complete case-sensitive path segments, so /catalog never admits /catalogue. */
function under(path: string, root: string): boolean {
  return root === 'any' || path === root || path.startsWith(root.endsWith('/') ? root : root + '/');
}

export function unknownRequest(profile: string): WebDecision {
  return {profile, seq: 'implicit', application: 'unknown', method: '', host: '', path: '', action: 'deny'};
}

/** Recognition is deterministic. Never store the body, query, authorization fields or raw headers. */
export function decideWeb(profile: WebProfile, method: string, target: string, headers: string): WebDecision {
  const path = target.split('?', 1)[0] ?? '';
  const lines = headers.split('\n');
  const hosts = lines.filter(line => /^host:/i.test(line));
  const authority = hosts[0]?.slice(5).trim().toLowerCase() ?? '';
  const host = authority.replace(/:\d{1,5}$/, '');
  if (hosts.length !== 1 || !HOST.test(host) || !validPath(path)) return unknownRequest(profile.name);
  let application: WebApp;
  if (!['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) return unknownRequest(profile.name);
  if (under(path, '/restconf') || lines.some(line => /^(?:accept|content-type):\s*application\/yang-data\+(?:json|xml)(?:\s*[,;]|\s*$)/i.test(line))) {
    application = 'restconf';
  } else application = method === 'GET' || method === 'HEAD' ? 'web-read' : 'web-change';
  const rule = profile.rules.find(r => (r.application === 'any' || r.application === application)
    && (r.host === 'any' || r.host === host) && under(path, r.path));
  return {profile: profile.name, seq: rule?.seq ?? 'implicit', application, method, host, path, action: rule?.action ?? 'deny'};
}
