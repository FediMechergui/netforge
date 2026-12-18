import type { SecurityCommand, SecurityCommandResult } from '../../src/contracts/security.js';

/** Reference decisions used by the replay and isolated grader checks only. */
export function recordAvailability(issue: (action: SecurityCommand) => SecurityCommandResult, early = false) {
  const send = (line: string) => {
    const reply = issue({kind: 'endpoint-command', device: 'planning', principal: 'designer', command: 'availability ' + line});
    if (!reply.ok || !reply.output) throw new Error(reply.reason ?? reply.output ?? 'No workstation response');
    return JSON.parse(reply.output) as {report?: {sha256: string}};
  };
  let revision = send('open').report?.sha256 ?? '-';
  const decisions = early ? ['expiry 0 1 1'] : ['stack 1 2 6', 'split 0 1 6', 'forward 2 0 4', 'change 1 2 5', 'expiry 0 1 9'];
  for (const choice of decisions) {
    send('run ' + choice.split(' ')[0]);
    revision = send('save ' + choice + ' ' + revision).report!.sha256;
  }
  return revision;
}
