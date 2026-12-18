import type {SecurityCommand, SecurityCommandResult} from '../../src/contracts/security.js';
import type {ProviderView} from '../../src/core/provider.js';

/** Reference walkthrough. The wrong revision removes both labels at P2. */
export function recordProvider(issue: (action: SecurityCommand) => SecurityCommandResult, wrong = false) {
  const send = (line: string) => {
    const reply = issue({kind:'endpoint-command', device:'planning', principal:'designer', command:'provider ' + line});
    if (!reply.ok || !reply.output) throw new Error(reply.reason ?? reply.output ?? 'No workstation response');
    return JSON.parse(reply.output) as ProviderView;
  };
  let revision = send('open').report?.sha256 ?? '-';
  const decisions = wrong ? ['pop 2 IP 2'] :
    ['push 0 104/240 1', 'swap 1 208/240 0', 'pop 2 240 2', 'service 3 IP 1', 'transit 1 DROP 0', 'binding 3 DROP 2'];
  for (const choice of decisions) {
    send('run ' + choice.split(' ')[0]);
    revision = send('save ' + choice + ' ' + revision).report!.sha256;
  }
  return revision;
}
