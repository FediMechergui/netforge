/** Scheduled and session-dependent ACL commands. Existing entry paths keep their old metadata. */
import type { CommandSpec } from '../../contracts/cli.js';
import { ACL_P3_GRAMMAR } from './acl.js';
import { ACL6_GRAMMAR } from './acl6.js';
import { intArg, restArg, wordArg, NFOS_ONLY } from './core-exec.js';

export const ACL_DYNAMIC_HANDLERS = { aclTimeRange: 'acl-dynamic.time-range', aclTimeSetting: 'acl-dynamic.time-setting', aclTimeShow: 'acl-dynamic.time-show', aclReflexiveTimeout: 'acl-dynamic.reflexive-timeout' } as const;
const H = ACL_DYNAMIC_HANDLERS;
const base = { privilege: 15, grammars: NFOS_ONLY, requiresAnyProcess: ['acl'], since: 'P4', objectives: ['NETSEC.acl.dynamic'] } as const;
const name = wordArg('Time-range name (1–64 letters, digits, dots, underscores or hyphens)', { maxLength: 64 });

function timedEntries(): CommandSpec[] {
  return [...ACL_P3_GRAMMAR, ...ACL6_GRAMMAR].filter(spec => spec.path.at(-1) === '<log>' && (spec.fixedArgs?.type === 'extended' || spec.handler === 'acl6.entry')).map(spec => {
    const args = { ...spec.args };
    delete args.log;
    return { ...spec, since: 'P4', objectives: base.objectives, path: [...spec.path.slice(0, -1), 'time-range', '<dynamicTail>'], args: { ...args, dynamicTail: restArg('Time-range name, optionally followed by log or log-input (IPv4)', 128) }, fixedArgs: { ...spec.fixedArgs, dynamicTerm: 'time-range' } };
  });
}
export const ACL_DYNAMIC_GRAMMAR: readonly CommandSpec[] = Object.freeze<CommandSpec[]>([
  { ...base, mode: 'config', path: ['time-range', '<name>'], args: { name }, allowNo: true, entersMode: 'config-time-range', handler: H.aclTimeRange, help: 'Create or enter a named local-clock schedule' },
  { ...base, mode: 'config-time-range', path: ['periodic', '<interval>'], args: { interval: restArg('days hh:mm to [day] hh:mm; days, weekdays, weekend or daily', 192) }, allowNo: true, noArgsOptional: true, fixedArgs: { kind: 'periodic' }, handler: H.aclTimeSetting, help: 'Add or remove a recurring interval' },
  { ...base, mode: 'config-time-range', path: ['absolute', '<interval>'], args: { interval: restArg('[start hh:mm day month year] [end hh:mm day month year]', 128) }, allowNo: true, noArgsOptional: true, fixedArgs: { kind: 'absolute' }, handler: H.aclTimeSetting, help: 'Set the calendar bounds of this schedule' },
  { ...base, mode: 'config', path: ['ip', 'reflexive-list', 'timeout', '<seconds>'], args: { seconds: intArg('Idle timeout in seconds', 1, 2_147_483) }, allowNo: true, noArgsOptional: true, handler: H.aclReflexiveTimeout, help: 'Set the default idle timeout for reflexive ACL sessions' },
  { ...base, mode: '@exec', privilege: 1, path: ['show', 'time-range', '<name>'], args: { name: { ...name, optional: true } }, filterable: true, handler: H.aclTimeShow, help: 'Show schedules and their current device-clock status' },
  ...timedEntries(),
]);
