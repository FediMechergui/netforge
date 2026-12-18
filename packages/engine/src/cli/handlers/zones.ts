import type { CliMode, CommandCtx, CommandHandler } from '../../contracts/cli.js';
import { SEC } from '../../contracts/time.js';
import type { ZoneState } from '../../contracts/zones.js';
import { parseWebRule, PROFILE_MAX_RULES, ruleTokens } from '../../core/web-policy.js';
import { signature, signatureTokens, MAX_SIGNATURES } from '../../core/sensor-policy.js';
import { readZones } from '../../core/zone-policy.js';
import { ZONE_HANDLERS as H } from '../grammar/zones.js';
import { enterMode, outcomeOf, selectedInterface } from './common.js';

const fail = (message: string) => ({error: '% ' + message});
const valid = (name: string) => /^[A-Za-z0-9_.-]{1,64}$/.test(name);
function section(ctx: CommandCtx, no: boolean, line: string[], mode: CliMode, child = false) {
  const parents = child ? ctx.context.map(entry => entry.slice()) : [];
  const error = ctx.config(line, no, parents);
  if (error) return {error};
  if (!no) enterMode(ctx, mode, [...parents, line]);
  return {};
}

const define: CommandHandler = (ctx, args, no) => {
  const name = args.name!, cfg = readZones(ctx.running.root);
  if (!valid(name) || name.toLowerCase() === 'self') return fail('Choose a valid transit zone name other than self.');
  if (no && (cfg.members.some(m => m.zone === name) || cfg.pairs.some(p => p.source === name || p.destination === name))) {
    return fail('Remove this zone from its interfaces and zone pairs first.');
  }
  return section(ctx, no, ['zone', 'security', name], 'config-sec-zone');
};

const member: CommandHandler = (ctx, args, no) => {
  const cfg = readZones(ctx.running.root), port = selectedInterface(ctx);
  if (!port) return fail('Select a routed interface.');
  if (no && args.name && !cfg.members.some(m => m.port === port && m.zone === args.name)) return {};
  if (!no && !cfg.zones.includes(args.name!)) return fail('Define this security zone first.');
  return outcomeOf(ctx.config(['zone-member', 'security', ...(no ? [] : [args.name!])], no));
};

const pair: CommandHandler = (ctx, args, no) => {
  const cfg = readZones(ctx.running.root), name = args.name!;
  const prior = cfg.pairs.find(p => p.name === name);
  if (!valid(name)) return fail('Invalid zone pair name.');
  if (no && !prior) return {};
  const src = args.source ?? prior?.source, dst = args.destination ?? prior?.destination;
  if (!src || !dst || !cfg.zones.includes(src) || !cfg.zones.includes(dst)) return fail('Specify two existing zones.');
  if (src === dst) return fail('The source and destination zones must differ.');
  if (prior && (prior.source !== src || prior.destination !== dst)) return fail('Remove the existing pair before changing its direction.');
  if (cfg.pairs.some(p => p.source === src && p.destination === dst && p.name !== name)) return fail('A pair already covers this direction.');
  return section(ctx, no, ['zone-pair', 'security', name, 'source', src, 'destination', dst], 'config-sec-zone-pair');
};

const classify: CommandHandler = (ctx, args, no) => {
  const cfg = readZones(ctx.running.root), name = args.name!;
  if (!valid(name) || name === 'class-default') return fail('Choose a valid inspection class name other than class-default.');
  const prior = cfg.classes.find(c => c.name === name);
  if (no && cfg.policies.some(p => p.rules.some(r => r.name === name))) return fail('Remove this class from its policies first.');
  if (prior && args.combine && prior.mode !== args.combine) return fail('This class already has a different match mode.');
  return section(ctx, no, ['class-map', 'type', 'inspect', args.combine ?? prior?.mode ?? 'match-all', name], 'config-cmap-inspect');
};

const match: CommandHandler = (ctx, args, no) => {
  if (args.name && !valid(args.name)) return fail('Invalid access list name.');
  const condition = args.name ? ['access-group', 'name', args.name] : ['protocol', args.protocol!];
  return outcomeOf(ctx.config(['match', ...condition], no));
};

const policy: CommandHandler = (ctx, args, no) => {
  if (!valid(args.name!)) return fail('Invalid inspection policy name.');
  if (no && readZones(ctx.running.root).pairs.some(p => p.policy === args.name)) return fail('Detach this policy from its zone pairs first.');
  return section(ctx, no, ['policy-map', 'type', 'inspect', args.name!], 'config-pmap-inspect');
};

const rule: CommandHandler = (ctx, args, no) => {
  const name = args.name!, fallback = name === 'class-default';
  if (!no && !fallback && !readZones(ctx.running.root).classes.some(c => c.name === name)) return fail('Define this inspection class first.');
  return section(ctx, no, fallback ? ['class', name] : ['class', 'type', 'inspect', name], 'config-pmap-inspect-c', true);
};

