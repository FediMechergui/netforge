import type { CommandCtx, CommandHandler, CommandOutcome } from '../../contracts/cli.js';
import { SEC } from '../../contracts/time.js';
import { archivePrefix } from '../../device/recovery.js';
import { enterMode, outcomeOf } from './common.js';

const unavailable = { error: '% Configuration recovery is unavailable on this device.' };
function read(ctx: CommandCtx, url: string): string | undefined {
  if (url === 'running-config') return ctx.running.render();
  if (url === 'startup-config' || url === 'nvram:startup-config') return ctx.startup?.render();
  const match = /^(flash|usbflash0):([^/\\:\s]{1,255})$/.exec(url);
  if (!match) return undefined;
  const file = ctx.readFile?.(match[1] as 'flash' | 'usbflash0', match[2]!);
  return file?.nominalBytes === undefined ? file?.content : undefined;
}

function replace(ctx: CommandCtx, url: string, minutes?: number): CommandOutcome {
  if (!ctx.recovery || !ctx.prepareReplacement) return unavailable;
  const text = read(ctx, url);
  if (!text || url === 'running-config') return { error: '% Choose an existing local configuration file or startup-config.' };
  if (ctx.recovery.view()?.pending) return { error: '% Confirm or revert the pending replacement first.' };
  const error = ctx.recovery.replace(url, ctx.prepareReplacement(text), ctx.now, minutes);
  if (error) return { error: '% ' + error };
  return { output: 'Configuration replaced from ' + url + '.' + (minutes ? ' Confirm within ' + minutes + ' simulated minute(s).' : '') };
}

export const archiveCommands: CommandHandler = (ctx, args, no) => {
  const store = ctx.recovery;
  if (!store) return unavailable;
  const action = args.action;
  if (action === 'enter') {
    if (no) return outcomeOf(ctx.config(['archive'], true, []));
    const error = ctx.config(['archive'], false, []);
    if (!error) enterMode(ctx, 'config-archive', [['archive']]);
    return outcomeOf(error);
  }
  if (action === 'path' || action === 'maximum' || action === 'write-memory') {
    const line = [action];
    if (!no && action === 'path') {
      if (!archivePrefix(args.prefix ?? '')) return { error: '% Use flash: or usbflash0: followed by a short file prefix.' };
      line.push(args.prefix!);
    }
    if (!no && action === 'maximum') line.push(args.limit!);
    return outcomeOf(ctx.config(line, no, [['archive']]));
  }
  if (action === 'save') {
    const result = store.save(ctx.now);
    return 'error' in result ? { error: '% ' + result.error } : { output: 'Archived running configuration to ' + result.url };
  }
  if (action === 'list' || action === 'timer') {
    const view = store.view();
    const pending = view?.pending;
    const timer = pending ? 'Rollback pending for ' + pending.url + ' in ' + Math.max(0, Math.ceil((pending.deadline - ctx.now) / SEC)) + ' seconds.'
      : 'No timed replacement pending.';
    if (action === 'timer') return { output: timer };
    const output = [view?.path ? 'Archive path ' + view.path + ', maximum ' + view.maximum : 'No archive path configured.'];
    for (const version of view?.versions ?? []) output.push('  ' + version.url + ' (' + version.size + ' bytes)' + (version.matchesRunning ? ' current' : ''));
    if (view?.lastError) output.push('Last error: ' + view.lastError);
    return { output: [...output, timer].join('\n') };
  }
  if (action === 'compare') {
    const left = args.left ?? 'startup-config', right = args.right ?? 'running-config';
    const before = read(ctx, left), after = read(ctx, right);
    if (!before || !after) return { error: '% Both configuration files must exist.' };
    if ([before, after].some(text => text.split('\n').length > 4096 || !/\nend\s*$/.test(text)))
      return { error: '% Compare two complete configurations with up to 4096 lines each.' };
    const comparison = store.compare(left, right, before, after);
    const output = [left + ' -> ' + right, comparison.total ? comparison.total + ' change(s)' : 'No configuration differences.'];
    for (const change of comparison.changes) output.push((change.op === 'unset' ? '- ' : '+ ') +
      (change.context ? change.context + ' / ' : '') + change.command);
    if (comparison.total > comparison.changes.length) output.push('Showing the first 128 changes.');
    return { output: output.join('\n') };
  }
  const minutes = args.minutes === undefined ? undefined : Number(args.minutes);
  if (action === 'replace') {
    if (args.force) return replace(ctx, args.target!, minutes);
    return { ask: { request: { kind: 'confirm', prompt: 'Replace the entire running configuration? [no]: ' },
      resume: (next, answer) => /^y(?:es)?$/i.test(answer.trim()) ? replace(next, args.target!, minutes) : { output: 'Configuration unchanged.' } } };
  }
  if (action === 'confirm' || action === 'revert' || action === 'extend') {
    const error = store.finish(action, ctx.now, minutes);
    if (error) return { error: '% ' + error };
    return { output: action === 'confirm' ? 'Replacement confirmed.' : action === 'revert' ? 'Previous configuration restored.' : 'Rollback timer restarted.' };
  }
  return unavailable;
};
