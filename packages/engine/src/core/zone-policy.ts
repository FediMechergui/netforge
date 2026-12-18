import type { ConfigNode } from '../contracts/config.js';
import { signature, MAX_SIGNATURES } from './sensor-policy.js';
import { parseWebRule } from './web-policy.js';
import { ZONE_PROTOCOLS, type ZoneClass, type ZoneConfig, type ZoneRule } from '../contracts/zones.js';

/** Share the running tree between the CLI, forwarding, boot replay and the session viewer. */
export function readZones(root: ConfigNode): ZoneConfig {
  const config: ZoneConfig = { zones: [], members: [], pairs: [], classes: [], policies: [] };
  for (const {key, args, children} of root.children) {
    const [a, b, c, d, , f] = args;
    if (key === 'zone' && a === 'security' && b) config.zones.push(b);
    if (key === 'interface' && a) {
      const zone = children.find(n => n.key === 'zone-member' && n.args[0] === 'security')?.args[1];
      if (zone) config.members.push({port: a, zone});
    }
    if (key === 'application-policy' && a) {
      const rules = children.flatMap(n => {
        const rule = n.key === 'rule' ? parseWebRule(n.args) : undefined;
        return rule ? [rule] : [];
      }).sort((x, y) => x.seq - y.seq);
      (config.profiles ??= []).push({name: a, rules});
    }
    if (key === 'zone-pair' && a === 'security' && b && c === 'source' && d && args[4] === 'destination' && f) {
      const policy = children.find(n => n.key === 'service-policy' && n.args[0] === 'type' && n.args[1] === 'inspect')?.args[2];
      const profile = children.find(n => n.key === 'service-policy' && n.args[0] === 'type' && n.args[1] === 'application')?.args[2];
      const mode = children.find(n => n.key === 'sensor' && n.args[0] === 'mode')?.args[1];
      const signatures = children.flatMap(n => {
        const row = n.key === 'sensor' && n.args[0] === 'signature' ? signature(n.args.slice(1)) : undefined;
        return row ? [row] : [];
      }).sort((x, y) => x.seq - y.seq).slice(0, MAX_SIGNATURES);
      config.pairs.push({name: b, source: d, destination: f, ...(policy ? {policy} : {}), ...(profile ? {profile} : {}),
        ...(mode === 'inline' || mode === 'monitor' ? {sensor: mode} : {}), ...(signatures.length ? {signatures} : {})});
    }
    if (a !== 'type' || b !== 'inspect' || !c) continue;
    if (key === 'class-map' && d && (c === 'match-any' || c === 'match-all')) {
      const matches: ZoneClass['matches'] = [];
      for (const row of children) {
        if (row.key !== 'match') continue;
        const protocol = ZONE_PROTOCOLS.find(p => p === row.args[1]);
        if (row.args[0] === 'protocol' && protocol) matches.push({protocol});
        if (row.args[0] === 'access-group' && row.args[1] === 'name' && row.args[2]) matches.push({acl: row.args[2]});
      }
      config.classes.push({name: d, mode: c, matches});
    }
    if (key === 'policy-map') {
      const rules: ZoneRule[] = [];
      let fallback: ZoneRule = { name: 'class-default', action: 'drop', log: false };
      for (const row of children) {
        if (row.key !== 'class') continue;
        const name = row.args[0] === 'class-default' ? 'class-default' : row.args[2];
        if (!name) continue;
        const last = row.children.at(-1);
        const action = last?.key === 'pass' || (last?.key === 'inspect' && name !== 'class-default') ? last.key : 'drop';
        const rule: ZoneRule = {name, action, log: action === 'drop' && last?.args[0] === 'log'};
        if (name === 'class-default') fallback = rule;
        else rules.push(rule);
      }
      config.policies.push({name: c, rules: [...rules, fallback]});
    }
  }
  return config;
}