const action: CommandHandler = (ctx, args, no) => {
  const name = ctx.context.at(-1)?.at(-1), verb = args.action!.split(' ');
  if (name === 'class-default' && verb[0] === 'inspect' && !no) return fail('The default class supports pass or drop.');
  const parent = ctx.running.root.children.find(n => n.key === 'policy-map' && n.args[0] === 'type' && n.args[2] === ctx.context[0]?.[3]);
  const current = parent?.children.find(n => n.key === 'class' && n.args.at(-1) === name)?.children.at(-1);
  if (!no && current && current.key !== verb[0]) {
    const error = ctx.config([current.key, ...current.args], true);
    if (error) return {error};
  }
  return outcomeOf(ctx.config(verb, no));
};

const apply: CommandHandler = (ctx, args, no) => {
  const cfg = readZones(ctx.running.root);
  if (no && args.name && cfg.pairs.find(p => p.name === ctx.context[0]?.[2])?.policy !== args.name) return {};
  if (!no && !cfg.policies.some(p => p.name === args.name)) return fail('Define this inspection policy first.');
  return outcomeOf(ctx.config(['service-policy', 'type', 'inspect', ...(no ? [] : [args.name!])], no));
};

const profile: CommandHandler = (ctx, args, no) => {
  const name = args.name!;
  if (!valid(name)) return fail('Invalid application policy name.');
  if (no && readZones(ctx.running.root).pairs.some(p => p.profile === name)) return fail('Detach this policy from its zone pairs first.');
  return section(ctx, no, ['application-policy', name], 'config-app-policy');
};

const appRule: CommandHandler = (ctx, args, no) => {
  const cfg = readZones(ctx.running.root);
  const policy = cfg.profiles?.find(p => p.name === ctx.context[0]?.[1]);
  if (!policy) return fail('Select an application policy.');
  const prior = policy.rules.find(r => r.seq === Number(args.seq));
  if (no) return prior ? outcomeOf(ctx.config(['rule', args.seq!], true)) : {};
  if (!args.action) return prior ? {output: ruleTokens(prior).join(' ')} : fail('Provide an action, application, host and path for this rule.');
  if (!prior && policy.rules.length >= PROFILE_MAX_RULES) return fail('Application rule limit reached.');
  const rule = parseWebRule([args.seq!, args.action, 'application', args.app!, 'host', args.host!, 'path', args.path!]);
  if (!rule) return fail('Specify a host name or IPv4 address and a simple path starting with /. Either field also accepts any.');
  return outcomeOf(ctx.config(ruleTokens(rule), false));
};

const appApply: CommandHandler = (ctx, args, no) => {
  const cfg = readZones(ctx.running.root);
  if (no && args.name && cfg.pairs.find(p => p.name === ctx.context[0]?.[2])?.profile !== args.name) return {};
  if (no && cfg.pairs.find(p => p.name === ctx.context[0]?.[2])?.sensor) return fail('Disable the sensor before removing its application policy.');
  if (!no && !cfg.profiles?.some(p => p.name === args.name)) return fail('Define this application policy first.');
  return outcomeOf(ctx.config(['service-policy', 'type', 'application', ...(no ? [] : [args.name!])], no));
};

const sensor: CommandHandler = (ctx, args, no) => {
  const current = readZones(ctx.running.root).pairs.find(p => p.name === ctx.context[0]?.[2]);
  if (!current) return fail('Select an existing zone pair.');
  if (args.part === 'mode') {
    if (no && args.mode && args.mode !== current.sensor) return {};
    if (!no && (!current.policy || !current.profile)) return fail('Attach inspection and application policies before enabling a sensor.');
    return outcomeOf(ctx.config(['sensor', 'mode', ...(no ? [] : [args.mode!])], no));
  }
  const prior = current.signatures?.find(r => r.seq === Number(args.seq));
  if (no) return prior ? outcomeOf(ctx.config(['sensor', 'signature', String(prior.seq)], true)) : {};
  if (!args.action) return prior ? {output: signatureTokens(prior).join(' ')} : fail('Provide signature conditions and an action.');
  if (!prior && (current.signatures?.length ?? 0) >= MAX_SIGNATURES) return fail('Sensor signature limit reached.');
  const rule = signature([args.seq!, args.action, 'method', args.method!, 'path', args.path!, 'tag', args.tag!,
    ...(args.count ? ['threshold', args.count, 'seconds', args.seconds!] : [])]);
  if (!rule) return fail('Check the signature path, training label and window bounds.');
  return outcomeOf(ctx.config(signatureTokens(rule), false));
};

