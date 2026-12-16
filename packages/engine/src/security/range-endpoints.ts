import {z} from 'zod';
import {SEC} from '../contracts/time.js';
import {EndpointShell} from './endpoint-shell.js';
import type {SecurityEndpoint} from './endpoint.js';
import type {RangeContext,RangeDriver,RangeStep} from './range.js';

const inputSchema=z.object({command:z.string().min(1).max(4096),delay:z.number().int().min(0).max(60*SEC).default(0),cwd:z.string().min(1).max(512).optional()}).strict();
type Input=z.infer<typeof inputSchema>;
/** Runs the same permission-checked endpoint shell used by the learner, with a fixture-assigned principal. */
export function endpointCommandDriver(endpoints:ReadonlyMap<string,SecurityEndpoint>):RangeDriver{
  const pending=new Map<number,Input>();
  function run(context:RangeContext,input:Input):RangeStep{
    const endpoint=endpoints.get(context.action.target);
    if(!endpoint||!context.principal)return {finished:{success:false,reason:'This actor has no endpoint identity on the selected target.'}};
    endpoint.advance(context.now);const shell=new EndpointShell(endpoint,context.principal,input.cwd),result=shell.execute(input.command);
    // Structured desk results must survive the per-record limit, including long case histories.
    if (result.ok && result.output.length > 4000 && /^\s*(?:siem\s+(?:desk|detect|inspect|report)\s|assess\s)/i.test(input.command)) {
      const evidence: NonNullable<RangeStep['evidence']>[number][] = [];
      for (let start = 0; start < result.output.length; start += 4000) {
        evidence.push({ device: context.action.target, kind: 'incident-part', message: result.output.slice(start, start + 4000),
          visibility: 'actor', actor: context.action.actor });
      }
      return { finished: { success: true, reason: 'The endpoint command completed.', cwd: shell.workingDirectory() }, evidence };
    }
    const message=result.output.length>4000?result.output.slice(0,3900)+'\n[Output exceeded the 4000-character range evidence limit.]':result.output||'The command completed without output.';
    return {finished:{success:result.ok,reason:result.ok?'The endpoint command completed.':result.output,cwd:shell.workingDirectory()},evidence:[{device:context.action.target,kind:'endpoint-command',message,visibility:'actor',actor:context.action.actor}]};
  }
  return {family:'endpoint-command',roles:['blue'],validate:value=>inputSchema.parse(value),
    start(context,value){const input=value as Input;if(!input.delay)return run(context,input);pending.set(context.action.id,input);return {nextAt:context.now+input.delay};},
    step(context){const input=pending.get(context.action.id);if(!input)return {finished:{success:false,reason:'No pending endpoint command remains.'}};return run(context,input);},
    close(context){pending.delete(context.action.id);},
    checkpoint(context){const input=pending.get(context.action.id);if(!input)throw new Error('Missing pending endpoint command.');return input;},
    validateCheckpoint(context,value){const input=inputSchema.parse(value);if(!input.delay||context.action.nextAt!==context.action.startedAt+input.delay)throw new Error('Invalid delayed endpoint command checkpoint.');return input;},
    restore(context,value){pending.set(context.action.id,value as Input);},
  };
}
