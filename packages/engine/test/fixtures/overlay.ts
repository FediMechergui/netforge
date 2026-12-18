import type {SecurityCommand, SecurityCommandResult} from '../../src/contracts/security.js';
import type {OverlayMode, OverlayView} from '../../src/core/overlay.js';

const decisions = {
  overlay:['mapping 0 192.0.2.33 1','segment 1 5202 2','isolation 3 DROP 0','mobility 0 192.0.2.33 1','underlay 2 DROP 2'],
  fabric:['registration 0 192.0.2.22 0','transport 2 4789 2','groups 5 DROP 1','border 5 203.0.113.1 0','outage 1 DROP 2'],
};
// Misidentify the tenant or blame the underlay for a policy denial.
const mistakes = {overlay:'segment 1 5101 2', fabric:'groups 5 DROP 2'};
export function recordOverlay(mode: OverlayMode, issue: (action: SecurityCommand) => SecurityCommandResult, wrong = false) {
  const send = (line: string) => {
    const reply = issue({kind:'endpoint-command', device:'planning', principal:'designer', command:mode + ' ' + line});
    if (!reply.ok || !reply.output) throw new Error(reply.reason ?? reply.output ?? 'No workstation response');
    return JSON.parse(reply.output) as OverlayView;
  };
  let revision = send('open').report?.sha256 ?? '-';
  for (const choice of wrong ? [mistakes[mode]] : decisions[mode]) {
    send('run ' + choice.split(' ')[0]);
    revision = send('save ' + choice + ' ' + revision).report!.sha256;
  }
  return revision;
}