const appShow: CommandHandler = (ctx, args) => {
  const cfg = readZones(ctx.running.root);
  const lines: string[] = [];
  if (args.view === 'decisions') {
    const state = ctx.processState('ipv4')?.state.zones as ZoneState | undefined;
    for (const event of state?.recent ?? []) {
      const app = event.application;
      if (!app) continue;
      lines.push(`${(event.time / SEC).toFixed(3)}s  ${event.pair}  ${app.profile} #${app.seq}  ${app.action} ${app.application}  ${app.method} ${app.host}${app.path}`.trim());
    }
    if (!lines.length) lines.push('No retained application decisions.');
  } else {
    for (const item of cfg.profiles ?? []) {
      const bindings = cfg.pairs.filter(p => p.profile === item.name).map(p => p.name);
      lines.push(`Policy ${item.name}  zone pairs ${bindings.join(', ') || '(none)'}`);
      for (const r of item.rules) lines.push('  ' + ruleTokens(r).join(' '));
      lines.push('  implicit deny');
    }
    if (!lines.length) lines.push('No application policies.');
  }
  return {output: lines.join('\n')};
};

const show: CommandHandler = (ctx, args) => {
  const cfg = readZones(ctx.running.root);
  const state = ctx.processState('ipv4')?.state.zones as ZoneState | undefined;
  const lines = ['IPv4 transit firewall'];
  if (args.view === 'alerts') {
    for (const p of cfg.pairs) {
      if (!p.sensor && !p.signatures) continue;
      lines.push(p.name + '  sensor ' + (p.sensor ?? 'disabled'));
      for (const rule of p.signatures ?? []) lines.push('  ' + signatureTokens(rule).join(' '));
    }
    const hits = state?.recent.filter(e => e.sensor) ?? [];
    if (!hits.length) lines.push('No matching requests in recent history.');
    for (const e of hits) {
      const hit = e.sensor!;
      const window = hit.seconds ? '  ' + hit.count + ' in ' + hit.seconds + 's' : '';
      lines.push((e.time / SEC).toFixed(3) + 's  ' + e.pair + '  #' + hit.seq + '  ' + hit.action + ' (' + hit.mode
        + ')  ' + e.src + ' -> ' + e.dst + '  ' + e.application!.method + ' ' + e.application!.path + window);
    }
  } else if (args.view === 'zones') {
    for (const zone of cfg.zones) {
      const ports = cfg.members.filter(m => m.zone === zone).map(m => m.port);
      lines.push(`Zone ${zone}  ${ports.join(', ') || 'no members'}`);
    }
  } else if (args.view === 'sessions') {
    for (const s of state?.sessions ?? []) {
      const ends = s.protocol === 'icmp' ? `${s.src} -> ${s.dst} id ${s.echoId}` : `${s.src}:${s.srcPort} -> ${s.dst}:${s.dstPort}`;
      lines.push(`${s.pair}  ${s.protocol.toUpperCase()} ${ends}  ${s.phase}  sent ${s.sent}, replies ${s.returned}, expires in ${Math.max(0, Math.ceil((s.expires - ctx.now) / SEC))}s`);
    }
    if (lines.length === 1) lines.push('No active sessions.');
  } else {
    for (const p of cfg.pairs) {
      lines.push(`${p.name}  ${p.source} -> ${p.destination}  policy ${p.policy ?? '(none)'}`);
      if (p.profile) lines.push('  application policy ' + p.profile);
      if (args.view !== 'rules') continue;
      for (const r of cfg.policies.find(row => row.name === p.policy)?.rules ?? []) {
        lines.push(`  ${r.name}  ${r.action}${r.log ? ' log' : ''}`);
      }
    }
    if (args.view === 'rules' && state) {
      const c = state.counters;
      lines.push(`All pairs: inspected ${c.inspected}, replies ${c.returned}, passed ${c.passed}, dropped ${c.dropped}`,
        `Sessions: active ${state.sessions.length}, closed ${c.closed}, expired ${c.expired}, revoked ${c.revoked}`);
      const last = state.recent.filter(e => e.action === 'drop').at(-1);
      if (last) lines.push(`Last denial: ${last.source} -> ${last.destination}, ${last.service}, ${last.rule}, ${last.reason}`);
    }
  }
  if (lines.length === 1) lines.push('No entries.');
  return {output: lines.join('\n')};
};

export const zoneHandlers: Record<string, CommandHandler> = {
  [H.sensor]: sensor, [H.appProfile]: profile, [H.appRule]: appRule, [H.appApply]: appApply, [H.appShow]: appShow,
  [H.zoneDefine]: define, [H.zoneDescribe]: (ctx, args, no) => outcomeOf(ctx.config(['description', ...(no ? [] : [args.text!])], no)),
  [H.zoneMember]: member, [H.zonePair]: pair, [H.zoneClass]: classify, [H.zoneMatch]: match,
  [H.zonePolicy]: policy, [H.zoneRule]: rule, [H.zoneAction]: action, [H.zoneApply]: apply, [H.zoneShow]: show,
};
